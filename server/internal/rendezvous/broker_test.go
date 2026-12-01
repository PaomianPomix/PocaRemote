package rendezvous

import (
	"net/netip"
	"testing"
	"time"

	"github.com/pocaremote/p2p/wire"
)

func TestAuthenticatedObservedEndpointsOnly(t *testing.T) {
	b, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	c, h, _ := wire.Pair(b.Port())
	const sid = 42
	if !b.Add(sid, c, h, time.Now().Add(time.Minute)) {
		t.Fatal("slot")
	}
	ca := netip.MustParseAddrPort("192.0.2.2:34657")
	ha := netip.MustParseAddrPort("198.51.100.9:44812")
	spoof := netip.MustParseAddrPort("203.0.113.4:1234")
	var zero [16]byte
	hello := func(role byte, key []byte, src netip.AddrPort) [16]byte {
		v := b.reply(wire.Packet(role, wire.Hello, sid, zero, key), src)
		if len(v) != wire.Size || v[5] != wire.Challenge || !wire.Authentic(v, key) {
			t.Fatal("challenge")
		}
		return [16]byte(v[14:30])
	}
	cKey, hKey := c.MACKey(), h.MACKey()
	challenge := hello(wire.Client, cKey, ca)
	hChallenge := hello(wire.Host, hKey, ha)
	secretless := wire.Packet(wire.Client, wire.Hello, sid, zero, []byte("not the key"))
	wrongRole := wire.Packet(wire.Host, wire.Hello, sid, zero, cKey)
	wrongID := wire.Packet(wire.Client, wire.Hello, sid+1, zero, cKey)
	for _, bad := range [][]byte{nil, secretless, wrongRole, wrongID, append(secretless, 0), wire.Packet(wire.Client, wire.Ready, sid, zero, cKey)} {
		if b.reply(bad, ca) != nil {
			t.Fatal("replied to invalid datagram")
		}
	}
	cp := wire.Packet(wire.Client, wire.Prove, sid, challenge, cKey)
	hp := wire.Packet(wire.Host, wire.Prove, sid, hChallenge, hKey)
	if b.reply(cp, spoof) != nil || b.reply(hp, ha) != nil {
		t.Fatal("spoof registered as client")
	}
	check := func(pkt []byte, want netip.AddrPort, key []byte) {
		if len(pkt) != wire.Size || pkt[5] != wire.Ready || !wire.Authentic(pkt, key) {
			t.Fatal("not ready")
		}
		a, e := wire.ParseEndpoint(pkt[14:30])
		if e != nil || a != want {
			t.Fatal("wrong observed peer")
		}
	}
	check(b.reply(cp, ca), ha, cKey)
	check(b.reply(hp, ha), ca, hKey)
	if b.reply(wire.Packet(wire.Client, wire.Prove, sid, hello(wire.Client, cKey, spoof), cKey), spoof) != nil {
		t.Fatal("registered endpoint replaced")
	}
	b.Drop(sid)
	if b.reply(cp, ca) != nil || b.reply(hp, ha) != nil {
		t.Fatal("revoked slot still answered")
	}
	if b.Add(sid, c, h, time.Now().Add(-time.Second)) {
		t.Fatal("expired slot")
	}
}
