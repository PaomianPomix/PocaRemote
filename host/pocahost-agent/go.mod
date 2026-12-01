module github.com/pocaremote/host/pocahost-agent

go 1.24.0

toolchain go1.24.10

require (
	github.com/gorilla/websocket v1.5.3
	github.com/xtaci/kcp-go v5.4.20+incompatible
	github.com/xtaci/smux v1.5.60
	golang.org/x/sys v0.41.0
)

require github.com/quic-go/quic-go v0.59.1 // indirect

require (
	github.com/klauspost/cpuid/v2 v2.3.0 // indirect
	github.com/klauspost/reedsolomon v1.14.2 // indirect
	github.com/pion/transport/v5 v5.1.4 // indirect
	github.com/pkg/errors v0.9.1 // indirect
	github.com/pocaremote/p2p v0.0.0
	github.com/templexxx/cpufeat v0.0.0-20180724012125-cef66df7f161 // indirect
	github.com/templexxx/xor v0.0.0-20191217153810-f85b25db303b // indirect
	github.com/tjfoc/gmsm v1.4.1 // indirect
	github.com/xtaci/lossyconn v1.1.1 // indirect
	golang.org/x/crypto v0.41.0 // indirect
	golang.org/x/net v0.43.0 // indirect
)

replace github.com/pocaremote/p2p => ../../common/p2p
