package bridge

import (
	"context"
	"io"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"time"

	"github.com/pocaremote/p2p/wire"
	"github.com/quic-go/quic-go"
)

// No plaintext HTTP, pairing UI, arbitrary port, address or LAN discovery proxy.
var tcpOffset = [...]int{-5, 21}    // pinned NVHTTPS and RTSP
var udpOffset = [...]int{9, 10, 11} // video, ENet control/input, audio

type udpLane struct {
	sock *net.UDPConn
	mu   sync.Mutex
	app  netip.AddrPort
}

func (l *udpLane) acceptApp(a netip.AddrPort) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.app.IsValid() {
		l.app = a
	}
	return l.app == a
}
func (l *udpLane) sendToApp(b []byte) {
	l.mu.Lock()
	app := l.app
	l.mu.Unlock()
	if app.IsValid() {
		_, _ = l.sock.WriteToUDPAddrPort(b, app)
	}
}

func serve(parent context.Context, q *quic.Conn, role byte, base int, ip net.IP, ready func()) error {
	ctx, cancel := context.WithCancel(parent)
	var workers sync.WaitGroup
	var sockets []io.Closer
	// Explicitly close both ends before joining: a slow Sunshine or local Moonlight
	// TCP socket must not keep an expired/replaced route alive.
	defer func() {
		cancel()
		q.CloseWithError(0, "")
		for _, s := range sockets {
			s.Close()
		}
		workers.Wait()
	}()
	run := func(f func()) { workers.Add(1); go func() { defer workers.Done(); f() }() }
	var lanes [len(udpOffset)]*udpLane
	for ch, off := range udpOffset {
		var s *net.UDPConn
		var e error
		a := &net.UDPAddr{IP: ip, Port: base + off}
		if role == wire.Host {
			s, e = net.DialUDP("udp4", nil, a)
		} else {
			s, e = net.ListenUDP("udp4", a)
		}
		if e != nil {
			return ErrLocal
		}
		sockets = append(sockets, s)
		_ = s.SetReadBuffer(2 << 20)
		lanes[ch] = &udpLane{sock: s}
	}
	if role == wire.Client {
		var listeners [len(tcpOffset)]*net.TCPListener
		for ch, off := range tcpOffset {
			l, e := net.ListenTCP("tcp4", &net.TCPAddr{IP: ip, Port: base + off})
			if e != nil {
				return ErrLocal
			}
			listeners[ch] = l
			sockets = append(sockets, l)
		}
		limit := make(chan struct{}, 12)
		for ch, l := range listeners {
			run(func() {
				for {
					c, e := l.AcceptTCP()
					if e != nil {
						return
					}
					select {
					case limit <- struct{}{}:
					default:
						c.Close()
						continue
					}
					run(func() {
						defer func() { <-limit }()
						defer c.Close()
						s, e := q.OpenStreamSync(ctx)
						if e != nil {
							return
						}
						s.SetWriteDeadline(time.Now().Add(4 * time.Second))
						if _, e = s.Write([]byte{byte(ch)}); e != nil {
							s.CancelRead(1)
							s.CancelWrite(1)
							return
						}
						s.SetWriteDeadline(time.Time{})
						pipe(ctx, c, s)
					})
				}
			})
		}
	} else {
		run(func() {
			for {
				s, e := q.AcceptStream(ctx)
				if e != nil {
					return
				}
				run(func() {
					var ch [1]byte
					s.SetReadDeadline(time.Now().Add(4 * time.Second))
					_, e := io.ReadFull(s, ch[:])
					if e != nil || int(ch[0]) >= len(tcpOffset) {
						s.CancelRead(1)
						s.CancelWrite(1)
						return
					}
					s.SetReadDeadline(time.Time{})
					d := net.Dialer{Timeout: 2 * time.Second}
					c, e := d.DialContext(ctx, "tcp4", net.JoinHostPort(ip.String(), strconv.Itoa(base+tcpOffset[ch[0]])))
					if e != nil {
						s.CancelRead(1)
						s.CancelWrite(1)
						return
					}
					defer c.Close()
					pipe(ctx, c.(*net.TCPConn), s)
				})
			}
		})
	}
	for ch, l := range lanes {
		run(func() {
			buf := make([]byte, 65535) // oversized UDP is dropped, never allowed to kill a lane on Windows
			var seq uint32
			for {
				n, a, e := l.sock.ReadFromUDPAddrPort(buf)
				if e != nil {
					return
				}
				if role == wire.Client && (!a.Addr().IsLoopback() || !l.acceptApp(a)) {
					continue
				}
				seq++
				if e = sendPacket(q.SendDatagram, byte(ch), seq, buf[:n]); e != nil {
					return
				}
			}
		})
	}
	run(func() {
		a := assembler{}
		for {
			b, e := q.ReceiveDatagram(ctx)
			if e != nil {
				return
			}
			ch, p := a.read(b)
			if p == nil {
				continue
			}
			l := lanes[ch]
			if role == wire.Host {
				_, _ = l.sock.Write(p)
			} else {
				l.sendToApp(p)
			}
		}
	})
	if ready != nil {
		ready()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-q.Context().Done():
		return nil
	}
}
func pipe(ctx context.Context, c *net.TCPConn, s *quic.Stream) {
	unblock := context.AfterFunc(ctx, func() { c.Close(); s.CancelRead(1); s.CancelWrite(1) })
	defer unblock()
	done := make(chan struct{})
	go func() {
		_, e := io.Copy(s, c)
		if e != nil {
			s.CancelWrite(1)
		} else {
			s.Close()
		}
		close(done)
	}()
	_, e := io.Copy(c, s)
	if e != nil {
		c.Close()
		s.CancelWrite(1)
	} else {
		c.CloseWrite()
	}
	<-done
	s.CancelRead(0)
}
