// Package bridge carries only the pinned Sunshine account HTTPS/RTSP and three
// GameStream UDP channels. It does not provide a SOCKS proxy, VPN or IP routing.
package bridge

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"math/big"
	"net"
	"net/netip"
	"time"

	"github.com/pocaremote/p2p/wire"
	"github.com/quic-go/quic-go"
)

var (
	ErrRendezvous = errors.New("rendezvous timeout")
	ErrPeer       = errors.New("direct peer handshake failed")
	ErrLocal      = errors.New("stream ports unavailable")
)

type Config struct {
	SID            int64
	Role           byte
	Grant          wire.Grant
	ServiceHost    string
	BasePort       int
	Expires        time.Time
	OnPeerVerified func(check string) // optional, no network identifiers or credentials
	OnLocalNAT     func(class string) // optional: eim, edm (symmetric) or unknown
}

// Local mapping classes reported by the optional probe ports. Only the *class*
// leaves the transport, never an address or port.
const (
	NATUnknown            = "unknown"
	NATMappingIndependent = "eim"        // one mapping for every destination (cone)
	NATLinearMapped       = "edm-linear" // destination-dependent, small sequential deltas
	NATRandomMapped       = "edm-random" // destination-dependent, no usable pattern
)

func mappingClass(c string) byte {
	switch c {
	case NATMappingIndependent:
		return NATConeClass
	case NATLinearMapped:
		return NATLinearClass
	case NATRandomMapped:
		return NATRandomClass
	default:
		return NATUnknownClass
	}
}

const (
	relayStartAfter = 2500 * time.Millisecond // direct-only window before the relay is armed
	relayProbeWait  = 700 * time.Millisecond
	dialTimeout     = 12 * time.Second
)

func endpointTLS(g wire.Grant, role byte) (*tls.Config, error) {
	key := g.Identity()
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature}
	der, e := x509.CreateCertificate(rand.Reader, tpl, tpl, key.Public(), key)
	if e != nil {
		return nil, e
	}
	// The trust anchors are single-grant public keys from verified HTTPS/WSS, not
	// a DNS PKI. Require proof of the pinned private key in the TLS 1.3 handshake.
	cfg := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}, NextProtos: []string{wire.Protocol}, MinVersion: tls.VersionTLS13, SessionTicketsDisabled: true, VerifyConnection: func(cs tls.ConnectionState) error {
		if len(cs.PeerCertificates) != 1 {
			return ErrPeer
		}
		k, ok := cs.PeerCertificates[0].PublicKey.(ed25519.PublicKey)
		if !ok || !bytes.Equal(k, g.Peer) {
			return ErrPeer
		}
		return nil
	}}
	if role == wire.Host {
		cfg.ClientAuth = tls.RequireAnyClientCert
	} else {
		cfg.InsecureSkipVerify = true /* always replaced by the mandatory session-key pin above */
	}
	return cfg, nil
}

type joined struct {
	peer    netip.AddrPort
	server  netip.AddrPort
	mapping string
}

func join(ctx context.Context, c *net.UDPConn, cfg Config) (joined, error) {
	ctx, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip4", cfg.ServiceHost)
	if e != nil || len(ips) == 0 {
		return joined{}, ErrRendezvous
	}
	server := netip.AddrPortFrom(ips[0].Unmap(), uint16(cfg.Grant.Port))
	key := cfg.Grant.MACKey()
	var body [16]byte
	op := byte(wire.Hello)
	// Windows reports WSAEMSGSIZE rather than truncating an early QUIC Initial.
	var buf [65535]byte
	for ctx.Err() == nil {
		if _, e = c.WriteToUDPAddrPort(wire.Packet(cfg.Role, op, cfg.SID, body, key), server); e != nil {
			break
		}
		until := time.Now().Add(220 * time.Millisecond)
		_ = c.SetReadDeadline(until)
		for time.Now().Before(until) {
			n, src, e := c.ReadFromUDPAddrPort(buf[:])
			if e != nil {
				if t, ok := e.(net.Error); ok && t.Timeout() {
					break
				}
				return joined{}, ErrRendezvous
			}
			role, kind, id, ok := wire.Header(buf[:n])
			if src != server || !ok || role != cfg.Role || id != cfg.SID || !wire.Authentic(buf[:n], key) {
				continue
			}
			if kind == wire.Challenge {
				body = [16]byte(buf[14:30])
				op = wire.Prove
				break
			}
			if kind == wire.Ready && op == wire.Prove {
				_ = c.SetReadDeadline(time.Time{})
				peer, e := wire.ParseEndpoint(buf[14:30])
				if e != nil {
					return joined{}, ErrRendezvous
				}
				return joined{peer: peer, server: server, mapping: probeMapping(ctx, c, server, cfg)}, nil
			}
		}
	}
	return joined{}, ErrRendezvous
}

// probeMapping asks the broker's probe ports which public source port this
// socket is given for each of them. Same port for every destination means the
// NAT keeps an endpoint-independent mapping; a different port means the mapping
// is destination-dependent (symmetric), which no single-socket rendezvous can
// punch. Only two successful probes are needed; failures stay "unknown".
func probeMapping(ctx context.Context, c *net.UDPConn, server netip.AddrPort, cfg Config) string {
	if len(cfg.Grant.Probes) == 0 || !server.Addr().Is4() {
		return NATUnknown
	}
	key := cfg.Grant.MACKey()
	var seen []uint16
	for _, p := range cfg.Grant.Probes {
		if ctx.Err() != nil {
			break
		}
		obs, ok := probePort(ctx, c, netip.AddrPortFrom(server.Addr(), uint16(p)), cfg.SID, cfg.Role, key)
		if !ok {
			continue
		}
		seen = append(seen, obs.Port())
	}
	if len(seen) < 2 {
		return NATUnknown
	}
	linear := true
	for i := 1; i < len(seen); i++ {
		if seen[i] == seen[0] {
			continue
		}
		// Sequential NAT allocators hand out neighbouring ports for new flows;
		// anything else is treated as unpredictable (random symmetric).
		d := int(seen[i]) - int(seen[i-1])
		if d < -8 || d > 8 {
			linear = false
			break
		}
	}
	for _, v := range seen[1:] {
		if v != seen[0] {
			if linear {
				return NATLinearMapped
			}
			return NATRandomMapped
		}
	}
	return NATMappingIndependent
}

func probePort(parent context.Context, c *net.UDPConn, target netip.AddrPort, sid int64, role byte, key []byte) (netip.AddrPort, bool) {
	ctx, stop := context.WithTimeout(parent, 2*relayProbeWait)
	defer stop()
	_ = c.SetReadDeadline(time.Now().Add(relayProbeWait))
	defer c.SetReadDeadline(time.Time{})
	var body [16]byte
	op := byte(wire.Hello)
	var buf [2048]byte
	for ctx.Err() == nil {
		if _, e := c.WriteToUDPAddrPort(wire.Packet(role, op, sid, body, key), target); e != nil {
			return netip.AddrPort{}, false
		}
		round := time.Now().Add(relayProbeWait)
		for time.Now().Before(round) && ctx.Err() == nil {
			n, src, e := c.ReadFromUDPAddrPort(buf[:])
			if e != nil {
				if t, ok := e.(net.Error); ok && t.Timeout() {
					break
				}
				return netip.AddrPort{}, false
			}
			if src != target {
				continue
			}
			r, kind, id, ok := wire.Header(buf[:n])
			if !ok || r != role || id != sid || !wire.Authentic(buf[:n], key) {
				continue
			}
			if kind == wire.Challenge && op == wire.Hello {
				body = [16]byte(buf[14:30])
				op = wire.Prove
				break
			}
			if kind == wire.Ready && op == wire.Prove {
				obs, e := wire.ParseEndpoint(buf[14:30])
				if e != nil {
					return netip.AddrPort{}, false
				}
				return obs, true
			}
		}
	}
	return netip.AddrPort{}, false
}

// Run owns all network resources until cancellation, expiry, or peer disconnect.
// ready is called exactly once on success, only after all five ports are usable.
func Run(parent context.Context, cfg Config, localIP net.IP, ready func()) error {
	if !cfg.Grant.Valid() || cfg.SID <= 0 || cfg.Role > wire.Host || cfg.BasePort < 1030 || cfg.BasePort > 65514 || !cfg.Expires.After(time.Now()) || !localIP.IsLoopback() {
		return ErrLocal
	}
	ctx, cancel := context.WithDeadline(parent, cfg.Expires)
	defer cancel()
	sock, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero})
	if e != nil {
		return ErrLocal
	}
	defer sock.Close()
	unblock := context.AfterFunc(ctx, func() { sock.Close() })
	defer unblock()
	_ = sock.SetReadBuffer(4 << 20)
	_ = sock.SetWriteBuffer(4 << 20)
	j, e := join(ctx, sock, cfg)
	if e != nil {
		return e
	}
	if cfg.OnLocalNAT != nil {
		cfg.OnLocalNAT(j.mapping)
	}
	// From here on QUIC accepts a cancelable context. Keep the socket OPEN until
	// CloseWithError can notify the other peer on ticket rotation or revocation.
	unblock()
	addr := net.UDPAddrFromAddrPort(j.peer)
	checks, e := newChecks(j.peer, cfg, mappingClass(j.mapping))
	if e != nil {
		return ErrLocal
	}
	ps := &peerSocket{PacketConn: sock, udp: sock, path: checks, remote: addr, broker: j.server, sid: cfg.SID, role: cfg.Role, relayArmed: cfg.Grant.Relay, relayKey: cfg.Grant.RelayKey()}
	t := quic.Transport{Conn: ps}
	defer t.Close()
	tc, e := endpointTLS(cfg.Grant, cfg.Role)
	if e != nil {
		return ErrPeer
	}
	// Path MTU discovery stays off: a relayed packet must fit in the fixed-size
	// relay frame, and the GameStream datagram chunks are already smaller than the
	// conservative 1200-byte initial size. PMTUD would only add lossy probes.
	qc := &quic.Config{EnableDatagrams: true, MaxIncomingStreams: 12, MaxIncomingUniStreams: -1, KeepAlivePeriod: 2 * time.Second, MaxIdleTimeout: 10 * time.Second, HandshakeIdleTimeout: 9 * time.Second, InitialPacketSize: 1200, DisablePathMTUDiscovery: true}
	dial, endDial := context.WithTimeout(ctx, dialTimeout)
	donePunch := make(chan struct{})
	go ps.punch(dial, donePunch)
	if cfg.Grant.Relay {
		go ps.relayAfter(dial, relayStartAfter)
	}
	stopPunch := func() { endDial(); <-donePunch; checks.freeze() }
	defer stopPunch()
	failed := func(phase string) error {
		return &HandshakeError{Phase: phase, Check: ps.status(), PeerNAT: checks.peerNAT()}
	}
	var conn *quic.Conn
	if cfg.Role == wire.Host {
		l, e := t.Listen(tc, qc)
		if e != nil {
			return ErrPeer
		}
		defer l.Close()
		conn, e = l.Accept(dial)
		if e != nil {
			return failed("accept")
		}
	} else {
		conn, e = t.Dial(dial, addr, tc, qc)
		if e != nil {
			return failed("dial")
		}
	}
	defer conn.CloseWithError(0, "")
	if !conn.ConnectionState().SupportsDatagrams.Remote {
		return failed("datagrams")
	}
	if err := confirmPeer(dial, conn, cfg.Role); err != nil {
		return failed("confirm")
	}
	stopPunch()
	if cfg.OnPeerVerified != nil {
		cfg.OnPeerVerified(ps.status())
	}
	return serve(ctx, conn, cfg.Role, cfg.BasePort, localIP, ready)
}

// TLS 1.3 can complete client-side before the server has accepted the client
// certificate. The server's first stream confirms mutual authentication before
// the client binds any loopback GameStream ports. No early data or 0-RTT.
func confirmPeer(ctx context.Context, q *quic.Conn, role byte) error {
	if role == wire.Host {
		s, e := q.OpenStreamSync(ctx)
		if e != nil {
			return e
		}
		s.CancelRead(0)
		if _, e = s.Write([]byte{1}); e != nil {
			return e
		}
		return s.Close()
	}
	s, e := q.AcceptStream(ctx)
	if e != nil {
		return e
	}
	s.Close()
	deadline, _ := ctx.Deadline()
	s.SetReadDeadline(deadline)
	unblock := context.AfterFunc(ctx, func() { s.CancelRead(1) })
	defer unblock()
	var v [1]byte
	_, e = io.ReadFull(s, v[:])
	s.CancelRead(0)
	if e != nil || v[0] != 1 {
		return ErrPeer
	}
	return nil
}
