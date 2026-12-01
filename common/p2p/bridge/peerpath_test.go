package bridge

import (
	"bytes"
	"net/netip"
	"testing"
	"time"

	"github.com/pocaremote/p2p/wire"
)

func mustChecks(t *testing.T, a netip.AddrPort, cfg Config) *pathChecks {
	t.Helper()
	p, e := newChecks(a, cfg, NATUnknownClass)
	if e != nil {
		t.Fatal(e)
	}
	return p
}

func TestPeerPortNeedsSignedBoundRoundTrip(t *testing.T) {
	c, h, e := wire.Pair(4120)
	if e != nil {
		t.Fatal(e)
	}
	published := netip.MustParseAddrPort("192.0.2.10:50000") // host endpoint as seen by the broker
	actual := netip.AddrPortFrom(published.Addr(), 40777)    // host's real mapped endpoint
	outsider := netip.MustParseAddrPort("203.0.113.9:40777")
	phone := netip.MustParseAddrPort("198.51.100.20:3456") // client endpoint as seen by the broker
	now := time.Now()
	cc := Config{SID: 72, Role: wire.Client, Grant: c}
	hc := Config{SID: 72, Role: wire.Host, Grant: h}
	client := mustChecks(t, published, cc)
	host := mustChecks(t, phone, hc)
	_, hello := host.hello() // host → client check, sent to the client's observed endpoint
	badKey, _, _ := wire.Pair(4120)
	wrongKey := mustChecks(t, phone, Config{SID: 72, Role: wire.Host, Grant: badKey})
	_, bad := wrongKey.hello()
	otherSID := mustChecks(t, phone, Config{SID: 73, Role: wire.Host, Grant: h})
	_, stale := otherSID.hello()
	_, own := client.hello()
	corrupt := bytes.Clone(hello)
	corrupt[19] ^= 1
	for _, v := range []struct {
		from netip.AddrPort
		pkt  []byte
	}{{actual, bad}, {actual, stale}, {actual, own}, {actual, corrupt}, {actual, []byte("QUIC")}, {actual, hello[:16]}} {
		if client.receive(v.from, v.pkt, now) != nil || client.status() != "unseen" || client.destination() != published {
			t.Fatal("untrusted candidate affected route")
		}
	}
	// A signed hello from an unexpected public IP is answered (a multi-homed
	// sender may show the peer a different address than the broker sees) but a
	// hello alone must never retarget the QUIC destination.
	reply := client.receive(outsider, hello, now)
	if len(reply) != len(hello) || client.status() != "signed-only" || client.destination() != published {
		t.Fatal("signed hello from an unknown source must not retarget QUIC")
	}
	// Real exchange: client answers the host's hello; the host's cookie is bound
	// to the client's actual source and only an echoed round trip verifies.
	reply = client.receive(actual, hello, now)
	if reply == nil {
		t.Fatal("signed hello not answered")
	}
	finish := host.receive(phone, reply, now)
	if finish == nil || host.status() != "verified" {
		t.Fatal("no source-bound return proof")
	}
	if client.receive(published, finish, now) != nil || client.verified {
		t.Fatal("proof replayed from the wrong source port")
	}
	if client.receive(actual, finish, now) != nil || client.status() != "verified-new-port" || client.destination() != actual {
		t.Fatal("verified remapped endpoint not chosen")
	}
	// A replay across attempts with the same grant must not verify.
	restarted := mustChecks(t, published, cc)
	restarted.receive(actual, hello, now)
	restarted.receive(actual, finish, now)
	if restarted.verified {
		t.Fatal("proof replayed across attempts with the same grant")
	}
	client.freeze()
	if client.receive(actual, hello, now) != nil || client.destination() != actual {
		t.Fatal("route not frozen")
	}
	if _, v := client.hello(); v != nil {
		t.Fatal("sending path checks after freeze")
	}
}

func TestPeerPathBoundsSignedReplies(t *testing.T) {
	c, h, _ := wire.Pair(4120)
	a := netip.MustParseAddrPort("192.0.2.3:2345")
	p := mustChecks(t, a, Config{SID: 9, Role: wire.Client, Grant: c})
	other := mustChecks(t, a, Config{SID: 9, Role: wire.Host, Grant: h})
	_, req := other.hello()
	now := time.Now()
	count := 0
	for i := 0; i < 80; i++ {
		if r := p.receive(a, req, now); r != nil {
			if len(r) != len(req) {
				t.Fatal("reflection amplification")
			}
			count++
		}
	}
	if count != 32 || p.verified {
		t.Fatalf("response budget %d", count)
	}
	if p.receive(a, req, now.Add(time.Second)) == nil {
		t.Fatal("budget did not recover")
	}
}

func TestNATClassTravelsOnlyInTheHelloEchoField(t *testing.T) {
	c, h, _ := wire.Pair(4120)
	hostObserved := netip.MustParseAddrPort("192.0.2.10:50000")
	clientObserved := netip.MustParseAddrPort("198.51.100.20:3456")
	client, e := newChecks(hostObserved, Config{SID: 9, Role: wire.Client, Grant: c}, NATLinearClass)
	if e != nil {
		t.Fatal(e)
	}
	host, e := newChecks(clientObserved, Config{SID: 9, Role: wire.Host, Grant: h}, NATConeClass)
	if e != nil {
		t.Fatal(e)
	}
	_, hello := host.hello()
	if hello[30] != NATConeClass || !bytes.Equal(hello[31:46], make([]byte, 15)) {
		t.Fatal("class byte must use only the spare first echo byte")
	}
	if client.receive(hostObserved, hello, time.Now()) == nil || client.peerNAT() != "cone" {
		t.Fatal("peer class not recorded")
	}
	_, clientHello := client.hello()
	if host.receive(clientObserved, clientHello, time.Now()) == nil || host.peerNAT() != "linear-symmetric" {
		t.Fatal("peer class not recorded on the other side")
	}
}
