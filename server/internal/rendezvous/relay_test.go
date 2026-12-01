package rendezvous

import (
	"net"
	"net/netip"
	"testing"
	"time"

	"github.com/pocaremote/p2p/wire"
)

func testSock(t *testing.T) *net.UDPConn {
	t.Helper()
	s, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func brokerAddr(t *testing.T, b *Broker) netip.AddrPort {
	t.Helper()
	return b.conn.LocalAddr().(*net.UDPAddr).AddrPort()
}

// drain removes late rendezvous replies from a socket before a negative check.
func drain(s *net.UDPConn) {
	var b [2048]byte
	_ = s.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	for {
		if _, _, e := s.ReadFromUDPAddrPort(b[:]); e != nil {
			break
		}
	}
	_ = s.SetReadDeadline(time.Time{})
}

// prove runs the fixed-size hello/challenge/prove/ready exchange on one socket
// until the peer role has also proven, then returns the observed peer endpoint.
func prove(t *testing.T, b *Broker, sid int64, role byte, key []byte, sock *net.UDPConn) netip.AddrPort {
	t.Helper()
	dst := brokerAddr(t, b)
	var zero [16]byte
	var buf [256]byte
	var cookie [16]byte
	gotChallenge := false
	for i := 0; i < 30 && !gotChallenge; i++ {
		if _, e := sock.WriteToUDPAddrPort(wire.Packet(role, wire.Hello, sid, zero, key), dst); e != nil {
			t.Fatal(e)
		}
		sock.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
		for {
			n, from, e := sock.ReadFromUDPAddrPort(buf[:])
			if e != nil {
				break
			}
			if from != dst {
				continue
			}
			r, kind, id, ok := wire.Header(buf[:n])
			if !ok || r != role || id != sid || kind != wire.Challenge || !wire.Authentic(buf[:n], key) {
				continue
			}
			cookie = [16]byte(buf[14:30])
			gotChallenge = true
			break
		}
	}
	if !gotChallenge {
		t.Fatal("no challenge")
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, e := sock.WriteToUDPAddrPort(wire.Packet(role, wire.Prove, sid, cookie, key), dst); e != nil {
			t.Fatal(e)
		}
		sock.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
		for {
			n, from, e := sock.ReadFromUDPAddrPort(buf[:])
			if e != nil {
				break
			}
			if from != dst {
				continue
			}
			r, kind, id, ok := wire.Header(buf[:n])
			if !ok || r != role || id != sid || kind != wire.Ready || !wire.Authentic(buf[:n], key) {
				continue
			}
			peer, e := wire.ParseEndpoint(buf[14:30])
			if e != nil {
				t.Fatal(e)
			}
			return peer
		}
	}
	t.Fatal("no ready")
	return netip.AddrPort{}
}

// proveBoth proves both letters concurrently (each blocks until the other side
// has proven) and returns the endpoints as observed by each.
func proveBoth(t *testing.T, b *Broker, sid int64, c, h wire.Grant, client, host *net.UDPConn) (seenByClient, seenByHost netip.AddrPort) {
	t.Helper()
	done := make(chan netip.AddrPort, 1)
	go func() { done <- prove(t, b, sid, wire.Client, c.MACKey(), client) }()
	seenByHost = prove(t, b, sid, wire.Host, h.MACKey(), host)
	seenByClient = <-done
	return
}

func TestRelayForwardsOnlyProvenAuthenticatedFrames(t *testing.T) {
	b, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	if !b.EnableRelay() {
		t.Fatal("enable relay")
	}
	c, h, _ := wire.Pair(b.Port())
	c.Relay, h.Relay = true, true
	const sid = 55
	if !b.Add(sid, c, h, time.Now().Add(time.Minute)) {
		t.Fatal("slot")
	}
	client, host, outsider := testSock(t), testSock(t), testSock(t)
	proveBoth(t, b, sid, c, h, client, host)
	drain(client)
	drain(host)
	dst := brokerAddr(t, b)
	var buf [2048]byte

	payload := []byte("a-quic-datagram")
	host.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	if _, e := client.WriteToUDPAddrPort(wire.RelayEncode(wire.Client, sid, payload, c.RelayKey()), dst); e != nil {
		t.Fatal(e)
	}
	n, from, e := host.ReadFromUDPAddrPort(buf[:])
	if e != nil || from != dst {
		t.Fatalf("relay receive: %v %v", e, from)
	}
	got, ok := wire.RelayOpen(buf[:n], wire.Client, sid)
	if !ok || string(got) != string(payload) {
		t.Fatalf("forwarded payload mismatch ok=%v", ok)
	}

	// A relay frame carrying a valid key but sent from an address that never
	// completed the challenge must not be forwarded.
	host.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if _, e := outsider.WriteToUDPAddrPort(wire.RelayEncode(wire.Client, sid, []byte("spoof"), c.RelayKey()), dst); e != nil {
		t.Fatal(e)
	}
	if _, _, e := host.ReadFromUDPAddrPort(buf[:]); e == nil {
		t.Fatal("frame from an unproven address was relayed")
	}

	// A tampered frame from a proven address must not be forwarded either.
	bad := wire.RelayEncode(wire.Host, sid, []byte("tampered"), h.RelayKey())
	bad[wire.RelayHeaderSize] ^= 1
	client.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if _, e := host.WriteToUDPAddrPort(bad, dst); e != nil {
		t.Fatal(e)
	}
	if _, _, e := client.ReadFromUDPAddrPort(buf[:]); e == nil {
		t.Fatal("tampered frame was relayed")
	}

	// Revoking the slot stops forwarding immediately.
	b.Drop(sid)
	host.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	if _, e := client.WriteToUDPAddrPort(wire.RelayEncode(wire.Client, sid, payload, c.RelayKey()), dst); e != nil {
		t.Fatal(e)
	}
	if _, _, e := host.ReadFromUDPAddrPort(buf[:]); e == nil {
		t.Fatal("relayed after revoke")
	}
}

func TestRelayRequiresBothGrantsToAdvertiseIt(t *testing.T) {
	b, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	b.EnableRelay()
	c, h, _ := wire.Pair(b.Port())
	c.Relay = true // host grant does not advertise relay
	const sid = 56
	if !b.Add(sid, c, h, time.Now().Add(time.Minute)) {
		t.Fatal("slot")
	}
	client, host := testSock(t), testSock(t)
	proveBoth(t, b, sid, c, h, client, host)
	host.SetReadDeadline(time.Now().Add(250 * time.Millisecond))
	if _, e := client.WriteToUDPAddrPort(wire.RelayEncode(wire.Client, sid, []byte("x"), c.RelayKey()), brokerAddr(t, b)); e != nil {
		t.Fatal(e)
	}
	var buf [2048]byte
	if _, _, e := host.ReadFromUDPAddrPort(buf[:]); e == nil {
		t.Fatal("relay used without both grants")
	}
}

func TestProbePortsReturnOwnEndpointAndNeverRetargetThePeer(t *testing.T) {
	b, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	p1, e := b.AddProbe("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	if p1 == 0 || len(b.ProbePorts()) != 1 {
		t.Fatal("probe port")
	}
	c, h, _ := wire.Pair(b.Port())
	const sid = 57
	if !b.Add(sid, c, h, time.Now().Add(time.Minute)) {
		t.Fatal("slot")
	}
	client, host := testSock(t), testSock(t)
	_, seenByHost := proveBoth(t, b, sid, c, h, client, host)
	clientAddr := client.LocalAddr().(*net.UDPAddr).AddrPort()
	if seenByHost != clientAddr {
		t.Fatalf("client mapping changed: %v", seenByHost)
	}
	// A mapping probe returns the requester's own observed address.
	probeDst := netip.AddrPortFrom(netip.MustParseAddr("127.0.0.1"), uint16(p1))
	var zero [16]byte
	var buf [256]byte
	client.SetDeadline(time.Now().Add(2 * time.Second))
	if _, e := client.WriteToUDPAddrPort(wire.Packet(wire.Client, wire.Hello, sid, zero, c.MACKey()), probeDst); e != nil {
		t.Fatal(e)
	}
	n, from, e := client.ReadFromUDPAddrPort(buf[:])
	if e != nil || from != probeDst {
		t.Fatalf("probe challenge: %v %v", e, from)
	}
	if _, kind, _, ok := wire.Header(buf[:n]); !ok || kind != wire.Challenge {
		t.Fatal("probe did not answer with a challenge")
	}
	cookie := [16]byte(buf[14:30])
	if _, e := client.WriteToUDPAddrPort(wire.Packet(wire.Client, wire.Prove, sid, cookie, c.MACKey()), probeDst); e != nil {
		t.Fatal(e)
	}
	n, _, e = client.ReadFromUDPAddrPort(buf[:])
	if e != nil {
		t.Fatal(e)
	}
	if _, kind, _, ok := wire.Header(buf[:n]); !ok || kind != wire.Ready {
		t.Fatal("probe did not answer ready")
	}
	own, e := wire.ParseEndpoint(buf[14:30])
	if e != nil || own.Port() != clientAddr.Port() {
		t.Fatalf("probe did not return the requester's own mapping: %v vs %v", own, clientAddr)
	}
	// The probe must not become the client's routing address: a retried prove
	// still yields the original client mapping to the host.
	if again := prove(t, b, sid, wire.Host, h.MACKey(), host); again != clientAddr {
		t.Fatalf("probe retargeted the peer mapping: %v", again)
	}
}
