// tunnel.go: the host side of the KCP-over-hole tunnel.
//
// After a successful UDP collision the punch socket (same one used for
// the STUN self-check) becomes a KCP listener; each smux stream carries
// one TCP connection, its first frame naming the target GameStream port.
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

// chanToPort maps tunnel channel ids to the local GameStream ports.
var chanToPort = map[byte]uint16{
	0: 47989, // NVHTTP (http)
	1: 47984, // NVHTTP (https)
	2: 48010, // RTSP
}

// tunnelKey derives the symmetric key for a session's KCP channel from
// the session ticket.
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

// startTunnelServer upgrades the freshly opened hole into a KCP/smux
// tunnel host. Runs until the socket dies; safe to call once per punch.
func startTunnelServer(punchConn *net.UDPConn, sessionID int64) {
	block, err := kcp.NewAESBlockCrypt(tunnelKey(sessionID))
	if err != nil {
		log.Printf("[tunnel] crypt init: %v", err)
		return
	}
	lis, err := kcp.ServeConn(block, 10, 3, punchConn)
	if err != nil {
		log.Printf("[tunnel] serve: %v", err)
		return
	}
	log.Printf("[tunnel] session %d: KCP host up on the hole", sessionID)

	cfg := smux.DefaultConfig()
	cfg.KeepAliveDisabled = false

	for {
		sess, err := lis.AcceptKCP()
		if err != nil {
			log.Printf("[tunnel] accept ended: %v", err)
			return
		}
		sess.SetStreamMode(true)
		sess.SetACKNoDelay(false)
		go serveSmux(sess, sessionID)
	}
}

// serveSmux accepts smux streams; the first two bytes of each stream
// select the local GameStream port, then bytes flow both ways.
func serveSmux(sess *kcp.UDPSession, sessionID int64) {
	cfg := smux.DefaultConfig()
	muxSrv, err := smux.Server(sess, cfg)
	if err != nil {
		log.Printf("[tunnel] smux server: %v", err)
		return
	}
	defer muxSrv.Close()

	for {
		stream, err := muxSrv.AcceptStream()
		if err != nil {
			log.Printf("[tunnel] session %d stream accept ended: %v", sessionID, err)
			return
		}
		go relayStream(stream)
	}
}

// relayStream: first frame = 1-byte channel id, then bidirectional copy.
func relayStream(stream *smux.Stream) {
	defer stream.Close()

	var chanID [1]byte
	if _, err := io.ReadFull(stream, chanID[:]); err != nil {
		return
	}
	port, ok := chanToPort[chanID[0]]
	if !ok {
		log.Printf("[tunnel] unknown channel %d", chanID[0])
		return
	}

	local, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 3*time.Second)
	if err != nil {
		log.Printf("[tunnel] dial 127.0.0.1:%d: %v", port, err)
		return
	}
	defer local.Close()

	log.Printf("[tunnel] stream -> 127.0.0.1:%d", port)

	done := make(chan struct{}, 2)
	cp := func(dst io.WriteCloser, src io.Reader) {
		_, _ = io.Copy(dst, src)
		if c, ok := dst.(*net.TCPConn); ok {
			_ = c.CloseWrite()
		}
		done <- struct{}{}
	}
	go cp(local, stream)
	go cp(stream, local)

	<-done
	<-done
}

// unused placeholder to keep binary import layout stable on Windows
var _ = binary.BigEndian
