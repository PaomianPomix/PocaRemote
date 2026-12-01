//go:build android

package main

/*
#include <stdlib.h>
*/
import "C"
import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net"
	"sync"
	"time"

	"github.com/pocaremote/p2p/bridge"
	"github.com/pocaremote/p2p/wire"
)

type handle struct {
	ctx  context.Context
	stop context.CancelFunc
}

var registry = struct {
	sync.Mutex
	next   int64
	active map[int64]handle
}{active: map[int64]handle{}}

//export pocaNew
func pocaNew() C.longlong {
	registry.Lock()
	defer registry.Unlock()
	registry.next++
	ctx, cancel := context.WithCancel(context.Background())
	registry.active[registry.next] = handle{ctx, cancel}
	return C.longlong(registry.next)
}

//export pocaClose
func pocaClose(h C.longlong) {
	registry.Lock()
	defer registry.Unlock()
	if v, ok := registry.active[int64(h)]; ok {
		delete(registry.active, int64(h))
		v.stop()
	}
}

//export pocaStart
func pocaStart(h, sid C.longlong, base C.int, expires C.longlong, server, grant *C.char) *C.char {
	registry.Lock()
	r, ok := registry.active[int64(h)]
	registry.Unlock()
	if !ok {
		return C.CString("cancel")
	}
	var g wire.Grant
	if json.Unmarshal([]byte(C.GoString(grant)), &g) != nil {
		return C.CString("grant")
	}
	var octets [3]byte
	if _, e := rand.Read(octets[:]); e != nil {
		return C.CString("local")
	}
	ip := net.IPv4(127, 1+octets[0]%254, octets[1], octets[2])
	cfg := bridge.Config{SID: int64(sid), Role: wire.Client, Grant: g, ServiceHost: C.GoString(server), BasePort: int(base), Expires: time.Unix(int64(expires), 0)}
	check, mapping := "unseen", bridge.NATUnknown
	cfg.OnPeerVerified = func(v string) { check = v } // before close(ready) in the same goroutine
	cfg.OnLocalNAT = func(v string) { mapping = v }
	ready, done := make(chan struct{}), make(chan error, 1)
	go func() { defer pocaClose(h); done <- bridge.Run(r.ctx, cfg, ip, func() { close(ready) }) }()
	select {
	case <-ready:
		return C.CString(ip.String() + "|" + check + "|" + mapping)
	case err := <-done:
		if errors.Is(err, bridge.ErrRendezvous) {
			return C.CString("rendezvous")
		}
		var hs *bridge.HandshakeError
		if errors.As(err, &hs) {
			why := ""
			switch hs.Check {
			case "verified-new-port", "verified":
				why = "peer-verified"
			case "relay":
				why = "peer-relay-failed"
			case "signed-only":
				why = "peer-signed"
			case "unseen":
				why = "peer-unseen"
			default:
				why = "peer"
			}
			return C.CString(why + "|" + hs.PeerNAT)
		}
		if errors.Is(err, bridge.ErrPeer) {
			return C.CString("peer")
		}
		return C.CString("local")
	}
}
func main() {}
