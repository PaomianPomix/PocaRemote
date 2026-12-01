package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pocaremote/p2p/wire"
	"github.com/pocaremote/server/internal/rendezvous"
	"github.com/pocaremote/server/internal/store"
	"github.com/pocaremote/server/internal/token"
	"github.com/pocaremote/server/internal/turn"
	"github.com/pocaremote/server/internal/ws"
	"golang.org/x/crypto/bcrypt"
)

func TestAccountDeviceLifecycle(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	broker, err := rendezvous.Listen("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer broker.Close()
	reg := ws.NewWithBroker(db, broker)
	// A legacy operator may have enabled TURN explicitly. Account clients still receive no relay.
	srv := httptest.NewServer(New(db, reg, turn.Config{Port: 3478}).Routes())
	defer srv.Close()
	call := func(method, path, bearer string, body any, status int, out any) {
		t.Helper()
		b, _ := json.Marshal(body)
		r, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(string(b)))
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, e := srv.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		if resp.StatusCode != status {
			payload, _ := io.ReadAll(resp.Body)
			t.Fatalf("%s %s: got %d wanted %d: %s", method, path, resp.StatusCode, status, payload)
		}
		if out != nil {
			if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
				t.Fatal(err)
			}
		}
	}
	user := func(name, role string) (int64, string) {
		t.Helper()
		hash, e := bcrypt.GenerateFromPassword([]byte("test-password"), bcrypt.MinCost)
		if e != nil {
			t.Fatal(e)
		}
		id, e := db.CreateUser(name, string(hash), role, nil)
		if e != nil {
			t.Fatal(e)
		}
		var result struct{ Token string }
		call("POST", "/api/auth/login", "", map[string]any{"name": name, "password": "test-password"}, 200, &result)
		return id, result.Token
	}
	ownerID, owner := user("owner", "member")
	adminID, admin := user("admin", "admin")
	_, other := user("other", "member")
	var d struct {
		ID    int64
		Token string `json:"device_token"`
	}
	call("POST", "/api/me/devices", owner, map[string]any{"name": "desk", "platform": "windows", "owner_user_id": adminID}, 201, &d)
	if d.ID <= 0 || d.Token == "" {
		t.Fatal("missing device identity")
	}
	list := func(bearer string) []store.Device {
		var ds []store.Device
		call("GET", "/api/me/devices", bearer, nil, 200, &ds)
		return ds
	}
	if len(list(admin)) != 0 || len(list(other)) != 0 {
		t.Fatal("account directory leaked devices")
	}
	if got := list(owner); len(got) != 1 || got[0].OwnerUserID != ownerID || got[0].Online {
		t.Fatal("wrong directory state")
	}
	var panel []store.Device
	call("GET", "/api/devices", admin, nil, 200, &panel)
	if len(panel) != 1 {
		t.Fatal("admin inventory regression")
	}
	path := "/api/session/request"
	digest := strings.Repeat("ab", 32)
	req := map[string]any{"host_device_id": d.ID, "client_cert_sha256": digest}
	rm := fmt.Sprintf("/api/me/devices/%d", d.ID)
	call("GET", "/api/me/devices", "", nil, 401, nil)
	call("POST", path, owner, req, 409, nil)
	call("POST", path, admin, req, 404, nil)
	call("POST", path, other, req, 404, nil)
	call("DELETE", rm, admin, nil, 404, nil)
	call("GET", fmt.Sprintf("/api/capabilities?kind=device&id=%d", d.ID), other, nil, 404, nil)
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	headers := http.Header{"Authorization": {"Bearer " + d.Token}}
	c, _, e := websocket.DefaultDialer.Dial(wsURL+"/api/ws", headers)
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	var welcome map[string]any
	if e = c.ReadJSON(&welcome); e != nil {
		t.Fatal(e)
	}
	if e = c.WriteJSON(map[string]any{"type": "register", "capabilities": map[string]any{"server_cert_der": "fixture-pin", "https_port": 47984}, "candidates": []any{map[string]string{"kind": "local", "addr": "192.0.2.1:47989"}}}); e != nil {
		t.Fatal(e)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !reg.Online(d.ID) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if !reg.Online(d.ID) {
		t.Fatal("registration timed out")
	}
	call("POST", path, owner, map[string]any{"host_device_id": d.ID}, 400, nil)
	call("POST", path, owner, map[string]any{"host_device_id": d.ID, "client_cert_sha256": "abc"}, 400, nil)
	call("POST", path, owner, map[string]any{"host_device_id": d.ID, "client_device_id": 999, "client_cert_sha256": digest}, 404, nil)
	p2preq := map[string]any{"host_device_id": d.ID, "client_cert_sha256": digest, "transport": wire.Protocol}
	call("POST", path, owner, p2preq, 409, nil) // older agent never gets a WAN grant
	call("POST", path, other, p2preq, 404, nil)
	if e = c.WriteJSON(map[string]any{"type": "register", "capabilities": map[string]any{"server_cert_der": "fixture-pin", "https_port": 47984, "account_p2p": wire.Protocol}}); e != nil {
		t.Fatal(e)
	}
	deadline = time.Now().Add(2 * time.Second)
	for {
		dev, e := db.DeviceByID(d.ID)
		if e != nil {
			t.Fatal(e)
		}
		if strings.Contains(string(dev.Capabilities), wire.Protocol) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("capability update timeout")
		}
		time.Sleep(time.Millisecond)
	}
	// Ack once negatively, then positively. Only a persisted, peer-bound grant may be returned.
	ack := func(ok bool) <-chan error {
		dch := make(chan error, 1)
		go func() {
			var grant struct {
				ID    int64  `json:"session_id"`
				Hash  string `json:"client_cert_sha256"`
				Token string
			}
			c.SetReadDeadline(time.Now().Add(4 * time.Second))
			e := c.ReadJSON(&grant)
			if e == nil && (grant.ID <= 0 || grant.Hash != digest || grant.Token == "") {
				e = fmt.Errorf("incorrect grant")
			}
			if e == nil {
				e = c.WriteJSON(map[string]any{"type": "session_ready", "session_id": grant.ID, "ok": ok})
			}
			dch <- e
		}()
		return dch
	}
	done := ack(false)
	call("POST", path, owner, req, 409, nil)
	if e = <-done; e != nil {
		t.Fatal(e)
	}
	done = ack(true)
	var reply struct {
		Token string
		Pin   string `json:"server_cert_der"`
		Scope map[string]bool
		Turn  json.RawMessage
	}
	call("POST", path, owner, req, 201, &reply)
	if e = <-done; e != nil {
		t.Fatal(e)
	}
	if reply.Token == "" || reply.Pin != "fixture-pin" || reply.Scope["use_turn_relay"] || len(reply.Turn) > 0 {
		t.Fatal("wrong direct-only session reply")
	}
	if active, e := db.ActiveSessions(); e != nil || len(active) != 1 {
		t.Fatal("unacknowledged grant remained active", e)
	}
	active, e := db.SessionByToken(token.Hash(reply.Token))
	if e != nil || active == nil || active.UserID != ownerID {
		t.Fatal("expected live session", e)
	}
	// WSS host and HTTPS client receive different private seeds and only each other's public key.
	old := reply.Token
	hostGrant := make(chan wire.Grant, 1)
	go func() {
		var grant struct {
			ID  int64      `json:"session_id"`
			P2P wire.Grant `json:"p2p"`
		}
		if c.ReadJSON(&grant) == nil {
			_ = c.WriteJSON(map[string]any{"type": "session_ready", "session_id": grant.ID, "ok": true})
		}
		hostGrant <- grant.P2P
	}()
	var direct struct {
		Token string
		P2P   wire.Grant
		Turn  json.RawMessage
	}
	call("POST", path, owner, p2preq, 201, &direct)
	h := <-hostGrant
	if !direct.P2P.Valid() || !h.Valid() || h.Port != broker.Port() || direct.P2P.Port != h.Port || bytes.Equal(direct.P2P.Seed, h.Seed) || !bytes.Equal(direct.P2P.Peer, h.Identity()[32:]) || !bytes.Equal(h.Peer, direct.P2P.Identity()[32:]) || len(direct.Turn) > 0 {
		t.Fatal("invalid direct-only role grants")
	}
	if v, e := db.SessionByToken(token.Hash(old)); e != nil || v != nil {
		t.Fatal("replaced LAN ticket still active")
	}
	if legacy, resp, e := websocket.DefaultDialer.Dial(wsURL+"/api/client-ws?session="+direct.Token, nil); e == nil {
		legacy.Close()
		t.Fatal("account ticket accepted by legacy punch protocol")
	} else if resp == nil || resp.StatusCode != 403 {
		t.Fatal("wrong legacy punch refusal")
	} else {
		resp.Body.Close()
	}

	reply.Token = direct.Token
	call("DELETE", rm, owner, nil, 204, nil)
	if len(list(owner)) != 0 || reg.Online(d.ID) {
		t.Fatal("device remained in directory")
	}
	call("POST", path, owner, req, 404, nil)
	active, e = db.SessionByToken(token.Hash(reply.Token))
	if e != nil || active != nil {
		t.Fatal("removed device kept live ticket", e)
	}
	_, resp, e := websocket.DefaultDialer.Dial(wsURL+"/api/ws", headers)
	if e == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatal("removed credential accepted")
	}
	resp.Body.Close()
}
