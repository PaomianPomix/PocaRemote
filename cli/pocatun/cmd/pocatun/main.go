// Command pocatun is the PocaRemote punch/overlay client: it requests a
// control session for a host device, performs a same-socket STUN
// self-check, reports punch candidates over the client WS, collides
// with the host's punch socket, and reports the outcome.
//
// Slice 2 (next) upgrades the established hole into a KCP tunnel that
// bridges the GameStream port set to 127.0.0.1.
package main

import (
	"crypto/rand"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

var (
	server  = flag.String("server", "", "PocaServer base url, e.g. https://poca.example.org:8443")
	user    = flag.String("user", "", "panel username")
	pass    = flag.String("pass", "", "panel password")
	hostDev = flag.Int64("host-device", 0, "host device id from the panel")
	insecure = flag.Bool("k", false, "skip TLS verification")
)

func main() {
	flag.Parse()
	if *server == "" || *user == "" || *pass == "" || *hostDev == 0 {
		fmt.Println("usage: pocatun --server https://IP:48080 --user admin --pass xxx --host-device 6")
		os.Exit(2)
	}
	base := strings.TrimRight(*server, "/")

	tr := &http.Transport{}
	if *insecure {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	hc := &http.Client{Timeout: 15 * time.Second, Transport: tr}

	// 1) login + session request
	login := postJSON(hc, base+"/api/auth/login",
		map[string]string{"name": *user, "password": *pass}, "")
	bearer := login["token"].(string)
	sess := postJSON(hc, base+"/api/session/request",
		map[string]any{"host_device_id": *hostDev}, bearer)
	sessionToken := sess["token"].(string)
	sessionID := int64(sess["session_id"].(float64))
	hostCandidates, _ := json.Marshal(sess["candidates"])
	fmt.Printf("session %d ok; host candidates: %s\n", sessionID, hostCandidates)

	// 2) same-socket STUN self-check
	u := wsURL(base)
	stun := net.JoinHostPort(hostOf(u), "4120")
	conn, public, err := stunSelfCheck(stun)
	if err != nil {
		log.Fatalf("stun self-check failed: %v", err)
	}
	defer conn.Close()
	fmt.Printf("punch socket: local=%s public=%s\n", conn.LocalAddr(), public)

	// 3) client ws + candidates
	wsTarget := fmt.Sprintf("%s/api/client-ws?session=%s", u, sessionToken)
	wsConn, _, err := (&websocket.Dialer{
		HandshakeTimeout: 10 * time.Second,
		TLSClientConfig:  tr.TLSClientConfig,
	}).Dial(wsTarget, nil)
	if err != nil {
		log.Fatalf("client-ws: %v", err)
	}
	defer wsConn.Close()

	err = wsConn.WriteJSON(map[string]any{
		"type":       "punch",
		"action":     "candidates",
		"candidates": []map[string]any{{"kind": "srflx", "addr": public}},
	})
	if err != nil {
		log.Fatalf("ws write: %v", err)
	}

	// relayed ack arrives first
	expect(wsConn, "punch_relayed", 10*time.Second)
	fmt.Println("candidates relayed to host; colliding...")

	// 4) collision from the same socket
	payload, _ := json.Marshal(map[string]any{"type": "POCA_PUNCH", "session_id": sessionID})
	var targets []*net.UDPAddr
	var raw []struct {
		Kind string `json:"kind"`
		Addr string `json:"addr"`
	}
	_ = json.Unmarshal(hostCandidates, &raw)
	for _, c := range raw {
		if c.Kind != "srflx" && c.Kind != "local" {
			continue
		}
		if r, err := net.ResolveUDPAddr("udp", c.Addr); err == nil {
			targets = append(targets, r)
		}
	}
	if len(targets) == 0 {
		// fall back to whatever the host advertised as plain addr/port pairs
		var raw2 []map[string]any
		_ = json.Unmarshal(hostCandidates, &raw2)
		for _, c := range raw2 {
			if a, ok := c["addr"].(string); ok {
				if p, ok2 := c["port"].(float64); ok2 {
					if r, err := net.ResolveUDPAddr("udp",
						net.JoinHostPort(a, fmt.Sprint(int(p)))); err == nil {
						targets = append(targets, r)
					}
				}
			}
		}
	}
	if len(targets) == 0 {
		log.Fatalf("no host punch targets in session response")
	}
	for _, t := range targets {
		fmt.Println("  target:", t)
	}

	start := time.Now()
	deadline := time.Now().Add(30 * time.Second)
	_ = conn.SetReadDeadline(deadline)
	go func() {
		for time.Now().Before(deadline) {
			for _, t := range targets {
				_, _ = conn.WriteToUDP(payload, t)
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()

	buf := make([]byte, 1500)
	var rtt float64
	var peer string
	ok := false
	for {
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			break
		}
		var probe map[string]any
		if json.Unmarshal(buf[:n], &probe) != nil {
			continue
		}
		if probe["type"] == "POCA_PUNCH_ACK" || probe["type"] == "POCA_PUNCH" {
			rtt = float64(time.Since(start).Microseconds()) / 1000.0
			peer = from.String()
			ok = true
			// reply with our own ack so the host registers the hole too
			ack, _ := json.Marshal(map[string]any{"type": "POCA_PUNCH_ACK", "session_id": sessionID})
			_, _ = conn.WriteToUDP(ack, from)
			break
		}
	}
	if ok {
		fmt.Printf("HOLE OPENED: peer=%s rtt=%.1fms (round trip incl. collision window)\n", peer, rtt)
	} else {
		fmt.Println("punch failed within window (hard NAT or firewall) — slice-2 will add TURN relay fallback")
	}

	// 5) report to server for audit
	_ = wsConn.WriteJSON(map[string]any{
		"type": "punch", "action": "result", "session_id": sessionID,
		"ok": ok, "rtt_ms": rtt, "peer": peer,
	})
	if !ok {
		os.Exit(1)
	}

	// 6) upgrade the hole into the KCP tunnel with local GameStream bridges
		// pick the target we actually collided with
	punchPeer, _ := net.ResolveUDPAddr("udp", peer)
	if punchPeer == nil && len(targets) > 0 {
		punchPeer = targets[0]
	}
	fmt.Println("tunnel: upgrading hole to KCP/smux …")
	if err := startTunnelClient(conn, punchPeer, sessionID); err != nil {
		fmt.Println("tunnel:", err)
		os.Exit(1)
	}
}

// ---------- tiny helpers ----------

func postJSON(hc *http.Client, url string, body any, bearer string) map[string]any {
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", url, strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := hc.Do(req)
	if err != nil {
		log.Fatalf("%s: %v", url, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 300 {
		log.Fatalf("%s -> HTTP %d: %s", url, resp.StatusCode, string(data))
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		log.Fatalf("%s: bad json: %v", url, err)
	}
	return out
}

func wsURL(base string) string {
	u := strings.Replace(base, "https://", "wss://", 1)
	u = strings.Replace(u, "http://", "ws://", 1)
	return strings.TrimRight(u, "/")
}

func hostOf(u string) string {
	s := strings.TrimPrefix(strings.TrimPrefix(u, "wss://"), "ws://")
	if i := strings.IndexByte(s, ':'); i > 0 {
		s = s[:i]
	}
	if i := strings.IndexByte(s, '/'); i > 0 {
		s = s[:i]
	}
	return s
}

func expect(conn *websocket.Conn, typ string, timeout time.Duration) {
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var env struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(data, &env) != nil {
			continue
		}
		if env.Type == typ {
			_ = conn.SetReadDeadline(time.Time{})
			return
		}
	}
}

// ---------- STUN (same socket as the punch) ----------

// listenPunch binds inside the fixed punch port range 41200-41250
// (opened once in server/host firewalls), falling back to ephemeral.
func listenPunch() (*net.UDPConn, error) {
	base, span := 41200, 51
	start := base + int(time.Now().UnixNano())%span
	for i := 0; i < span; i++ {
		port := base + (start+i-base)%span
		conn, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4zero, Port: port})
		if err == nil {
			return conn, nil
		}
	}
	return net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
}

func stunSelfCheck(stun string) (*net.UDPConn, string, error) {
	raddr, err := net.ResolveUDPAddr("udp", stun)
	if err != nil {
		return nil, "", err
	}
	conn, err := listenPunch()
	if err != nil {
		return nil, "", err
	}
	txn := make([]byte, 12)
	_, _ = rand.Read(txn)
	req := make([]byte, 20)
	binary.BigEndian.PutUint16(req[0:], 0x0001)
	binary.BigEndian.PutUint16(req[2:], 0)
	binary.BigEndian.PutUint32(req[4:], 0x2112A442)
	copy(req[8:], txn)

	for i := 0; i < 3; i++ {
		if _, err := conn.WriteToUDP(req, raddr); err != nil {
			continue
		}
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		buf := make([]byte, 1500)
		n, _, err := conn.ReadFromUDP(buf)
		if err != nil {
			continue
		}
		if n < 20 || binary.BigEndian.Uint16(buf[0:]) != 0x0101 {
			continue
		}
		off := 20
		for off+4 <= n {
			at := binary.BigEndian.Uint16(buf[off:])
			al := int(binary.BigEndian.Uint16(buf[off+2:]))
			if off+4+al > n {
				break
			}
			if at == 0x0020 && al >= 8 && buf[off+5] == 0x01 {
				xport := binary.BigEndian.Uint16(buf[off+6:]) ^ 0x2112
				xip := binary.BigEndian.Uint32(buf[off+8:]) ^ 0x2112A442
				ip := net.IPv4(byte(xip>>24), byte(xip>>16), byte(xip>>8), byte(xip))
				return conn, net.JoinHostPort(ip.String(), fmt.Sprint(xport)), nil
			}
			off += 4 + al + (al % 4)
		}
	}
	conn.Close()
	return nil, "", fmt.Errorf("no stun response from %s", stun)
}
