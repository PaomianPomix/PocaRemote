package bridge

import (
	"encoding/binary"
	"time"
)

// Small RTP/ENet packets take one QUIC DATAGRAM. Never put audio/video on a
// reliable stream. A few larger datagrams may be split; abandon partial packets
// on loss instead of stalling fresh frames. Bound memory even for a bad peer.
const chunk = 1080
const maxFragments = 16
const maxPacket = chunk * maxFragments

func sendPacket(send func([]byte) error, ch byte, seq uint32, p []byte) error {
	if len(p) == 0 || len(p) > maxPacket {
		return nil
	}
	if len(p) <= chunk {
		b := make([]byte, len(p)+1)
		b[0] = ch
		copy(b[1:], p)
		return send(b)
	}
	count := (len(p) + chunk - 1) / chunk
	for i := 0; i < count; i++ {
		part := p[i*chunk : min((i+1)*chunk, len(p))]
		b := make([]byte, 7+len(part))
		b[0] = ch | 0x80
		b[1] = byte(i)
		b[2] = byte(count)
		binary.BigEndian.PutUint32(b[3:7], seq)
		copy(b[7:], part)
		if e := send(b); e != nil {
			return e
		}
	}
	return nil
}

type partial struct {
	created time.Time
	seen    uint16
	n       int
	data    []byte
	end     int
}
type assembler map[uint64]*partial

func (a assembler) read(b []byte) (ch byte, p []byte) {
	if len(b) < 2 {
		return
	}
	ch = b[0] & 0x7f
	if int(ch) >= len(udpOffset) {
		return
	}
	if b[0] == ch {
		if len(b) <= 1+chunk {
			return ch, b[1:]
		}
		return
	}
	if len(b) < 8 {
		return
	}
	i, n := int(b[1]), int(b[2])
	data := b[7:]
	if n < 2 || n > maxFragments || i >= n || len(data) > chunk || (i < n-1 && len(data) != chunk) {
		return
	}
	id := uint64(ch)<<32 | uint64(binary.BigEndian.Uint32(b[3:7]))
	now := time.Now()
	for k, v := range a {
		if now.Sub(v.created) > 300*time.Millisecond {
			delete(a, k)
		}
	}
	s := a[id]
	if s == nil {
		if len(a) >= 32 {
			return
		}
		s = &partial{created: now, n: n, data: make([]byte, n*chunk)}
		a[id] = s
	}
	if s.n != n || s.seen&(1<<i) != 0 {
		return
	}
	s.seen |= 1 << i
	copy(s.data[chunk*i:], data)
	if i == n-1 {
		s.end = chunk*i + len(data)
	}
	if int(s.seen) == (1<<n)-1 {
		delete(a, id)
		return ch, s.data[:s.end]
	}
	return
}
