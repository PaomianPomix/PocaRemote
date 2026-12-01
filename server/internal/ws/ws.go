// Package ws implements the device signaling WebSocket: device
// registration/heartbeat, server→host event push (e.g. incoming session),
// and the v1.5 punch coordination plane:
//
//   - client peers authenticate with a PocaServer session ticket and are
//     keyed by session id;
//   - the server relays the client's punch candidates to the session's
//     host device;
//   - both sides report the punch result for auditing (success rate/RTT).
package ws

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pocaremote/p2p/wire"
	"github.com/pocaremote/server/internal/rendezvous"
	"github.com/pocaremote/server/internal/store"
	"github.com/pocaremote/server/internal/token"
)

const (
	hbInterval   = 25 * time.Second
	offlineAfter = 90 * time.Second
	writeWait    = 5 * time.Second
	punchWait    = 45 * time.Second // maximum lifetime of a client punch peer
)

// Registry keeps live device connections and session-scoped client peers.
type Registry struct {
	mu      sync.Mutex
	peers   map[int64]*peer
	clients map[int64]*peer // session_id -> client peer (punch coordination)
	broker  *rendezvous.Broker
	db      *store.DB
}

type peer struct {
	deviceID   int64
	sessionID  int64
	conn       *websocket.Conn
	lastSeen   time.Time
	send       chan []byte
	done       chan struct{}
	registered bool
	accountP2P bool
	accountSID int64 // current acknowledged single-grant account session, under Registry.mu
	// Protected by Registry.mu. Replies are scoped to the connection we pushed to.
	pending map[int64]chan bool
}

// New creates a registry.
func New(db *store.DB) *Registry {
	return NewWithBroker(db, nil)
}
func (r *Registry) P2PPort() int { return r.broker.Port() }

// P2PRelay reports whether the operator enabled broker-assisted relay.
func (r *Registry) P2PRelay() bool { return r.broker.RelayEnabled() }

// P2PProbePorts are the extra broker ports clients may use to measure their own
// NAT mapping behaviour. Empty when the operator did not open any.
func (r *Registry) P2PProbePorts() []int { return r.broker.ProbePorts() }
func NewWithBroker(db *store.DB, broker *rendezvous.Broker) *Registry {
	r := &Registry{broker: broker, peers: make(map[int64]*peer), clients: make(map[int64]*peer), db: db}
	go r.monitor()
	return r
}

var upgrader = websocket.Upgrader{
	CheckOrigin: func(*http.Request) bool { return true },
}

type envelope struct {
	Type string `json:"type"`
}

// ---------- device signaling (host side) ----------

// HandleWS serves GET /api/ws?token=<device_token>.
func (r *Registry) HandleWS(w http.ResponseWriter, req *http.Request) {
	raw := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
	if raw == "" {
		raw = req.URL.Query().Get("token")
	} // legacy agents
	if raw == "" {
		http.Error(w, `{"error":"missing token"}`, http.StatusUnauthorized)
		return
	}
	dev, err := r.db.DeviceByToken(token.Hash(raw))
	if err != nil || dev == nil {
		http.Error(w, `{"error":"invalid device token"}`, http.StatusUnauthorized)
		return
	}
	if !dev.Approved {
		http.Error(w, `{"error":"device not approved"}`, http.StatusForbidden)
		return
	}

	conn, err := upgrader.Upgrade(w, req, nil)
	if err != nil {
		return
	}
	p := &peer{deviceID: dev.ID, conn: conn, lastSeen: time.Now(), send: make(chan []byte, 16), done: make(chan struct{})}

	r.mu.Lock()
	if old, ok := r.peers[dev.ID]; ok { // kick old connection (host restart etc.)
		r.forgetRoute(old)
		old.conn.Close()
	}
	r.peers[dev.ID] = p
	r.mu.Unlock()

	defer close(p.done)
	conn.SetReadLimit(64 << 10)
	go p.writer()
	p.sendJSON(map[string]any{"type": "welcome", "device_id": dev.ID, "server_time": time.Now().Unix()})

	defer func() {
		r.mu.Lock()
		if cur, ok := r.peers[dev.ID]; ok && cur == p {
			r.forgetRoute(p)
			delete(r.peers, dev.ID)
		}
		r.mu.Unlock()
		p.conn.Close()
	}()

	// Recheck after publishing this peer: a revoke concurrent with the upgrade
	// either wins here, or Disconnect sees and closes the registered socket.
	if check, err := r.db.DeviceByToken(token.Hash(raw)); err != nil || check == nil || !check.Approved {
		return
	}
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		r.mu.Lock()
		p.lastSeen = time.Now()
		r.mu.Unlock()
		var env envelope
		if err := json.Unmarshal(data, &env); err != nil {
			continue
		}
		switch env.Type {
		case "register":
			r.handleRegister(p, data)
		case "session_ready":
			var ack struct {
				SessionID int64 `json:"session_id"`
				OK        bool  `json:"ok"`
			}
			if json.Unmarshal(data, &ack) == nil {
				r.mu.Lock()
				if ch := p.pending[ack.SessionID]; ch != nil {
					select {
					case ch <- ack.OK:
					default:
					}
				}
				r.mu.Unlock()
			}
		case "hb":
			r.db.TouchDevice(p.deviceID)
		case "punch":
			// host-side punch result report
			r.handlePunchReport(data, p.deviceID, 0)
		default:
			// unknown message: ignore (forward-compat)
		}
	}
}

type registerMsg struct {
	Type         string          `json:"type"`
	AgentVersion string          `json:"agent_version"`
	Capabilities json.RawMessage `json:"capabilities"`
	Candidates   json.RawMessage `json:"candidates"`
}

func (r *Registry) handleRegister(p *peer, data []byte) {
	var m registerMsg
	if err := json.Unmarshal(data, &m); err != nil {
		return
	}
	capJSON, candJSON := "", ""
	if len(m.Capabilities) > 0 {
		capJSON = string(m.Capabilities)
	}
	if len(m.Candidates) > 0 {
		candJSON = string(m.Candidates)
	}
	if err := r.db.UpdateDeviceStatus(p.deviceID, m.AgentVersion, capJSON, candJSON); err != nil {
		log.Printf("[ws] device %d register update: %v", p.deviceID, err)
	} else {
		r.mu.Lock()
		var advertised struct {
			Protocol string `json:"account_p2p"`
			Cert     string `json:"server_cert_der"`
		}
		_ = json.Unmarshal(m.Capabilities, &advertised)
		p.accountP2P = advertised.Protocol == wire.Protocol && advertised.Cert != ""
		p.registered = true
		r.mu.Unlock()
		log.Printf("[ws] device %d registered (agent=%s)", p.deviceID, m.AgentVersion)
	}
}

// ---------- punch coordination (client side) ----------

// HandleClientWS serves GET /api/client-ws?session=<session_ticket>.
// The peer is keyed by the session id; punch candidates are relayed to
// the session's host device.
func (r *Registry) HandleClientWS(w http.ResponseWriter, req *http.Request) {
	raw := req.URL.Query().Get("session")
	if raw == "" {
		http.Error(w, `{"error":"missing session"}`, http.StatusUnauthorized)
		return
	}
	sess, err := r.db.SessionByToken(token.Hash(raw))
	if err != nil || sess == nil {
		http.Error(w, `{"error":"invalid or expired session"}`, http.StatusUnauthorized)
		return
	}

	// Account tickets are never credentials for the old arbitrary-candidate lab protocol.
	dev, err := r.db.DeviceByID(sess.HostDeviceID)
	if err != nil || dev == nil {
		http.Error(w, `{"error":"host unavailable"}`, http.StatusForbidden)
		return
	}
	var advertised struct {
		Cert string `json:"server_cert_der"`
	}
	_ = json.Unmarshal(dev.Capabilities, &advertised)
	if advertised.Cert != "" {
		http.Error(w, `{"error":"legacy punch unavailable for account sessions"}`, http.StatusForbidden)
		return
	}

	conn, err := upgrader.Upgrade(w, req, nil)
	if err != nil {
		return
	}
	p := &peer{deviceID: sess.HostDeviceID, sessionID: sess.ID, conn: conn,
		lastSeen: time.Now(), send: make(chan []byte, 16), done: make(chan struct{})}

	r.mu.Lock()
	if old, ok := r.clients[sess.ID]; ok {
		old.conn.Close()
	}
	r.clients[sess.ID] = p
	r.mu.Unlock()

	defer close(p.done)
	conn.SetReadLimit(64 << 10)
	go p.writer()
	p.sendJSON(map[string]any{"type": "welcome", "session_id": sess.ID,
		"host_device_id": sess.HostDeviceID, "server_time": time.Now().Unix()})

	defer func() {
		r.mu.Lock()
		if cur, ok := r.clients[sess.ID]; ok && cur == p {
			delete(r.clients, sess.ID)
		}
		r.mu.Unlock()
		p.conn.Close()
	}()

	if check, err := r.db.SessionByToken(token.Hash(raw)); err != nil || check == nil {
		return
	}
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		r.mu.Lock()
		p.lastSeen = time.Now()
		r.mu.Unlock()
		var env envelope
		if err := json.Unmarshal(data, &env); err != nil {
			continue
		}
		switch env.Type {
		case "punch":
			var msg struct {
				Action     string          `json:"action"`
				Candidates json.RawMessage `json:"candidates"`
				Ok         *bool           `json:"ok"`
				RttMs      *float64        `json:"rtt_ms"`
				Peer       string          `json:"peer"`
			}
			if err := json.Unmarshal(data, &msg); err != nil {
				continue
			}
			switch msg.Action {
			case "candidates":
				// relay the client's candidates to the session's host
				ok := r.PushToHost(p.deviceID, map[string]any{
					"type":       "client_candidates",
					"session_id": p.sessionID,
					"candidates": json.RawMessage(msg.Candidates),
				})
				log.Printf("[punch] session %d candidates relayed to host %d: %v", p.sessionID, p.deviceID, ok)
				p.sendJSON(map[string]any{"type": "punch_relayed", "host_pushed": ok})
			case "result":
				// client-side outcome report
				r.handlePunchReport(data, 0, p.sessionID)
			}
		default:
			// ignore
		}
	}
}

// handlePunchReport audits a punch outcome from either side.
func (r *Registry) handlePunchReport(data []byte, deviceID, sessionID int64) {
	var msg struct {
		SessionID int64    `json:"session_id"`
		Ok        *bool    `json:"ok"`
		RttMs     *float64 `json:"rtt_ms"`
		Peer      string   `json:"peer"`
	}
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}
	sid := msg.SessionID
	if sid == 0 {
		sid = sessionID
	}
	ok := false
	if msg.Ok != nil {
		ok = *msg.Ok
	}
	rtt := 0.0
	if msg.RttMs != nil {
		rtt = *msg.RttMs
	}
	r.db.Audit(0, "punch.result", "session", map[string]any{
		"session_id": sid, "device_id": deviceID, "ok": ok,
		"rtt_ms": rtt, "peer": msg.Peer,
	})
	if ok {
		log.Printf("[punch] session %d: HOLE OPENED (rtt=%.1fms peer=%s)", sid, rtt, msg.Peer)
	} else {
		log.Printf("[punch] session %d: failed (peer=%s)", sid, msg.Peer)
	}
}

// ---------- shared helpers ----------

func (p *peer) writer() {
	for {
		var msg []byte
		select {
		case <-p.done:
			return
		case msg = <-p.send:
		}
		p.conn.SetWriteDeadline(time.Now().Add(writeWait))
		if err := p.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
			return
		}
	}
}

func (p *peer) sendJSON(v any) bool {
	b, err := json.Marshal(v)
	if err != nil {
		return false
	}
	select {
	case p.send <- b:
		return true
	default:
		return false // slow consumer
	}
}

// PushToHost delivers an event to the online host device.
func (r *Registry) PushToHost(deviceID int64, v any) bool {
	r.mu.Lock()
	p, ok := r.peers[deviceID]
	r.mu.Unlock()
	if !ok {
		return false
	}
	return p.sendJSON(v)
}

// DeliverSession waits for the same authenticated agent to persist the grant. A
// queued WS message is not evidence the local streaming host can use the ticket.
func (r *Registry) DeliverSession(ctx context.Context, deviceID, sid int64, msg any, route *rendezvous.Route) bool {
	r.mu.Lock()
	p := r.peers[deviceID]
	if p == nil || !p.registered || len(p.pending) != 0 || (route != nil && !p.accountP2P) {
		r.mu.Unlock()
		return false
	}
	ch := make(chan bool, 1)
	p.pending = map[int64]chan bool{sid: ch}
	r.mu.Unlock()
	defer func() { r.mu.Lock(); delete(p.pending, sid); r.mu.Unlock() }()
	if !p.sendJSON(msg) {
		return false
	}
	select {
	case ok := <-ch:
		r.mu.Lock()
		defer r.mu.Unlock()
		if !ok || r.peers[deviceID] != p {
			return false
		}
		r.forgetRoute(p)
		if route != nil && (r.broker == nil || !r.broker.Add(sid, route.Client, route.Host, route.Expires)) {
			return false
		}
		p.accountSID = sid
		return true
	case <-p.done:
		return false
	case <-ctx.Done():
		return false
	}
}

// Called under Registry.mu: a stale connection can only remove its own slot.
func (r *Registry) forgetRoute(p *peer) {
	if p.accountSID != 0 {
		r.broker.Drop(p.accountSID)
		r.db.EndSession(p.accountSID, "grant replaced or signaling closed")
		p.accountSID = 0
	}
}

// Disconnect drops both ends of signaling when a host loses its account grant.
func (r *Registry) Disconnect(id int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if p := r.peers[id]; p != nil {
		r.forgetRoute(p)
		delete(r.peers, id)
		p.conn.Close()
	}
	for sid, p := range r.clients {
		if p.deviceID == id {
			delete(r.clients, sid)
			p.conn.Close()
		}
	}
}

// Online reports liveness of a device.
func (r *Registry) Online(deviceID int64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.peers[deviceID]
	return ok && p.registered && time.Since(p.lastSeen) < offlineAfter
}

// OnlineIDs lists currently online device ids.
func (r *Registry) OnlineIDs() []int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]int64, 0, len(r.peers))
	for id, p := range r.peers {
		if p.registered && time.Since(p.lastSeen) < offlineAfter {
			out = append(out, id)
		}
	}
	return out
}

// OnlineCount returns the number of live devices.
func (r *Registry) OnlineCount() int {
	return len(r.OnlineIDs())
}

func (r *Registry) monitor() {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	for range t.C {
		r.mu.Lock()
		for id, p := range r.peers {
			if time.Since(p.lastSeen) > offlineAfter {
				log.Printf("[ws] device %d offline (heartbeat timeout)", id)
				r.forgetRoute(p)
				p.conn.Close()
				delete(r.peers, id)
			}
		}
		// punch peers are short-lived by design
		now := time.Now()
		for sid, p := range r.clients {
			if now.Sub(p.lastSeen) > punchWait {
				p.conn.Close()
				delete(r.clients, sid)
			}
		}
		r.mu.Unlock()
	}
}
