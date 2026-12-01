package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPersistAccountGrant(t *testing.T) {
	dir := t.TempDir()
	grant := map[string]any{"session_id": 12, "expires_at": time.Now().Unix() + 60, "scope": map[string]bool{"input_keyboard": false}, "token": "local-test-ticket", "client_cert_sha256": strings.Repeat("ab", 32)}
	encode := func() []byte {
		b, e := json.Marshal(grant)
		if e != nil {
			t.Fatal(e)
		}
		return b
	}
	first := string(encode())
	if id, e := persistGrant(dir, []byte(first), true); id != 12 || e != nil {
		t.Fatal(id, e)
	}
	for _, field := range []string{"client_cert_sha256", "expires_at", "token", "scope"} {
		orig := grant[field]
		delete(grant, field)
		if _, e := persistGrant(dir, encode(), true); e == nil {
			t.Fatalf("accepted missing %s", field)
		}
		grant[field] = orig
	}
	b, e := os.ReadFile(filepath.Join(dir, "poca-session.json"))
	if e != nil || string(b) != first {
		t.Fatal("bad grant overwrote valid grant", e)
	}
	grant["expires_at"] = time.Now().Unix() - 1
	if _, e = persistGrant(dir, encode(), true); e == nil {
		t.Fatal("accepted expired grant")
	}
	grant["expires_at"] = time.Now().Unix() + 90
	grant["session_id"] = 13
	if id, e := persistGrant(dir, encode(), true); e != nil || id != 13 {
		t.Fatal("failed to replace grant", e)
	}
}
