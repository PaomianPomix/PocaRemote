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

	"github.com/pocaremote/server/internal/store"
	"github.com/pocaremote/server/internal/turn"
	"github.com/pocaremote/server/internal/ws"
)

// Exercise the wire contract used by the native client, without touching live accounts.
func TestNativeAdminPanel(t *testing.T) {
	db, err := store.Open(filepath.Join(t.TempDir(), "panel.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := New(db, ws.New(db), turn.Config{})
	if err = s.BootstrapAdmin("a", "initial-test-pw"); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(s.Routes())
	defer srv.Close()
	cl := srv.Client()
	cl.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	call := func(method, path, bearer, body string, want int) []byte {
		t.Helper()
		req, e := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if e != nil {
			t.Fatal(e)
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, e := cl.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		data, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
		}
		if resp.StatusCode != want {
			t.Fatalf("%s %s: got %d, want %d", method, path, resp.StatusCode, want)
		}
		return data
	}
	login := func(body string) string {
		t.Helper()
		var r struct{ Token string }
		if e := json.Unmarshal(call("POST", "/api/auth/login", "", body, 200), &r); e != nil || r.Token == "" {
			t.Fatal("missing account token")
		}
		return r.Token
	}
	admin := login(`{"name":"a","password":"initial-test-pw"}`)
	for _, path := range []string{"/", "/panel", "/panel/", "/panel/index.html"} {
		for _, tok := range []string{"", admin} {
			call("GET", path, tok, "", 404)
		}
	}
	call("GET", "/api/users", "", "", 401)
	var member struct{ ID int64 }
	if e := json.Unmarshal(call("POST", "/api/users", admin, `{"name":"m","password":"member-test-pw","role":"member"}`, 201), &member); e != nil || member.ID == 0 {
		t.Fatal("member not created")
	}
	var users []store.User
	if e := json.Unmarshal(call("GET", "/api/users", admin, "", 200), &users); e != nil || len(users) != 2 || users[0].Role != "admin" || users[1].Role != "member" {
		t.Fatal("directory must report actual roles")
	}
	mt := login(`{"name":"m","password":"member-test-pw"}`)
	for _, p := range []string{"/api/users", "/api/audit", "/api/sessions/active"} {
		call("GET", p, mt, "", 403)
		call("GET", p, admin, "", 200)
	}
	call("POST", "/api/groups", mt, `{"name":"denied"}`, 403)
	for _, p := range []string{"/api/me", "/api/devices", "/api/groups", "/api/capabilities"} {
		call("GET", p, admin, "", 200)
	}
	call("PATCH", fmt.Sprintf("/api/users/%d", member.ID), admin, `{"password":"new-test-only-secret"}`, 200)
	var detail string
	if e := db.QueryRow(`SELECT detail_json FROM audit_log WHERE action='user.patch' ORDER BY id DESC LIMIT 1`).Scan(&detail); e != nil || strings.Contains(detail, "new-test-only-secret") || !strings.Contains(detail, `"password_changed":true`) {
		t.Fatal("unsafe or missing password change audit")
	}
	db.Audit(0, "user.patch", "legacy", map[string]any{"password": "older-test-only-secret", "disabled": true})
	audit := call("GET", "/api/audit", admin, "", 200)
	if bytes.Contains(audit, []byte("test-only-secret")) || !bytes.Contains(audit, []byte(`"disabled":true`)) {
		t.Fatal("legacy password details exposed or useful fields lost")
	}
}
