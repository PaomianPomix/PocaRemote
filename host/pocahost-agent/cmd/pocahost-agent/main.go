// Command pocahost-agent is the device-side bridge between a controlled
// host and PocaServer: device WebSocket (register/heartbeat/session push),
// and the v1.5 punch plane (STUN self-check candidates + answering client
// hole-punch collisions).
package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pocaremote/p2p/wire"
)

var (
	launcherPID = flag.Int("launcher-pid", 0, "Windows account launcher PID; exit if that exact parent disappears")
	serverCA    = flag.String("server-ca", "", "additional trusted CA PEM for the signaling server")
	rootCAs     *x509.CertPool
	server      = flag.String("server", "", "PocaServer ws url, e.g. wss://poca.example.org/api/ws")
	streamCert  = flag.String("stream-cert", "", "Sunshine public PEM certificate; enables account-managed streaming")
	streamPort  = flag.Int("stream-port", 47989, "Sunshine base HTTP port (HTTPS = port - 5)")
	token       = flag.String("token", os.Getenv("POCA_DEVICE_TOKEN"), "device token issued by the admin panel")
	state       = flag.String("state", os.TempDir(), "directory to persist incoming sessions")
	caps        = flag.String("caps", `{"agent":"pocahost-agent","platform":"`+runtimeOS()+`"}`,
		"capabilities json reported on register")
	agents   = flag.String("agent-version", "pocahost-agent/0.2.3-p2p2", "agent version string")
	insecure = flag.Bool("insecure-tls", false, "skip TLS verification (self-signed server certs)")
	stunAddr = flag.String("stun", "", "STUN server host:port (default: derived from --server, port 4120)")
)

func runtimeOS() string {
	if os.PathSeparator == '\\' {
		return "windows"
	}
	return "linux"
}

type envelope struct {
	Type string `json:"type"`
}

func main() {
	flag.Parse()
	if *serverCA != "" {
		b, err := os.ReadFile(*serverCA)
		if err != nil {
			log.Fatal(err)
		}
		rootCAs, err = x509.SystemCertPool()
		if err != nil || rootCAs == nil {
			rootCAs = x509.NewCertPool()
		}
		if !rootCAs.AppendCertsFromPEM(b) {
			log.Fatal("invalid server CA")
		}
	}
	if *server == "" || *token == "" {
		log.Fatal("usage: pocahost-agent --server wss://HOST:PORT/api/ws --token <device_token>")
	}
	if *streamCert != "" {
		u, err := url.Parse(*server)
		if err != nil || u.Scheme != "wss" || u.Host == "" || u.RawQuery != "" || u.User != nil || *insecure {
			log.Fatal("account hosts require verified WSS")
		}
		if *streamPort <= 5 || *streamPort > 65535 {
			log.Fatal("invalid stream port")
		}
		if *state == os.TempDir() {
			log.Fatal("account hosts require a private --state directory")
		}
	}
	if err := os.MkdirAll(*state, 0o700); err != nil {
		log.Fatalf("state dir: %v", err)
	}

	os.Exit(serveAgent())
}

// Own the state directory before any account grant removal, install or WSS dial.
// Defers run before main returns an exit code; shutdown joins the single grant writer.
func serveAgent() int {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if *launcherPID != 0 {
		if err := watchLauncher(ctx, stop, *launcherPID); err != nil {
			log.Printf("[launcher] %v", err)
			return 1
		}
	}
	if *streamCert != "" {
		owner, err := lockAccountState(*state)
		if err != nil {
			if errors.Is(err, errAgentBusy) {
				log.Print("[state] an agent already owns this account directory; no ticket was changed")
				return 24
			}
			log.Printf("[state] cannot lock account directory: %v", err)
			return 1
		}
		defer owner.Close()
		if err := clearGrant("agent_start"); err != nil {
			return 1
		}
		defer clearGrant("agent_stop")
	}
	if err := connectLoop(ctx); err != nil {
		log.Print(err)
		if errors.Is(err, errDeviceRejected) {
			return 23
		}
		return 1
	}
	return 0
}

func tlsConfig() *tls.Config {
	return &tls.Config{RootCAs: rootCAs, MinVersion: tls.VersionTLS12, InsecureSkipVerify: *insecure}
}

var errDeviceRejected = errors.New("device credential revoked or no longer valid")

const accountOwnerFile = "signal-owner.lock" // also used by the Windows launcher around grant cleanup
var errAgentBusy = errors.New("account signaling agent already running")

func connectLoop(ctx context.Context) error {
	backoff := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := runConn(ctx)
		if ctx.Err() != nil {
			break
		}
		if errors.Is(err, errDeviceRejected) {
			return err
		}
		if err != nil {
			log.Printf("[conn] %v", err)
		}
		if time.Since(started) >= 2*time.Minute {
			backoff = time.Second
		}
		log.Printf("[conn] reconnecting in %s", backoff)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(backoff):
		}
		backoff *= 2
		if backoff > 30*time.Second {
			backoff = 30 * time.Second
		}
	}
	return nil
}

func stunTarget() string {
	if *stunAddr != "" {
		return *stunAddr
	}
	u, err := url.Parse(*server)
	if err != nil {
		return ""
	}
	return net.JoinHostPort(u.Hostname(), "4120")
}

// punchPortBase defines the fixed punch port range (UDP 41200-41250).
// Server operators open this range in the firewall once, letting random
// collision sockets receive inbound packets.
const (
	punchPortBase = 41200
	punchPortSpan = 51
)

// listenPunch binds a socket inside the fixed punch port range, falling
// back to an ephemeral port when the range is occupied.
func listenPunch() (*net.UDPConn, error) {
	start := punchPortBase + int(time.Now().UnixNano()%punchPortSpan)
	for i := 0; i < punchPortSpan; i++ {
		port := punchPortBase + (start+i-punchPortBase)%punchPortSpan
		conn, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4zero, Port: port})
		if err == nil {
			return conn, nil
		}
	}
	return net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
}

// selfCheck performs a STUN binding from a dedicated punch socket and
// returns the socket plus its observed public mapping. The SAME socket
// must be used for answering punches to keep the NAT mapping stable.
func selfCheck() (*net.UDPConn, string, error) {
	target := stunTarget()
	if target == "" {
		return nil, "", fmt.Errorf("no stun target")
	}
	raddr, err := net.ResolveUDPAddr("udp", target)
	if err != nil {
		return nil, "", err
	}
	conn, err := listenPunch()
	if err != nil {
		return nil, "", err
	}
	local := conn.LocalAddr().(*net.UDPAddr)

	mapped, err := stunQuery(conn, raddr, 3)
	if err != nil {
		conn.Close()
		return nil, "", err
	}
	log.Printf("[stun] local %s -> public %s (via %s)", local, mapped, target)
	return conn, mapped, nil
}

// stunQuery writes a binding request and decodes XOR-MAPPED-ADDRESS.
func stunQuery(conn *net.UDPConn, raddr *net.UDPAddr, tries int) (string, error) {
	txn := make([]byte, 12)
	if _, err := rand.Read(txn); err != nil {
		return "", err
	}
	req := make([]byte, 20)
	binary.BigEndian.PutUint16(req[0:], 0x0001) // binding request
	binary.BigEndian.PutUint16(req[2:], 0)      // length
	binary.BigEndian.PutUint32(req[4:], 0x2112A442)
	copy(req[8:], txn)

	var last error
	for i := 0; i < tries; i++ {
		if _, err := conn.WriteToUDP(req, raddr); err != nil {
			last = err
			continue
		}
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		buf := make([]byte, 1500)
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			last = err
			continue
		}
		_ = from
		if n < 20 || binary.BigEndian.Uint16(buf[0:]) != 0x0101 {
			last = fmt.Errorf("bad stun response")
			continue
		}
		// parse attributes
		off := 20
		for off+4 <= n {
			at := binary.BigEndian.Uint16(buf[off:])
			al := int(binary.BigEndian.Uint16(buf[off+2:]))
			if off+4+al > n {
				break
			}
			if at == 0x0020 && al >= 8 { // XOR-MAPPED-ADDRESS
				fam := buf[off+5]
				xport := binary.BigEndian.Uint16(buf[off+6:]) ^ 0x2112
				var ip net.IP
				if fam == 0x01 {
					xip := binary.BigEndian.Uint32(buf[off+8:]) ^ 0x2112A442
					ip = net.IPv4(byte(xip>>24), byte(xip>>16), byte(xip>>8), byte(xip))
				}
				if ip != nil {
					return net.JoinHostPort(ip.String(), fmt.Sprint(xport)), nil
				}
			}
			off += 4 + al + (al % 4) // attributes padded to 4 bytes
		}
		last = fmt.Errorf("no xor-mapped-address in response")
	}
	return "", last
}

func runConn(ctx context.Context) error {
	d := &websocket.Dialer{
		HandshakeTimeout: 10 * time.Second,
		TLSClientConfig:  tlsConfig(),
	}
	conn, resp, err := d.DialContext(ctx, *server, http.Header{"Authorization": {"Bearer " + *token}})
	if err != nil {
		if resp != nil {
			resp.Body.Close()
			if *streamCert != "" && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden) {
				return errDeviceRejected
			}
		}
		return err
	}
	defer conn.Close()
	unwatch := context.AfterFunc(ctx, func() { conn.Close() }) // unblock the reader before final grant cleanup
	defer unwatch()
	log.Printf("[conn] connected to %s", *server)
	if *streamCert != "" {
		// A half-open control socket must not leave a WAN media grant running
		// without its revocation channel. Existing servers pong every account ping.
		renew := func(string) error { return conn.SetReadDeadline(time.Now().Add(90 * time.Second)) }
		if err := renew(""); err != nil {
			return err
		}
		conn.SetPongHandler(renew)
	}

	var punchConn *net.UDPConn
	var candidates []map[string]any
	var features map[string]any
	if err := json.Unmarshal([]byte(*caps), &features); err != nil || features == nil {
		return fmt.Errorf("invalid capabilities JSON")
	}
	if *streamCert != "" {
		defer func() {
			if ctx.Err() != nil {
				clearGrant("agent_stop")
			} else {
				clearGrant("signal_closed")
			}
		}()
		// Publish only the public certificate over verified signaling. Never
		// inspect, send or copy Sunshine's private key.
		blob, err := os.ReadFile(*streamCert)
		if err != nil {
			return fmt.Errorf("read stream public certificate: %w", err)
		}
		block, _ := pem.Decode(blob)
		if block == nil || block.Type != "CERTIFICATE" {
			return fmt.Errorf("expected public CERTIFICATE PEM")
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			return err
		}
		features["server_cert_der"] = base64.StdEncoding.EncodeToString(cert.Raw)
		features["https_port"] = *streamPort - 5
		if *streamPort >= 1030 && *streamPort <= 65514 {
			features["account_p2p"] = wire.Protocol
		}
		candidates = lanCandidates(*streamPort)
	} else {
		var public string
		var err error
		punchConn, public, err = selfCheck()
		if err != nil {
			log.Printf("[stun] self-check failed: %v", err)
		}
		if punchConn != nil {
			defer punchConn.Close()
			candidates = append(candidates, map[string]any{"kind": "srflx", "addr": public})
		}
		candidates = append(candidates, lanCandidates(*streamPort)...)
	}
	if err := conn.WriteJSON(map[string]any{"type": "register", "agent_version": *agents, "capabilities": features, "candidates": candidates}); err != nil {
		return err
	}

	var writeMu sync.Mutex
	send := func(v any) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return conn.WriteJSON(v)
	}
	var route accountRoute
	defer route.stop()
	done := make(chan struct{})
	defer close(done)
	go func() {
		t := time.NewTicker(25 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if err := sendHeartbeat(conn, *streamCert != "", send); err != nil {
					conn.Close()
					return
				}
			}
		}
	}()
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		var env envelope
		if json.Unmarshal(data, &env) != nil {
			continue
		}
		switch env.Type {
		case "session":
			var sid int64
			var err error
			if *streamCert != "" {
				sid, err = route.install(ctx, data)
			} else {
				sid, err = persistGrant(*state, data, false)
			}
			if err != nil {
				log.Printf("[session] could not install grant: %v", err)
			}
			if *streamCert != "" {
				if err := send(map[string]any{"type": "session_ready", "session_id": sid, "ok": err == nil}); err != nil {
					return err
				}
			}
		case "client_candidates":
			if punchConn != nil {
				go answerPunch(punchConn, data, func(v map[string]any) { _ = send(v) })
			}
		}
	}
}

// Application hb refreshes device.lastSeen, but by itself sends no bytes back
// through an idle reverse proxy. The existing server answers a WS control ping
// with a pong; neither operation issues or extends a grant.
func sendHeartbeat(conn *websocket.Conn, account bool, send func(any) error) error {
	if err := send(map[string]string{"type": "hb"}); err != nil {
		return err
	}
	if account {
		return conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second))
	}
	return nil
}

// answerPunch collides with the client's candidates until a packet is
// received, then reports the outcome back over the device WS.
func answerPunch(conn *net.UDPConn, data []byte, report func(map[string]any)) {
	var msg struct {
		SessionID  int64 `json:"session_id"`
		Candidates []struct {
			Kind string `json:"kind"`
			Addr string `json:"addr"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}

	var targets []*net.UDPAddr
	for _, c := range msg.Candidates {
		if c.Kind != "srflx" && c.Kind != "local" {
			continue
		}
		raddr, err := net.ResolveUDPAddr("udp", c.Addr)
		if err != nil {
			continue
		}
		targets = append(targets, raddr)
	}
	if len(targets) == 0 {
		report(punchResult(msg.SessionID, false, 0, "no targets"))
		return
	}

	payload, _ := json.Marshal(map[string]any{"type": "POCA_PUNCH", "session_id": msg.SessionID})
	start := time.Now()
	deadline := time.Now().Add(30 * time.Second)

	_ = conn.SetReadDeadline(deadline)
	go func() { // collision sender
		for time.Now().Before(deadline) {
			for _, t := range targets {
				_, _ = conn.WriteToUDP(payload, t)
			}
			time.Sleep(500 * time.Millisecond)
		}
	}()

	buf := make([]byte, 1500)
	for {
		n, from, err := conn.ReadFromUDP(buf)
		if err != nil {
			log.Printf("[punch] session %d: read window ended: %v", msg.SessionID, err)
			report(punchResult(msg.SessionID, false, 0, "timeout"))
			return
		}
		head := ""
		if n > 16 {
			head = string(buf[:16])
		} else {
			head = string(buf[:n])
		}
		log.Printf("[punch-rx] %d bytes from %s head=%q", n, from, head)
		var probe map[string]any
		if json.Unmarshal(buf[:n], &probe) != nil {
			continue
		}
		// Any POCA packet proves the hole: POCA_PUNCH from the client's
		// collision sender, or POCA_PUNCH_ACK once the client has learned
		// our true source mapping (endpoint-dependent NATs change ports
		// per destination, so the pre-advertised mapping may not match).
		if probe["type"] != "POCA_PUNCH" && probe["type"] != "POCA_PUNCH_ACK" {
			continue
		}
		// echo an ack so the client sees the hole too
		ack, _ := json.Marshal(map[string]any{"type": "POCA_PUNCH_ACK", "session_id": msg.SessionID})
		_, _ = conn.WriteToUDP(ack, from)
		rtt := float64(time.Since(start).Microseconds()) / 1000.0
		report(punchResult(msg.SessionID, true, rtt, from.String()))
		// hand the socket to the KCP tunnel with a clean deadline state
		_ = conn.SetReadDeadline(time.Time{})
		log.Printf("[punch] session %d: hole opened from %s — starting KCP tunnel host", msg.SessionID, from)
		startTunnelServer(conn, msg.SessionID)
		return
	}
}

// unused helper kept for binary compatibility of the result map
var _ = binary.BigEndian.Uint16

func punchResult(sessionID int64, ok bool, rtt float64, peer string) map[string]any {
	return map[string]any{
		"type":       "punch",
		"action":     "result",
		"session_id": sessionID,
		"ok":         ok,
		"rtt_ms":     rtt,
		"peer":       peer,
	}
}

func lanCandidates(port int) []map[string]any {
	result := []map[string]any{}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			ipnet, ok := addr.(*net.IPNet)
			if ok && ipnet.IP.To4() != nil && ipnet.IP.IsGlobalUnicast() {
				result = append(result, map[string]any{"kind": "local", "addr": net.JoinHostPort(ipnet.IP.String(), fmt.Sprint(port))})
			}
		}
	}
	return result
}

func clearGrant(reason string) error {
	err := os.Remove(filepath.Join(*state, "poca-session.json"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		log.Printf("[session] could not clear grant: %v", err)
		return err
	}
	log.Printf("[session] cleared reason=%s", reason) // never log grant contents
	return nil
}

func persistGrant(dir string, data []byte, account bool) (int64, error) {
	var s struct {
		ID          int64           `json:"session_id"`
		Token       string          `json:"token"`
		Expires     int64           `json:"expires_at"`
		Fingerprint string          `json:"client_cert_sha256"`
		Scope       map[string]bool `json:"scope"`
	}
	if err := json.Unmarshal(data, &s); err != nil {
		return 0, err
	}
	if s.ID <= 0 || s.Token == "" || s.Expires <= time.Now().Unix() || s.Scope == nil {
		return s.ID, fmt.Errorf("incomplete or expired grant")
	}
	if account {
		b, err := hex.DecodeString(s.Fingerprint)
		if err != nil || len(b) != 32 {
			return s.ID, fmt.Errorf("missing client identity")
		}
	}
	// Atomic replacement: Sunshine must never see a partial grant. The launcher
	// restricts the state directory ACL on Windows (Unix CreateTemp mode: 0600).
	f, err := os.CreateTemp(dir, ".grant-*")
	if err != nil {
		return s.ID, err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err != nil {
		f.Close()
		return s.ID, err
	}
	if err = f.Close(); err != nil {
		return s.ID, err
	}
	if err = os.Rename(f.Name(), filepath.Join(dir, "poca-session.json")); err != nil {
		return s.ID, err
	}
	log.Printf("[session] installed id=%d", s.ID)
	return s.ID, nil
}
