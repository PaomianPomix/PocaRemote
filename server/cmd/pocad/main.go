// Command pocad is the PocaServer daemon: self-hosted account/signaling/TURN
// server for the PocaRemote streaming stack (see docs/architecture.md).
package main

import (
	"crypto/rand"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/pocaremote/server/internal/api"
	"github.com/pocaremote/server/internal/rendezvous"
	"github.com/pocaremote/server/internal/store"
	"github.com/pocaremote/server/internal/turn"
	"github.com/pocaremote/server/internal/ws"
)

func main() {
	var (
		addr      = flag.String("addr", "127.0.0.1:8080", "HTTP listen address (API + WS)")
		dataDir   = flag.String("data", "data", "data directory (sqlite db + secret)")
		p2pAddr   = flag.String("p2p-udp", "", "optional IPv4 UDP rendezvous listen address, e.g. :4120 (no media unless --p2p-relay)")
		p2pRelay  = flag.Bool("p2p-relay", false, "relay session datagrams through the rendezvous broker when direct punch fails (bandwidth cost)")
		p2pProbes = flag.String("p2p-probe-udp", "", "optional comma list of extra UDP listen addresses for NAT mapping probes, e.g. :41201,:41202")
		turnPort  = flag.Int("turn-port", 0, "embedded TURN UDP port; 0 disables TURN")
		turnIP    = flag.String("turn-public-ip", "", "advertised relay IP (auto-detected when empty)")
		turnRealm = flag.String("turn-realm", "pocaremote", "TURN realm")
		relayMin  = flag.Int("relay-min", 49160, "TURN relay port range min")
		relayMax  = flag.Int("relay-max", 49220, "TURN relay port range max")
		bootstrap = flag.String("bootstrap-admin", os.Getenv("POCA_BOOTSTRAP_ADMIN"), "create initial admin as name:password (only when no admin exists)")
		tlsCert   = flag.String("tls-cert", "", "optional TLS cert path")
		tlsKey    = flag.String("tls-key", "", "optional TLS key path")
		showVer   = flag.Bool("version", false, "print version and exit")
	)
	flag.Parse()

	if *showVer {
		fmt.Println("pocad", api.Version)
		return
	}

	if (*tlsCert == "") != (*tlsKey == "") {
		log.Fatal("--tls-cert and --tls-key must be supplied together")
	}

	if err := os.MkdirAll(*dataDir, 0o755); err != nil {
		log.Fatalf("data dir: %v", err)
	}
	secret, err := loadOrCreateSecret(filepath.Join(*dataDir, "secret.key"))
	if err != nil {
		log.Fatalf("secret: %v", err)
	}

	db, err := store.Open(filepath.Join(*dataDir, "poca.db"))
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	defer db.Close()

	if *bootstrap != "" {
		name, pass, ok := strings.Cut(*bootstrap, ":")
		if !ok {
			log.Fatalf("--bootstrap-admin expects name:password")
		}
		if err := bootstrapAdmin(db, name, pass); err != nil {
			log.Printf("[bootstrap] %v", err)
		} else {
			log.Printf("[bootstrap] admin %q created — sign in using the client management panel", name)
		}
	}

	turnCfg := turn.Config{
		PublicIP: *turnIP, Port: *turnPort, Realm: *turnRealm,
		RelayMin: *relayMin, RelayMax: *relayMax, Secret: secret,
	}
	if turnCfg.Port != 0 && turnCfg.PublicIP == "" {
		// detect once so the API hands out a complete "ip:port" TURN server
		// address (turn.Start would otherwise only fix its internal copy).
		turnCfg.PublicIP = turn.DetectPublicIP()
		log.Printf("[turn] public ip auto-detected: %s", turnCfg.PublicIP)
	}
	if _, err := turn.Start(turnCfg); err != nil {
		log.Printf("[turn] disabled (start failed): %v", err)
	}

	var broker *rendezvous.Broker
	if *p2pAddr != "" {
		broker, err = rendezvous.Listen(*p2pAddr)
		if err != nil {
			log.Fatalf("p2p rendezvous: %v", err)
		}
		defer broker.Close()
		if *p2pRelay {
			if broker.EnableRelay() {
				log.Printf("[p2p] relay enabled: session datagrams may use the broker when direct punch fails")
			}
		}
		for _, addr := range strings.Split(*p2pProbes, ",") {
			addr = strings.TrimSpace(addr)
			if addr == "" {
				continue
			}
			port, err := broker.AddProbe(addr)
			if err != nil {
				log.Printf("[p2p] mapping probe %s disabled: %v", addr, err)
				continue
			}
			log.Printf("[p2p] mapping probe listening on udp %s (port %d)", addr, port)
		}
		log.Printf("[p2p] account rendezvous UDP port %d relay=%v probes=%v", broker.Port(), broker.RelayEnabled(), broker.ProbePorts())
	}
	reg := ws.NewWithBroker(db, broker)
	srv := api.New(db, reg, turnCfg)
	handler := srv.Routes()

	log.Printf("pocad %s listening on %s (API + signaling)", api.Version, *addr)
	if *tlsCert != "" && *tlsKey != "" {
		log.Fatal(http.ListenAndServeTLS(*addr, *tlsCert, *tlsKey, handler))
	} else {
		log.Printf("[warn] TLS not configured — put a reverse proxy in front for production")
		log.Fatal(http.ListenAndServe(*addr, handler))
	}
}

func bootstrapAdmin(db *store.DB, name, pass string) error {
	s := api.New(db, nil, turn.Config{})
	return s.BootstrapAdmin(name, pass)
}

// loadOrCreateSecret loads or creates the 32-byte server secret used for
// TURN credentials and future signing.
func loadOrCreateSecret(path string) ([]byte, error) {
	if b, err := os.ReadFile(path); err == nil && len(b) >= 32 {
		return b[:32], nil
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, b, 0o600); err != nil {
		return nil, err
	}
	return b, nil
}
