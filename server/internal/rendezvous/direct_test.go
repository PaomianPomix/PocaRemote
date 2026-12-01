package rendezvous

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"strconv"
	"testing"
	"time"

	"github.com/pocaremote/p2p/bridge"
	"github.com/pocaremote/p2p/wire"
)

// Real UDP rendezvous and mutually pinned QUIC, distinct loopback addresses for
// the client and a stand-in Sunshine. This is NOT a cellular NAT or decoder test.
func TestFiveDirectChannelsAndTeardown(t *testing.T) {
	t.Run("loopback", func(t *testing.T) { fiveChannels(t, nil, false) })
	t.Run("two_port_restricted_NATs", func(t *testing.T) { fiveChannels(t, &natModel{}, false) })
}
func TestRemappedHostFiveChannels(t *testing.T) {
	fiveChannels(t, &natModel{remap: [2]bool{false, true}, addrOnly: [2]bool{true, false}}, false)
}
func TestRemappedClientFiveChannels(t *testing.T) {
	fiveChannels(t, &natModel{remap: [2]bool{true, false}, addrOnly: [2]bool{false, true}}, false)
}

// Both ends behind destination-dependent mappings cannot be punched, but the
// broker relay must still carry all five channels.
func TestRelayFiveChannelsBothSymmetric(t *testing.T) {
	fiveChannels(t, &natModel{remap: [2]bool{true, true}, addrOnly: [2]bool{true, true}}, true)
}

func fiveChannels(t *testing.T, nat *natModel, relay bool) {
	broker, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer broker.Close()
	client, host, e := wire.Pair(broker.Port())
	if e != nil {
		t.Fatal(e)
	}
	const sid = 8
	expiry := time.Now().Add(15 * time.Second)
	if relay {
		if !broker.EnableRelay() {
			t.Fatal("enable relay")
		}
		client.Relay, host.Relay = true, true
	}
	broker.Add(sid, client, host, expiry)
	var lab *labInternet
	if nat != nil {
		lab = testInternet(t, broker, *nat)
		client.Port = lab.port(0)
		host.Port = lab.port(1)
	}
	hostIP, appIP := net.IPv4(127, 0, 0, 1), net.IPv4(127, 77, 0, 2)
	base := 22000 + int(time.Now().UnixNano()%12000)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	for _, off := range []int{-5, 21} {
		l, e := net.ListenTCP("tcp4", &net.TCPAddr{IP: hostIP, Port: base + off})
		if e != nil {
			t.Fatal(e)
		}
		defer l.Close()
		go func() {
			for {
				c, e := l.AcceptTCP()
				if e != nil {
					return
				}
				go func() { defer c.Close(); v, _ := io.ReadAll(c); c.Write(append([]byte{byte(off)}, v...)) }()
			}
		}()
	}
	for _, off := range []int{9, 10, 11} {
		s, e := net.ListenUDP("udp4", &net.UDPAddr{IP: hostIP, Port: base + off})
		if e != nil {
			t.Fatal(e)
		}
		defer s.Close()
		go func() {
			b := make([]byte, 8192)
			for {
				n, a, e := s.ReadFromUDP(b)
				if e != nil {
					return
				}
				s.WriteToUDP(append([]byte{byte(off)}, b[:n]...), a)
			}
		}()
	}
	hostReady, appReady := make(chan struct{}), make(chan struct{})
	hd, cd := make(chan error, 1), make(chan error, 1)
	hostCheck, clientCheck := make(chan string, 1), make(chan string, 1)
	cfg := bridge.Config{OnPeerVerified: func(check string) { hostCheck <- check }, SID: sid, Role: wire.Host, Grant: host, ServiceHost: "127.0.0.1", BasePort: base, Expires: expiry}
	go func(c bridge.Config) { hd <- bridge.Run(ctx, c, hostIP, func() { close(hostReady) }) }(cfg)
	cfg.OnPeerVerified = func(check string) { clientCheck <- check }
	cfg.Role = wire.Client
	cfg.Grant = client
	go func() { cd <- bridge.Run(ctx, cfg, appIP, func() { close(appReady) }) }()
	for _, ready := range []chan struct{}{hostReady, appReady} {
		select {
		case <-ready:
		case e := <-hd:
			t.Fatalf("host quit: %v", e)
		case e := <-cd:
			t.Fatalf("client quit: %v", e)
		case <-time.After(8 * time.Second):
			t.Fatal("route timeout")
		}
	}
	hCheck, cCheck := <-hostCheck, <-clientCheck
	if relay {
		if hCheck != "relay" || cCheck != "relay" {
			t.Fatal("relay path not reported", hCheck, cCheck)
		}
	} else if nat != nil && ((nat.remap[1] && cCheck != "verified-new-port") || (nat.remap[0] && hCheck != "verified-new-port")) {
		t.Fatal("changed port was not positively verified", hCheck, cCheck)
	}
	// Closing the matchmaker must not interrupt any established data channel. A
	// relayed path intentionally depends on the broker, so it stays up.
	if !relay {
		broker.Close()
	}
	for _, off := range []int{-5, 21} {
		c, e := net.DialTimeout("tcp4", net.JoinHostPort(appIP.String(), strconv.Itoa(base+off)), time.Second)
		if e != nil {
			t.Fatal(e)
		}
		c.SetDeadline(time.Now().Add(2 * time.Second))
		c.Write([]byte("request"))
		c.(*net.TCPConn).CloseWrite()
		reply, e := io.ReadAll(c)
		c.Close()
		if e != nil || !bytes.Equal(reply, append([]byte{byte(off)}, "request"...)) {
			t.Fatal("TCP half-close or routing", off, e)
		}
	}
	for _, off := range []int{9, 10, 11} {
		c, e := net.DialUDP("udp4", nil, &net.UDPAddr{IP: appIP, Port: base + off})
		if e != nil {
			t.Fatal(e)
		}
		for _, size := range []int{16, 1024, 1400, 3300} {
			msg := make([]byte, size)
			rand.Read(msg)
			c.SetDeadline(time.Now().Add(2 * time.Second))
			c.Write(msg)
			buf := make([]byte, 4096)
			n, e := c.Read(buf)
			if e != nil || !bytes.Equal(buf[:n], append([]byte{byte(off)}, msg...)) {
				c.Close()
				t.Fatalf("UDP offset %d size %d (%v)", off, size, e)
			}
		}
		c.Close()
	}
	if nat != nil && !relay && !lab.bothForwarded() {
		t.Fatal("bridge bypassed NAT model")
	}
	cancel()
	for _, done := range []chan error{hd, cd} {
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("route teardown hung")
		}
	}
	if c, e := net.DialTimeout("tcp4", net.JoinHostPort(appIP.String(), strconv.Itoa(base-5)), 300*time.Millisecond); e == nil {
		c.Close()
		t.Fatal("expired local listener")
	}
}

func TestClientCannotActivatePortsWithForeignPin(t *testing.T) {
	b, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	c, h, _ := wire.Pair(b.Port())
	foreign, _, _ := wire.Pair(b.Port())
	h.Peer = foreign.Peer // host expects a different TLS client; broker credentials are still correct.
	expiry := time.Now().Add(4 * time.Second)
	b.Add(17, c, h, expiry)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	done := make(chan error, 2)
	ready := make(chan struct{}, 2)
	cfg := bridge.Config{SID: 17, Role: wire.Host, Grant: h, ServiceHost: "127.0.0.1", BasePort: 29900, Expires: expiry}
	go func(c bridge.Config) {
		done <- bridge.Run(ctx, c, net.IPv4(127, 1, 2, 3), func() { ready <- struct{}{} })
	}(cfg)
	cfg.Role = wire.Client
	cfg.Grant = c
	go func() { done <- bridge.Run(ctx, cfg, net.IPv4(127, 1, 3, 4), func() { ready <- struct{}{} }) }()
	for i := 0; i < 2; i++ {
		select {
		case <-ready:
			t.Fatal("wrong pin activated bridge")
		case err := <-done:
			if err == nil {
				t.Fatal("wrong pin accepted")
			}
		case <-time.After(5 * time.Second):
			t.Fatal("unbounded failed handshake")
		}
	}
}

func TestGrantExpiryClosesAnEstablishedPath(t *testing.T) {
	b, e := Listen("127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer b.Close()
	c, h, _ := wire.Pair(b.Port())
	exp := time.Now().Add(2 * time.Second)
	b.Add(102, c, h, exp)
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	ready := make(chan struct{}, 2)
	done := make(chan error, 2)
	for _, v := range []struct {
		r  byte
		g  wire.Grant
		ip net.IP
	}{{wire.Host, h, net.IPv4(127, 20, 77, 1)}, {wire.Client, c, net.IPv4(127, 20, 77, 2)}} {
		go func() {
			done <- bridge.Run(ctx, bridge.Config{SID: 102, Role: v.r, Grant: v.g, ServiceHost: "127.0.0.1", BasePort: 33920, Expires: exp}, v.ip, func() { ready <- struct{}{} })
		}()
	}
	for i := 0; i < 2; i++ {
		select {
		case <-ready:
		case e := <-done:
			t.Fatalf("did not connect: %v", e)
		case <-time.After(3 * time.Second):
			t.Fatal("not ready")
		}
	}
	for i := 0; i < 2; i++ {
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("did not expire")
		}
	}
	if c, e := net.DialTimeout("tcp4", "127.20.77.2:33915", time.Second); e == nil {
		c.Close()
		t.Fatal("expired bridge still listening")
	}
}

// Both advertised ports can be unusable; strict filtering can also prevent the
// first signed probe. No other destination/relay and no exposed loopback ports.
func TestInaccessibleNATsDoNotDeclareDirect(t *testing.T) {
	for _, example := range []struct {
		name string
		m    natModel
	}{{"both_remap", natModel{remap: [2]bool{true, true}, addrOnly: [2]bool{true, true}}}, {"strict_filter_on_stable_peer", natModel{remap: [2]bool{false, true}}}} {
		t.Run(example.name, func(t *testing.T) {
			b, err := Listen("127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer b.Close()
			lab := testInternet(t, b, example.m)
			c, h, err := wire.Pair(b.Port())
			if err != nil {
				t.Fatal(err)
			}
			exp := time.Now().Add(10 * time.Second)
			if !b.Add(99, c, h, exp) {
				t.Fatal("no slot")
			}
			c.Port = lab.port(0)
			h.Port = lab.port(1)
			ctx, cancel := context.WithTimeout(context.Background(), 1600*time.Millisecond)
			defer cancel()
			ready := make(chan struct{}, 2)
			done := make(chan error, 2)
			for i, g := range []wire.Grant{c, h} {
				go func() {
					done <- bridge.Run(ctx, bridge.Config{Role: byte(i), SID: 99, Grant: g, ServiceHost: "127.0.0.1", BasePort: 28530, Expires: exp}, net.IPv4(127, 33, 0, byte(i+1)), func() { ready <- struct{}{} })
				}()
			}
			for i := 0; i < 2; i++ {
				select {
				case <-ready:
					t.Fatal("unexpected direct path")
				case e := <-done:
					var hs *bridge.HandshakeError
					if !errors.As(e, &hs) || hs.Check != "unseen" {
						t.Fatalf("unexpected error %v", e)
					}
				case <-time.After(3 * time.Second):
					t.Fatal("teardown hung")
				}
			}
			if lab.bothForwarded() {
				t.Fatal("model unexpectedly admitted both directions")
			}
		})
	}
}
