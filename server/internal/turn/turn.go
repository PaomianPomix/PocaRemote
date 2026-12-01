// Package turn embeds a pion/turn server with coturn-compatible
// REST-style time-limited credentials, so a single Go binary provides
// relay fallback on both Windows and Linux (ADR-004/005).
package turn

import (
	"fmt"
	"log"
	"net"
	"time"

	"github.com/pion/turn/v3"
	"github.com/pocaremote/server/internal/token"
)

// Config configures the embedded TURN server.
type Config struct {
	PublicIP  string // advertised relay address; auto-detected when empty
	Port      int    // listen port (default 3478)
	Realm     string
	RelayMin  int
	RelayMax  int
	Secret    []byte
}

// Start launches the TURN server on a goroutine. Returns nil server with
// nil error only when Port == 0 (disabled).
func Start(cfg Config) (*turn.Server, error) {
	if cfg.Port == 0 {
		return nil, nil
	}
	if cfg.Realm == "" {
		cfg.Realm = "pocaremote"
	}
	if cfg.RelayMin == 0 {
		cfg.RelayMin = 49160
		cfg.RelayMax = 49220
	}
	if cfg.PublicIP == "" {
		cfg.PublicIP = DetectPublicIP()
		log.Printf("[turn] public ip auto-detected: %s", cfg.PublicIP)
	}

	listenAddr := fmt.Sprintf(":%d", cfg.Port)
	conn, err := net.ListenPacket("udp", listenAddr)
	if err != nil {
		return nil, fmt.Errorf("turn listen %s: %w", listenAddr, err)
	}

	relayIP := net.ParseIP(cfg.PublicIP)
	if relayIP == nil {
		relayIP = net.IPv4zero
	}

	srv, err := turn.NewServer(turn.ServerConfig{
		Realm: cfg.Realm,
		AuthHandler: func(username, realm string, _ net.Addr) ([]byte, bool) {
			pw, ok := token.PasswordFor(cfg.Secret, username)
			if !ok {
				return nil, false
			}
			return turn.GenerateAuthKey(username, realm, pw), true
		},
		PacketConnConfigs: []turn.PacketConnConfig{
			{
				PacketConn: conn,
				RelayAddressGenerator: &turn.RelayAddressGeneratorPortRange{
					RelayAddress: relayIP,
					Address:      "0.0.0.0",
					MinPort:      uint16(cfg.RelayMin),
					MaxPort:      uint16(cfg.RelayMax),
				},
			},
		},
	})
	if err != nil {
		conn.Close()
		return nil, fmt.Errorf("turn server: %w", err)
	}
	log.Printf("[turn] listening udp %s, relay %s ports %d-%d (coturn-REST creds)",
		listenAddr, cfg.PublicIP, cfg.RelayMin, cfg.RelayMax)
	return srv, nil
}

// Issue mints credentials for a session.
func Issue(secret []byte, ttl time.Duration) token.TurnCredentials {
	return token.IssueTurn(secret, ttl)
}

// DetectPublicIP best-effort picks the local egress IPv4 by opening a UDP
// socket toward public resolvers (no packet actually required).
func DetectPublicIP() string {
	for _, target := range []string{"223.5.5.5:53", "119.29.29.29:53", "8.8.8.8:53"} {
		conn, err := net.DialTimeout("udp", target, 2*time.Second)
		if err != nil {
			continue
		}
		local := conn.LocalAddr().(*net.UDPAddr).IP.String()
		conn.Close()
		if local != "" && local != "0.0.0.0" {
			return local
		}
	}
	return "0.0.0.0"
}
