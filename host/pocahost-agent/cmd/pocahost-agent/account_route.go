package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/url"
	"time"

	"github.com/pocaremote/p2p/bridge"
	"github.com/pocaremote/p2p/wire"
)

// Owned solely by the authenticated account WSS read loop. Cancel and JOIN on
// every grant (including LAN), WSS loss, revocation, parent exit or expiry.
type accountRoute struct {
	cancel context.CancelFunc
	done   chan struct{}
}

func (r *accountRoute) stop() {
	if r.cancel != nil {
		r.cancel()
		<-r.done
		r.cancel = nil
	}
}
func (r *accountRoute) install(parent context.Context, data []byte) (int64, error) {
	var m struct {
		SID     int64       `json:"session_id"`
		Expires int64       `json:"expires_at"`
		P2P     *wire.Grant `json:"p2p"`
	}
	if e := json.Unmarshal(data, &m); e != nil {
		return 0, e
	}
	r.stop()
	if m.P2P != nil {
		if !m.P2P.Valid() || *streamPort < 1030 || *streamPort > 65514 {
			return m.SID, errors.New("invalid account direct route")
		} // Sunshine needs only its regular grant, never the private transport seed.
		var grant map[string]json.RawMessage
		if e := json.Unmarshal(data, &grant); e != nil {
			return m.SID, e
		}
		delete(grant, "p2p")
		data, _ = json.Marshal(grant)
	}
	sid, e := persistGrant(*state, data, true)
	if e != nil || m.P2P == nil {
		return sid, e
	}
	u, e := url.Parse(*server)
	if e != nil || u.Hostname() == "" {
		return sid, errors.New("invalid service origin")
	}
	ctx, cancel := context.WithCancel(parent)
	r.cancel = cancel
	r.done = make(chan struct{})
	done := r.done
	go func() {
		defer close(done)
		check := ""
		cfg := bridge.Config{SID: sid, Role: wire.Host, Grant: *m.P2P, ServiceHost: u.Hostname(), BasePort: *streamPort, Expires: time.Unix(m.Expires, 0),
			OnPeerVerified: func(v string) { check = v; log.Printf("[p2p] id=%d peer-check=%s", sid, v) },
			OnLocalNAT:     func(v string) { log.Printf("[p2p] id=%d local-nat=%s", sid, v) },
		}
		err := bridge.Run(ctx, cfg, net.IPv4(127, 0, 0, 1), func() {
			path := "udp-quic-direct"
			if check == "relay" {
				path = "udp-quic-relay"
			}
			log.Printf("[p2p] id=%d path=%s ready", sid, path)
		})
		if err != nil && ctx.Err() == nil {
			log.Printf("[p2p] id=%d ended: %v", sid, err)
		}
	}()
	return sid, nil
}
