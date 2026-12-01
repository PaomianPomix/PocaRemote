package rendezvous

import (
	"net"
	"net/netip"
	"sync"
	"testing"
)

// Lab-only fabric. A remapped side uses one outside socket for the broker
// and a different one for peer traffic. A packet to its broker mapping cannot
// reach the device. No machine routes, firewall rules or public services are used.
// addrOnly models filtering by remote IP; otherwise the exact endpoint must be open.
type natModel struct{ remap, addrOnly [2]bool }
type labNAT struct {
	inside, outside, direct *net.UDPConn
	device                  netip.AddrPort
	sent                    map[netip.AddrPort]bool
	passed                  int
}
type labInternet struct {
	mu  sync.Mutex
	nat [2]labNAT
	wg  sync.WaitGroup
}

func testInternet(t *testing.T, broker *Broker, model natModel) *labInternet {
	t.Helper()
	n := new(labInternet)
	srv := broker.conn.LocalAddr().(*net.UDPAddr).AddrPort()
	for i := range n.nat {
		sockets := []**net.UDPConn{&n.nat[i].inside, &n.nat[i].outside}
		if model.remap[i] {
			sockets = append(sockets, &n.nat[i].direct)
		}
		n.nat[i].sent = make(map[netip.AddrPort]bool)
		for _, s := range sockets {
			sock, e := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
			if e != nil {
				t.Fatal(e)
			}
			*s = sock
			t.Cleanup(func() { sock.Close() })
		}
		if n.nat[i].direct == nil {
			n.nat[i].direct = n.nat[i].outside
		}
	}
	for i := range n.nat {
		me, other := &n.nat[i], &n.nat[1-i]
		n.wg.Add(1)
		go func() {
			defer n.wg.Done()
			buf := make([]byte, 65535)
			for {
				k, from, e := me.inside.ReadFromUDPAddrPort(buf)
				if e != nil {
					return
				}
				n.mu.Lock()
				me.device = from
				n.mu.Unlock()
				me.outside.WriteToUDPAddrPort(buf[:k], srv)
			}
		}()
		incoming := []*net.UDPConn{me.outside}
		if me.direct != me.outside {
			incoming = append(incoming, me.direct)
		}
		for _, in := range incoming {
			n.wg.Add(1)
			go func() {
				defer n.wg.Done()
				buf := make([]byte, 65535)
				inAddr := in.LocalAddr().(*net.UDPAddr).AddrPort()
				sender := other.direct.LocalAddr().(*net.UDPAddr).AddrPort()
				for {
					k, from, err := in.ReadFromUDPAddrPort(buf)
					if err != nil {
						return
					}
					n.mu.Lock()
					dst := me.device
					if from == srv && in == me.outside {
						n.mu.Unlock()
						if dst.IsValid() {
							me.inside.WriteToUDPAddrPort(buf[:k], dst)
						}
						continue
					}
					if from != other.device {
						n.mu.Unlock()
						continue
					}
					other.sent[inAddr] = true
					allowed := me.sent[sender]
					if model.addrOnly[i] {
						for a := range me.sent {
							if a.Addr() == sender.Addr() {
								allowed = true
								break
							}
						}
					}
					pass := dst.IsValid() && in == me.direct && allowed
					if pass {
						me.passed++
					}
					n.mu.Unlock()
					if pass {
						other.direct.WriteToUDPAddrPort(buf[:k], dst)
					}
				}
			}()
		}
	}
	t.Cleanup(func() {
		for i := range n.nat {
			n.nat[i].inside.Close()
			n.nat[i].outside.Close()
			if n.nat[i].direct != n.nat[i].outside {
				n.nat[i].direct.Close()
			}
		}
		n.wg.Wait()
	})
	return n
}
func (n *labInternet) port(i int) int { return n.nat[i].inside.LocalAddr().(*net.UDPAddr).Port }
func (n *labInternet) bothForwarded() bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.nat[0].passed > 0 && n.nat[1].passed > 0
}
