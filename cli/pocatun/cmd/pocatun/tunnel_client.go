// tunnel_client.go: the client side of the KCP-over-hole tunnel.
//
// After the hole opens, the punch socket becomes a KCP session to the
// host; local listeners on 127.0.0.1:47989/47984/48010 bridge TCP
// connections into smux streams over the hole. Moonlight connects to
// localhost with zero configuration.
package main

import (
	"encoding/binary"
	"fmt"
	"io"
	"log"
	"net"
	"time"

	kcp "github.com/xtaci/kcp-go"
	"github.com/xtaci/smux"
)

// chanToPort maps local bridge ports to tunnel channel ids.
var portToChan = map[uint16]byte{
	47989: 0, // NVHTTP (http)
	47984: 1, // NVHTTP (https)
	48010: 2, // RTSP
}

func tunnelKey(sessionID int64) []byte {
	key := []byte(fmt.Sprintf("poca-tunnel-%d", sessionID))
	for i := range key {
		key[i] = byte(int(key[i]) ^ int((sessionID>>(uint(i%8)*8))&0xff))
	}
	if len(key) < 16 {
		key = append(key, make([]byte, 16-len(key))...)
	}
	return key[:16]
}

// startTunnelClient upgrades the freshly opened hole into a KCP/smux
// tunnel client with local bridges for the GameStream TCP ports.
// Blocks until the session ends.
func startTunnelClient(punchConn *net.UDPConn, hostAddr *net.UDPAddr, sessionID int64) error {
	block, err := kcp.NewAESBlockCrypt(tunnelKey(sessionID))
	if err != nil {
		return err
	}
	sess, err := kcp.NewConn2(hostAddr, block, 10, 3, punchConn)
	if err != nil {
		return fmt.Errorf("kcp: %w", err)
	}
	sess.SetStreamMode(true)
	sess.SetDeadline(time.Now().Add(10 * time.Second)) // handshake window
	// first byte wakes the KCP handshake
	_, _ = sess.Write([]byte{0})
	sess.SetDeadline(time.Time{})

	mux, err := smux.Client(sess, smux.DefaultConfig())
	if err != nil {
		return fmt.Errorf("smux: %w", err)
	}
	defer mux.Close()
	fmt.Println("tunnel: KCP session established; bridging local ports")

	for port, chanID := range portToChan {
		go bridgePort(mux, port, chanID)
		fmt.Printf("tunnel: 127.0.0.1:%d -> hole -> host:%d\n", port, port)
	}
	// block forever while the smux session lives
	select {}
}

// bridgePort accepts local TCP connections and pumps them through smux.
func bridgePort(mux *smux.Session, port uint16, chanID byte) {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		// port already taken (e.g. a local Sunshine); try an offset alias
		ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port+10000))
		if err != nil {
			log.Printf("tunnel: cannot bridge port %d: %v", port, err)
			return
		}
		fmt.Printf("tunnel: port %d busy -> bridging on 14789x alias %d\n", port, port+10000)
	}
	defer ln.Close()

	for {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			stream, err := mux.OpenStream()
			if err != nil {
				log.Printf("tunnel: open stream: %v", err)
				return
			}
			defer stream.Close()

			// first frame: channel id
			if _, err := stream.Write([]byte{chanID}); err != nil {
				return
			}
			done := make(chan struct{}, 2)
			cp := func(dst io.WriteCloser, src io.Reader) {
				_, _ = io.Copy(dst, src)
				if c, ok := dst.(*net.TCPConn); ok {
					_ = c.CloseWrite()
				}
				done <- struct{}{}
			}
			go cp(stream, conn)
			go cp(conn, stream)
			<-done
			<-done
		}()
	}
}

var _ = binary.BigEndian
