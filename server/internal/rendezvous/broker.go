// Package rendezvous matches the two observed addresses of a live account grant.
// No route allocation on unauthenticated requests, no open STUN, TURN or media
// forwarding. The only data path is the optional authenticated relay below: a
// session that explicitly advertises it can hand the broker fixed-size frames
// between its two already-proven UDP addresses.
package rendezvous

import (
	"crypto/hmac"
	"crypto/rand"
	"encoding/binary"
	"log"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/pocaremote/p2p/wire"
)

type Route struct {
	Client, Host wire.Grant
	Expires      time.Time
}

const (
	window     = 30 * time.Second // punch window for direct-only sessions
	relayLimit = 10 * time.Minute // relay state is bounded by the session lifetime
	relayPPS   = 8000             // per-session broker relay caps (abuse protection only)
	relayBPS   = 12 << 20         // 12 MiB/s per session; the server link is the real cap
)

type slot struct {
	timer       *time.Timer
	deadline    time.Time
	keys        [2][]byte
	relayKeys   [2][]byte
	addrs       [2]netip.AddrPort
	relay       bool
	relayActive bool
	pps         int
	bps         int
	reset       time.Time
}
type Broker struct {
	mu     sync.Mutex
	conn   *net.UDPConn
	probes []*net.UDPConn
	relay  bool
	closed bool
	secret [32]byte
	slots  map[int64]*slot
}

func Listen(addr string) (*Broker, error) {
	a, err := net.ResolveUDPAddr("udp4", addr)
	if err != nil {
		return nil, err
	}
	c, err := net.ListenUDP("udp4", a)
	if err != nil {
		return nil, err
	}
	b := &Broker{conn: c, slots: map[int64]*slot{}}
	if _, err = rand.Read(b.secret[:]); err != nil {
		c.Close()
		return nil, err
	}
	go b.serve(c, false)
	return b, nil
}

// EnableRelay allows sessions whose two grants advertise Relay to exchange
// bounded datagrams through this broker after the direct punch fails.
func (b *Broker) EnableRelay() bool {
	if b == nil {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return false
	}
	b.relay = true
	return true
}

// AddProbe opens one additional UDP port on the same address family for the
// local mapping-behaviour probe. It carries only the fixed 62-byte rendezvous
// frame and never registers an endpoint, so it cannot be used as a route.
func (b *Broker) AddProbe(addr string) (int, error) {
	if b == nil {
		return 0, net.ErrClosed
	}
	a, err := net.ResolveUDPAddr("udp4", addr)
	if err != nil {
		return 0, err
	}
	c, err := net.ListenUDP("udp4", a)
	if err != nil {
		return 0, err
	}
	port := c.LocalAddr().(*net.UDPAddr).Port
	b.mu.Lock()
	if b.closed || len(b.probes) >= 8 {
		b.mu.Unlock()
		c.Close()
		return 0, net.ErrClosed
	}
	b.probes = append(b.probes, c)
	b.mu.Unlock()
	go b.serve(c, true)
	return port, nil
}

// ProbePorts lists the extra mapping-probe ports currently served.
func (b *Broker) ProbePorts() []int {
	if b == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]int, 0, len(b.probes))
	for _, c := range b.probes {
		out = append(out, c.LocalAddr().(*net.UDPAddr).Port)
	}
	return out
}

// RelayEnabled reports whether this broker was started with the relay feature.
func (b *Broker) RelayEnabled() bool {
	if b == nil {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.relay && !b.closed
}

func (b *Broker) Port() int {
	if b == nil {
		return 0
	}
	return b.conn.LocalAddr().(*net.UDPAddr).Port
}
func (b *Broker) Close() error {
	b.mu.Lock()
	b.closed = true
	for _, s := range b.slots {
		s.timer.Stop()
	}
	clear(b.slots)
	probes := b.probes
	b.probes = nil
	b.mu.Unlock()
	for _, c := range probes {
		_ = c.Close()
	}
	return b.conn.Close()
}

func (b *Broker) Add(sid int64, c, h wire.Grant, expires time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := time.Now()
	if b.closed || b.slots[sid] != nil || len(b.slots) >= 4096 || !expires.After(now) {
		return false
	}
	s := &slot{keys: [2][]byte{c.MACKey(), h.MACKey()}, relay: b.relay && c.Relay && h.Relay}
	if s.relay {
		s.relayKeys = [2][]byte{c.RelayKey(), h.RelayKey()}
		if max := now.Add(relayLimit); expires.After(max) {
			expires = max
		}
	} else if max := now.Add(window); expires.After(max) {
		expires = max
	}
	s.deadline = expires
	b.slots[sid] = s
	s.timer = time.AfterFunc(expires.Sub(now), func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		if b.slots[sid] == s {
			delete(b.slots, sid)
		}
	})
	return true
}
func (b *Broker) Drop(sid int64) {
	if b == nil || sid == 0 {
		return
	}
	b.mu.Lock()
	if s := b.slots[sid]; s != nil {
		s.timer.Stop()
	}
	delete(b.slots, sid)
	b.mu.Unlock()
}

// answer builds the single reply for one authenticated rendezvous datagram.
// probe ports return the requester's own observed address instead of the peer's;
// they never register an endpoint.
func (b *Broker) answer(pkt []byte, src netip.AddrPort, probe bool) []byte {
	role, op, sid, ok := wire.Header(pkt)
	if !ok || sid <= 0 || (op != wire.Hello && op != wire.Prove) || !src.Addr().Is4() {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	s := b.slots[sid]
	if s == nil {
		return nil
	}
	if !time.Now().Before(s.deadline) {
		delete(b.slots, sid)
		return nil
	}
	key := s.keys[role]
	if !wire.Authentic(pkt, key) {
		return nil
	}
	cookie := wire.Cookie(b.secret[:], sid, role, src)
	if op == wire.Hello {
		return wire.Packet(role, wire.Challenge, sid, cookie, key)
	}
	if !hmac.Equal(pkt[14:30], cookie[:]) {
		return nil
	}
	if probe {
		return wire.Packet(role, wire.Ready, sid, wire.Endpoint(src), key)
	}
	if a := s.addrs[role]; a.IsValid() && a != src {
		return nil
	}
	s.addrs[role] = src
	if other := s.addrs[1-role]; other.IsValid() {
		return wire.Packet(role, wire.Ready, sid, wire.Endpoint(other), key)
	}
	return nil
}

// reply is the single-datagram rendezvous path used by tests and by callers
// that do not use a mapping probe port.
func (b *Broker) reply(pkt []byte, src netip.AddrPort) []byte {
	return b.answer(pkt, src, false)
}

// forwardRelay moves one authenticated frame from a proven source address to the
// opposite proven address of the same session. The only accepted payload is a
// fixed-size relay frame carrying this session's key; no destination is taken
// from the packet.
func (b *Broker) forwardRelay(pkt []byte, src netip.AddrPort) {
	role := pkt[4]
	sid := int64(binary.BigEndian.Uint64(pkt[6:14]))
	b.mu.Lock()
	s := b.slots[sid]
	if s == nil || !s.relay || role > wire.Host || !src.Addr().Is4() {
		b.mu.Unlock()
		return
	}
	if !time.Now().Before(s.deadline) {
		s.timer.Stop()
		delete(b.slots, sid)
		b.mu.Unlock()
		return
	}
	if s.addrs[role] != src {
		b.mu.Unlock()
		return
	}
	_, _, payload, ok := wire.RelayDecode(pkt, s.relayKeys[role])
	if !ok {
		b.mu.Unlock()
		return
	}
	dst := s.addrs[1-role]
	if !dst.IsValid() {
		b.mu.Unlock()
		return
	}
	now := time.Now()
	if now.Sub(s.reset) >= time.Second {
		s.reset, s.pps, s.bps = now, 0, 0
	}
	s.pps++
	s.bps += len(payload)
	if s.pps > relayPPS || s.bps > relayBPS {
		b.mu.Unlock()
		return
	}
	newSession := !s.relayActive
	s.relayActive = true
	out := wire.RelayForward(role, sid, payload)
	b.mu.Unlock()
	if newSession {
		// No addresses, no payload: only the fact that the broker relay is in
		// use for this session reaches the journal.
		log.Printf("[p2p] relay session %d active", sid)
	}
	if out != nil {
		_, _ = b.conn.WriteToUDPAddrPort(out, dst)
	}
}

func (b *Broker) serve(c *net.UDPConn, probe bool) {
	// A large unrelated datagram must be ignored, not terminate a Windows UDP reader.
	var buf [65535]byte
	for {
		n, src, e := c.ReadFromUDPAddrPort(buf[:])
		if e != nil {
			return
		}
		if probe {
			if reply := b.answer(buf[:n], src, true); reply != nil {
				_, _ = c.WriteToUDPAddrPort(reply, src)
			}
			continue
		}
		if wire.IsRelayFrame(buf[:n]) {
			b.forwardRelay(buf[:n], src)
			continue
		}
		if reply := b.answer(buf[:n], src, false); reply != nil {
			_, _ = c.WriteToUDPAddrPort(reply, src)
		}
	}
}
