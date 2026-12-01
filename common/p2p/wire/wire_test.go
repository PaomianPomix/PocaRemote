package wire

import (
	"bytes"
	"net/netip"
	"testing"
)

func TestGrantValidationCoversRelayAndProbes(t *testing.T) {
	c, _, e := Pair(4120)
	if e != nil {
		t.Fatal(e)
	}
	if !c.Valid() {
		t.Fatal("baseline grant must be valid")
	}
	c.Relay = true
	if !c.Valid() {
		t.Fatal("relay flag must not invalidate a grant")
	}
	c.Probes = []int{41201, 41202}
	if !c.Valid() {
		t.Fatal("probe list must be valid")
	}
	for _, bad := range [][]int{{0}, {4120}, {41201, 41201}, {-1}, {1, 2, 3, 4, 5}} {
		g := c
		g.Probes = bad
		if g.Valid() {
			t.Fatalf("accepted invalid probe list %v", bad)
		}
	}
	if len(c.RelayKey()) != 32 || bytes.Equal(c.RelayKey(), c.MACKey()) {
		t.Fatal("relay key must be independent of the rendezvous key")
	}
}

func TestRelayFramesRoundTripAndRejectForeignKeys(t *testing.T) {
	c, h, _ := Pair(4120)
	payload := bytes.Repeat([]byte{0x42}, 1200)
	frame := RelayEncode(Host, 77, payload, h.RelayKey())
	if frame == nil {
		t.Fatal("encode")
	}
	role, sid, got, ok := RelayDecode(frame, h.RelayKey())
	if !ok || role != Host || sid != 77 || !bytes.Equal(got, payload) {
		t.Fatalf("roundtrip role=%d sid=%d ok=%v", role, sid, ok)
	}
	if _, _, _, ok := RelayDecode(frame, c.RelayKey()); ok {
		t.Fatal("frame accepted with the other role's key")
	}
	tampered := bytes.Clone(frame)
	tampered[RelayHeaderSize] ^= 1
	if _, _, _, ok := RelayDecode(tampered, h.RelayKey()); ok {
		t.Fatal("tampered payload accepted")
	}
	wrongSID := bytes.Clone(frame)
	wrongSID[9] ^= 1
	if _, _, _, ok := RelayDecode(wrongSID, h.RelayKey()); ok {
		t.Fatal("tampered session id accepted")
	}
	if RelayEncode(Host, 1, make([]byte, RelayMaxPayload+1), h.RelayKey()) != nil {
		t.Fatal("oversized frame encoded")
	}
	if RelayEncode(Host, 1, payload, nil) != nil {
		t.Fatal("frame encoded without a key")
	}
	if !IsRelayFrame(frame) || IsRelayFrame(payload) {
		t.Fatal("relay frame detection")
	}
}

func TestRelayForwardParse(t *testing.T) {
	payload := []byte("payload")
	fwd := RelayForward(Client, 9, payload)
	got, ok := RelayOpen(fwd, Client, 9)
	if !ok || !bytes.Equal(got, payload) {
		t.Fatal("forwarded frame parse")
	}
	if _, ok := RelayOpen(fwd, Client, 10); ok {
		t.Fatal("session id not bound")
	}
	if _, ok := RelayOpen(fwd, Host, 9); ok {
		t.Fatal("role not bound")
	}
	bad := bytes.Clone(fwd)
	bad[20] = 1 // forwarded frames carry a zero MAC
	if _, ok := RelayOpen(bad, Client, 9); ok {
		t.Fatal("forwarded frame accepted with a MAC")
	}
	if RelayForward(Client, 9, make([]byte, RelayMaxPayload+1)) != nil {
		t.Fatal("oversized forward encoded")
	}
}

func TestCookieBindsObservedTransportAddress(t *testing.T) {
	secret := bytes.Repeat([]byte{7}, 32)
	a := netip.MustParseAddrPort("198.51.100.4:4040")
	if Cookie(secret, 1, Client, a) == Cookie(secret, 1, Client, netip.MustParseAddrPort("198.51.100.4:4041")) {
		t.Fatal("cookie did not bind the port")
	}
	if Cookie(secret, 1, Client, a) == Cookie(secret, 2, Client, a) {
		t.Fatal("cookie did not bind the session")
	}
}
