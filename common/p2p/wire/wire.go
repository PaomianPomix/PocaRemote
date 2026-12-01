// Package wire is the small, fixed-size rendezvous protocol. It carries no media,
// account token, caller-supplied destination, hostname or arbitrary payload.
package wire

import (
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"net/netip"
)

const Protocol = "poca-quic-v2"
const (
	Client byte = iota
	Host
)
const (
	Hello byte = iota + 1
	Challenge
	Prove
	Ready
)
const Size = 62 // magic / role / op / sid / 16-byte body / SHA256 MAC

// A grant is also the capability advertisement for the optional broker-assisted
// relay and for the local mapping probe ports. Both fields are optional; a v2
// endpoint only gets them when the server was started with those features.
type Grant struct {
	Protocol string `json:"protocol"`
	Port     int    `json:"port"`
	Seed     []byte `json:"seed"`     // only this endpoint's 32 random bytes
	Peer     []byte `json:"peer_key"` // opposite endpoint's ephemeral Ed25519 public key
	Relay    bool   `json:"relay,omitempty"`
	Probes   []int  `json:"probe_ports,omitempty"` // extra broker UDP ports, same server IP
}

func (g Grant) Valid() bool {
	if g.Protocol != Protocol || g.Port <= 0 || g.Port > 65535 || len(g.Seed) != 32 || len(g.Peer) != ed25519.PublicKeySize || len(g.Probes) > 4 {
		return false
	}
	seen := map[int]bool{g.Port: true}
	for _, p := range g.Probes {
		if p <= 0 || p > 65535 || seen[p] {
			return false
		}
		seen[p] = true
	}
	return true
}
func mac(key, msg []byte) []byte { h := hmac.New(sha256.New, key); h.Write(msg); return h.Sum(nil) }
func (g Grant) MACKey() []byte   { return mac(g.Seed, []byte(Protocol+"/rendezvous")) }
func (g Grant) Identity() ed25519.PrivateKey {
	return ed25519.NewKeyFromSeed(mac(g.Seed, []byte(Protocol+"/tls")))
}
func Pair(port int) (c, h Grant, err error) {
	c = Grant{Protocol: Protocol, Port: port, Seed: make([]byte, 32)}
	h = Grant{Protocol: Protocol, Port: port, Seed: make([]byte, 32)}
	if _, err = rand.Read(c.Seed); err != nil {
		return
	}
	if _, err = rand.Read(h.Seed); err != nil {
		return
	}
	c.Peer = h.Identity().Public().(ed25519.PublicKey)
	h.Peer = c.Identity().Public().(ed25519.PublicKey)
	return
}
func Packet(role, op byte, sid int64, body [16]byte, key []byte) []byte {
	var b [Size]byte
	copy(b[:], "PCR1")
	b[4], b[5] = role, op
	binary.BigEndian.PutUint64(b[6:14], uint64(sid))
	copy(b[14:30], body[:])
	copy(b[30:], mac(key, b[:30]))
	return b[:]
}
func Header(b []byte) (role, op byte, sid int64, ok bool) {
	if len(b) != Size || string(b[:4]) != "PCR1" || b[4] > Host {
		return
	}
	return b[4], b[5], int64(binary.BigEndian.Uint64(b[6:14])), true
}
func Authentic(b, key []byte) bool { return len(b) == Size && hmac.Equal(b[30:], mac(key, b[:30])) }

// Cookie proves return routability. Domain-separated from packets and bound to the
// observed IP:port; captured HELLO or PROVE datagrams can't redirect a peer.
func Cookie(secret []byte, sid int64, role byte, src netip.AddrPort) [16]byte {
	var b [15]byte
	binary.BigEndian.PutUint64(b[:], uint64(sid))
	b[8] = role
	a := src.Addr().As4()
	copy(b[9:], a[:])
	binary.BigEndian.PutUint16(b[13:], src.Port())
	return [16]byte(mac(secret, b[:])[:16])
}
func Endpoint(addr netip.AddrPort) (b [16]byte) {
	a := addr.Addr().As4()
	copy(b[:], a[:])
	binary.BigEndian.PutUint16(b[4:], addr.Port())
	return
}
func ParseEndpoint(b []byte) (netip.AddrPort, error) {
	if len(b) != 16 {
		return netip.AddrPort{}, errors.New("invalid endpoint")
	}
	a := netip.AddrPortFrom(netip.AddrFrom4([4]byte(b[:4])), binary.BigEndian.Uint16(b[4:]))
	if a.Port() == 0 || a.Addr().IsUnspecified() || a.Addr().IsMulticast() {
		return netip.AddrPort{}, errors.New("invalid peer endpoint")
	}
	return a, nil
}

// ---- broker-assisted relay frames ----
//
// The relay is deliberately not TURN: the two session endpoints keep their one
// authenticated UDP socket and the same rendezvous broker forwards a fixed-size
// data frame between the two *already proven* source addresses. A frame from an
// endpoint is authenticated with a per-session, per-role key and is only accepted
// from the address that completed the rendezvous challenge; the broker never
// accepts a caller-supplied destination. The receiving endpoint only accepts
// forwarded frames from the broker socket of the address it already talks to.
const (
	RelayMagic      = "PRL1"
	RelayData       = 1
	RelayMACSize    = 16
	RelayHeaderSize = 4 + 1 + 1 + 8 + RelayMACSize // magic / role / kind / sid / MAC
	RelayMaxPayload = 1400
)

// RelayKey derives a per-session relay key. It is independent of the TLS and
// rendezvous keys so a captured frame cannot be replayed as a check or a grant.
func (g Grant) RelayKey() []byte { return mac(g.Seed, []byte(Protocol+"/relay")) }

func relayHeader(role, kind byte, sid int64) [14]byte {
	var h [14]byte
	copy(h[:4], RelayMagic)
	h[4], h[5] = role, kind
	binary.BigEndian.PutUint64(h[6:], uint64(sid))
	return h
}

func relayMAC(key, header, payload []byte) [RelayMACSize]byte {
	msg := make([]byte, 0, len(header)+len(payload))
	msg = append(msg, header...)
	msg = append(msg, payload...)
	var out [RelayMACSize]byte
	copy(out[:], mac(key, msg))
	return out
}

// RelayEncode builds an endpoint-to-broker frame. The MAC binds role, kind, sid
// and the payload to this session; the broker additionally requires the proven
// source address, so neither a foreign host nor a replayed frame can inject data.
func RelayEncode(role byte, sid int64, payload, key []byte) []byte {
	if role > Host || len(payload) > RelayMaxPayload || len(key) == 0 {
		return nil
	}
	h := relayHeader(role, RelayData, sid)
	b := make([]byte, RelayHeaderSize+len(payload))
	copy(b, h[:])
	copy(b[RelayHeaderSize:], payload)
	tag := relayMAC(key, b[:14], b[RelayHeaderSize:])
	copy(b[14:], tag[:])
	return b
}

// RelayDecode validates a broker-bound relay frame and returns its payload.
func RelayDecode(b, key []byte) (role byte, sid int64, payload []byte, ok bool) {
	if len(key) == 0 || len(b) < RelayHeaderSize || len(b) > RelayHeaderSize+RelayMaxPayload ||
		string(b[:4]) != RelayMagic || b[5] != RelayData || b[4] > Host {
		return 0, 0, nil, false
	}
	role, sid = b[4], int64(binary.BigEndian.Uint64(b[6:14]))
	payload = b[RelayHeaderSize:]
	tag := relayMAC(key, b[:14], payload)
	if !hmac.Equal(b[14:30], tag[:]) {
		return 0, 0, nil, false
	}
	return role, sid, payload, true
}

// RelayForward builds the broker-to-peer frame. It carries no MAC: the peer
// checks the broker socket address and session id, and QUIC provides the
// end-to-end authentication of the payload.
func RelayForward(role byte, sid int64, payload []byte) []byte {
	if role > Host || len(payload) > RelayMaxPayload {
		return nil
	}
	h := relayHeader(role, RelayData, sid)
	b := make([]byte, RelayHeaderSize+len(payload))
	copy(b, h[:])
	copy(b[RelayHeaderSize:], payload)
	return b
}

// RelayOpen parses a broker-forwarded frame. MAC bytes must be zero.
func RelayOpen(b []byte, wantRole byte, sid int64) ([]byte, bool) {
	if len(b) < RelayHeaderSize || len(b) > RelayHeaderSize+RelayMaxPayload ||
		string(b[:4]) != RelayMagic || b[5] != RelayData || b[4] != wantRole ||
		int64(binary.BigEndian.Uint64(b[6:14])) != sid {
		return nil, false
	}
	for _, v := range b[14:30] {
		if v != 0 {
			return nil, false
		}
	}
	return b[RelayHeaderSize:], true
}

// IsRelayFrame reports whether b looks like any relay frame (sender or forwarded).
func IsRelayFrame(b []byte) bool {
	return len(b) >= RelayHeaderSize && len(b) <= RelayHeaderSize+RelayMaxPayload && string(b[:4]) == RelayMagic
}
