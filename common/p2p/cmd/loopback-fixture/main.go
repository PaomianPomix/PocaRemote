// Command loopback-fixture is only a local integration-test client. No external
// rendezvous addresses, target ports from the peer, disk state or bearer tokens.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"time"

	"github.com/pocaremote/p2p/bridge"
	"github.com/pocaremote/p2p/wire"
)

func run() int {
	var g struct {
		SID   int64      `json:"session_id"`
		Exp   int64      `json:"expires_at"`
		HTTPS int        `json:"https_port"`
		P2P   wire.Grant `json:"p2p"`
	}
	if json.NewDecoder(io.LimitReader(os.Stdin, 4096)).Decode(&g) != nil {
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	err := bridge.Run(ctx, bridge.Config{Role: wire.Client, SID: g.SID, Grant: g.P2P, Expires: time.Unix(g.Exp, 0), BasePort: g.HTTPS + 5, ServiceHost: "127.0.0.1"}, net.IPv4(127, 77, 0, 2), func() { fmt.Println("ready") })
	if err != nil {
		return 1
	}
	return 0
}
func main() { os.Exit(run()) }
