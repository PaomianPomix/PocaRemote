package bridge

// A server-observed UDP port can change when the NAT sends to the other peer,
// and a multi-homed sender can even present a different public IP to the peer
// than to the broker. Therefore an opposite-role signature is accepted from any
// source address, but *no* route changes until a source-bound cookie is returned:
// the receiver replies with its own cookie over the actual source, and only a
// round trip that echoes that cookie can retarget QUIC. Responses are one packet
// of the same size and rate-limited, so an unknown sender cannot amplify traffic.
// QUIC gets application packets from one physical endpoint, never a wildcard IP.
import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pocaremote/p2p/wire"
)

const (
	checkMagic      = "\x17PR1" // QUIC fixed bit clear; not a rendezvous datagram either
	checkBody       = 4 + 1 + 1 + 8 + 16 + 16
	checkSize       = checkBody + ed25519.SignatureSize
	pathHello  byte = 1
	pathReply  byte = 2
	pathFinish byte = 3
)

// Coarse NAT mapping classes exchanged in the otherwise unused hello echo bytes.
// They are diagnostics only: no address or port is ever carried by the class.
const (
	NATUnknownClass byte = 0
	NATConeClass    byte = 1 // endpoint-independent mapping (cone)
	NATLinearClass  byte = 2 // destination-dependent mapping, small sequential deltas
	NATRandomClass  byte = 3 // destination-dependent mapping, no usable pattern
)

var emptyNonce [16]byte

// Only fixed strings and a coarse path result reach the caller, never keys, addresses or packet contents.
type HandshakeError struct{ Phase, Check, PeerNAT string }

func (e *HandshakeError) Error() string {
	out := "direct peer handshake failed: phase=" + e.Phase + " check=" + e.Check
	if e.PeerNAT != "" && e.PeerNAT != "unknown" {
		out += " peer-nat=" + e.PeerNAT
	}
	return out
}
func (e *HandshakeError) Unwrap() error { return ErrPeer }

type pathChecks struct {
	original               netip.AddrPort
	ip                     atomic.Uint32 // IPv4 destination, refreshed only after verification
	port                   atomic.Uint32 // single peer; zero-allocation fast path for QUIC media
	mu                     sync.Mutex
	role                   byte
	sid                    int64
	identity               ed25519.PrivateKey
	peerKey                ed25519.PublicKey
	secret                 [32]byte // per attempt, independent of the ticket/TLS key
	seen, verified, frozen bool
	window                 time.Time
	budget                 int
	localClass             byte
	peerClass              byte
	peerClassKnown         bool
}

func ipToUint32(a netip.Addr) uint32 {
	b := a.As4()
	return binary.BigEndian.Uint32(b[:])
}
func uint32ToIP(v uint32) netip.Addr {
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], v)
	return netip.AddrFrom4(b)
}

func newChecks(a netip.AddrPort, cfg Config, class byte) (*pathChecks, error) {
	p := &pathChecks{original: a, role: cfg.Role, sid: cfg.SID, identity: cfg.Grant.Identity(), peerKey: ed25519.PublicKey(cfg.Grant.Peer), localClass: class}
	if _, err := rand.Read(p.secret[:]); err != nil {
		return nil, err
	}
	p.ip.Store(ipToUint32(a.Addr()))
	p.port.Store(uint32(a.Port()))
	return p, nil
}
func (p *pathChecks) destination() netip.AddrPort {
	return netip.AddrPortFrom(uint32ToIP(p.ip.Load()), uint16(p.port.Load()))
}
func (p *pathChecks) setDestination(a netip.AddrPort) {
	p.ip.Store(ipToUint32(a.Addr()))
	p.port.Store(uint32(a.Port()))
}
func (p *pathChecks) cookie(a netip.AddrPort) (out [16]byte) {
	h := hmac.New(sha256.New, p.secret[:])
	b := a.Addr().As4()
	h.Write(b[:])
	var port [2]byte
	binary.BigEndian.PutUint16(port[:], a.Port())
	h.Write(port[:])
	copy(out[:], h.Sum(nil))
	return
}
func (p *pathChecks) packet(kind byte, challenge, echo [16]byte) []byte {
	b := make([]byte, checkSize)
	copy(b, checkMagic)
	b[4], b[5] = p.role, kind
	binary.BigEndian.PutUint64(b[6:], uint64(p.sid))
	copy(b[14:30], challenge[:])
	copy(b[30:46], echo[:])
	copy(b[checkBody:], ed25519.Sign(p.identity, b[:checkBody]))
	return b
}
func (p *pathChecks) hello() (netip.AddrPort, []byte) {
	p.mu.Lock()
	defer p.mu.Unlock()
	a := p.destination()
	if p.frozen {
		return a, nil
	}
	// The hello echo field is unused by the protocol; the first byte advertises
	// this endpoint's coarse mapping class so the peer can report the failure.
	var echo [16]byte
	echo[0] = p.localClass
	return a, p.packet(pathHello, p.cookie(a), echo)
}
func (p *pathChecks) status() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case p.verified && p.destination() != p.original:
		return "verified-new-port"
	case p.verified:
		return "verified"
	case p.seen:
		return "signed-only"
	default:
		return "unseen"
	}
}
func (p *pathChecks) isVerified() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.verified
}
func (p *pathChecks) peerNAT() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch {
	case !p.peerClassKnown:
		return "unknown"
	case p.peerClass == NATConeClass:
		return "cone"
	case p.peerClass == NATLinearClass:
		return "linear-symmetric"
	case p.peerClass == NATRandomClass:
		return "random-symmetric"
	default:
		return "unknown"
	}
}
func (p *pathChecks) freeze() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.frozen = true
	p.identity = nil
	p.peerKey = nil
	clear(p.secret[:])
}
func isCheck(b []byte) bool { return len(b) == checkSize && string(b[:4]) == checkMagic }

// When returning a packet we send exactly one response, of the same size, to
// the authenticated packet's source. FINISH is not answered. A forwarded or
// recorded reply cannot nominate a different port (or even a new attempt).
func (p *pathChecks) receive(a netip.AddrPort, b []byte, now time.Time) []byte {
	if !isCheck(b) || a.Port() == 0 || b[4] != 1-p.role || int64(binary.BigEndian.Uint64(b[6:14])) != p.sid {
		return nil
	}
	kind := b[5]
	nonce, echo := [16]byte(b[14:30]), [16]byte(b[30:46])
	switch kind {
	case pathHello:
		// echo[0] carries the sender's mapping class; the rest must be empty.
		if nonce == emptyNonce || !bytes.Equal(echo[1:], emptyNonce[1:]) {
			return nil
		}
	case pathReply:
		if nonce == emptyNonce || echo == emptyNonce {
			return nil
		}
	case pathFinish:
		if nonce != emptyNonce || echo == emptyNonce {
			return nil
		}
	default:
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.frozen || (p.verified && a != p.destination()) {
		return nil
	}
	if p.window.IsZero() || now.Sub(p.window) >= time.Second {
		p.window = now
		p.budget = 32
	}
	if p.budget == 0 {
		return nil
	}
	p.budget--
	own := p.cookie(a)
	if kind != pathHello && !hmac.Equal(own[:], echo[:]) {
		return nil
	}
	if !ed25519.Verify(p.peerKey, b[:checkBody], b[checkBody:]) {
		return nil
	}
	p.seen = true
	if kind == pathHello {
		p.notePeerClass(echo[0])
		return p.packet(pathReply, own, nonce)
	} // do NOT switch on an incoming hello
	if kind == pathReply {
		p.verified = true
		p.setDestination(a)
		return p.packet(pathFinish, emptyNonce, nonce)
	}
	p.verified = true
	p.setDestination(a)
	return nil
}

func (p *pathChecks) notePeerClass(c byte) {
	if p.peerClassKnown {
		return
	}
	p.peerClass, p.peerClassKnown = c, true
}

// Always present the original *logical* peer to QUIC. Translate only its UDP
// port, only after return-routability proof. No QUIC migration after handshake.
// When the server granted a relay and the direct check never verifies, the same
// logical peer is carried in broker-relayed frames instead; QUIC sees one path.
type peerSocket struct {
	net.PacketConn
	udp        *net.UDPConn
	path       *pathChecks
	remote     *net.UDPAddr
	broker     netip.AddrPort
	sid        int64
	role       byte
	relayKey   []byte
	relayArmed bool
	relayOn    atomic.Bool
}

func (s *peerSocket) SetReadBuffer(n int) error  { return s.udp.SetReadBuffer(n) }
func (s *peerSocket) SetWriteBuffer(n int) error { return s.udp.SetWriteBuffer(n) }
func (s *peerSocket) ReadFrom(b []byte) (int, net.Addr, error) {
	for {
		n, a, e := s.udp.ReadFromUDPAddrPort(b)
		if e != nil {
			return 0, nil, e
		}
		if s.relayArmed && a == s.broker && wire.IsRelayFrame(b[:n]) {
			if payload, ok := wire.RelayOpen(b[:n], 1-s.role, s.sid); ok {
				// A forwarded frame proves the broker path works; its payload is a
				// normal QUIC datagram and QUIC still authenticates it end to end.
				s.relayOn.Store(true)
				return copy(b, payload), s.remote, nil
			}
			continue
		}
		if isCheck(b[:n]) {
			if reply := s.path.receive(a, b[:n], time.Now()); reply != nil {
				_, _ = s.udp.WriteToUDPAddrPort(reply, a)
			}
			continue
		}
		if a == s.path.destination() {
			return n, s.remote, nil
		}
	}
}
func (s *peerSocket) WriteTo(b []byte, to net.Addr) (int, error) {
	u, ok := to.(*net.UDPAddr)
	if !ok || u.AddrPort() != s.path.original {
		return 0, ErrPeer
	}
	if s.relayOn.Load() && !s.path.isVerified() {
		frame := wire.RelayEncode(s.role, s.sid, b, s.relayKey)
		if frame == nil {
			// Larger than the fixed relay frame; QUIC retransmits smaller packets.
			return len(b), nil
		}
		if _, e := s.udp.WriteToUDPAddrPort(frame, s.broker); e != nil {
			return 0, e
		}
		return len(b), nil
	}
	return s.udp.WriteToUDPAddrPort(b, s.path.destination())
}

func (s *peerSocket) status() string {
	if s.relayOn.Load() && !s.path.isVerified() {
		return "relay"
	}
	return s.path.status()
}

// relayAfter arms the broker path only when the direct check has not verified.
// Both endpoints arm on roughly the same schedule after their own join, and each
// side also accepts forwarded frames immediately, so one sided arming converges.
func (s *peerSocket) relayAfter(ctx context.Context, after time.Duration) {
	t := time.NewTimer(after)
	defer t.Stop()
	select {
	case <-t.C:
		if s.path.isVerified() || ctx.Err() != nil {
			return
		}
		s.relayOn.Store(true)
	case <-ctx.Done():
	}
}

// No preflight delay for stable mappings or older peers: QUIC proceeds in parallel.
func (s *peerSocket) punch(ctx context.Context, done chan<- struct{}) {
	defer close(done)
	timer := time.NewTicker(200 * time.Millisecond)
	defer timer.Stop()
	for ctx.Err() == nil {
		a, b := s.path.hello()
		if b == nil {
			return
		}
		if !s.path.isVerified() {
			_, _ = s.udp.WriteToUDPAddrPort(b, a)
		}
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
	}
}
