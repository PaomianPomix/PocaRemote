package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestAccountOwnershipIsPerDirectoryAndReleasable(t *testing.T) {
	dir := t.TempDir()
	first, err := lockAccountState(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	if second, err := lockAccountState(dir); !errors.Is(err, errAgentBusy) {
		if second != nil {
			second.Close()
		}
		t.Fatal("second writer was not rejected", err)
	}
	other, err := lockAccountState(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	first.Close()
	again, err := lockAccountState(dir)
	if err != nil {
		t.Fatal("state remained busy after owner exit", err)
	}
	again.Close()
}

// The server does not send an application heartbeat. Its default WebSocket
// ping handler must still put bytes on the reverse-proxy -> host path.
func TestAccountHeartbeatKeepsBothDirectionsAlive(t *testing.T) {
	gotHB := make(chan bool, 1)
	up := websocket.Upgrader{}
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := up.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer c.Close()
		var m map[string]string
		gotHB <- c.ReadJSON(&m) == nil && m["type"] == "hb" && len(m) == 1
		c.ReadMessage() // dispatch control frames until client closes
	}))
	defer srv.Close()
	pool := x509.NewCertPool()
	pool.AddCert(srv.Certificate())
	d := websocket.Dialer{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}
	c, _, err := d.Dial("wss"+strings.TrimPrefix(srv.URL, "https"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	pong := make(chan struct{}, 1)
	c.SetPongHandler(func(string) error { pong <- struct{}{}; return nil })
	go c.ReadMessage()
	if err = sendHeartbeat(c, true, c.WriteJSON); err != nil {
		t.Fatal(err)
	}
	select {
	case ok := <-gotHB:
		if !ok {
			t.Fatal("application heartbeat not received")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no heartbeat")
	}
	select {
	case <-pong:
	case <-time.After(3 * time.Second):
		t.Fatal("no return-path pong")
	}
}

func TestLegacyHeartbeatStaysOneWayAndWriteFailureStops(t *testing.T) {
	calls := 0
	if err := sendHeartbeat(nil, false, func(any) error { calls++; return nil }); err != nil || calls != 1 {
		t.Fatal("legacy heartbeat changed")
	}
	failure := errors.New("disconnected")
	if !errors.Is(sendHeartbeat(nil, true, func(any) error { return failure }), failure) {
		t.Fatal("ignored write failure")
	}
}
