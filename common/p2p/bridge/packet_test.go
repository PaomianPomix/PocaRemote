package bridge

import (
	"bytes"
	"testing"
	"time"
)

func TestUnreliableFragmentOrderLossAndBounds(t *testing.T) {
	p := bytes.Repeat([]byte("data"), 909)
	var frames [][]byte
	sendPacket(func(b []byte) error { frames = append(frames, b); return nil }, 2, 77, p)
	if len(frames) != 4 {
		t.Fatal("expected four fragments")
	}
	a := assembler{}
	for _, i := range []int{3, 0, 0, 2} {
		if _, v := a.read(frames[i]); v != nil {
			t.Fatal("incomplete packet delivered")
		}
	}
	ch, v := a.read(frames[1])
	if ch != 2 || !bytes.Equal(v, p) || len(a) != 0 {
		t.Fatal("out-of-order reassembly")
	}
	a.read(frames[0])
	for _, s := range a {
		s.created = time.Now().Add(-time.Second)
	}
	a.read(frames[1])
	a.read(frames[2])
	if _, v = a.read(frames[3]); v != nil {
		t.Fatal("expired packet reassembled")
	}
	for _, b := range [][]byte{nil, {8, 1}, {0x82, 17, 2, 0, 0, 0, 0, 1}, {0x80, 0, 255, 0, 0, 0, 0, 1}, make([]byte, chunk+2)} {
		if _, v = a.read(b); v != nil {
			t.Fatal("malformed datagram delivered")
		}
	}
}
