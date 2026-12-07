// Package control is the loopback TCP server: one JSON request line in, one
// JSON response line out, connection closed. Every request is token checked
// (constant time) and validated before it can start or stop Sunshine.
package control

import (
	"bufio"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pocaremote/host/poca-host-svc/internal/config"
	"github.com/pocaremote/host/poca-host-svc/internal/protocol"
	"github.com/pocaremote/host/poca-host-svc/internal/sunshine"
)

// Version is reported in status responses (bumped with the service binary).
const Version = "0.1.0"

const (
	readTimeout  = 10 * time.Second
	writeTimeout = 10 * time.Second
	maxConns     = 32
)

// Options configures a Server.
type Options struct {
	Config     config.Config
	Supervisor *sunshine.Supervisor
	// InstallRoot is the protected directory the service may launch from.
	InstallRoot string
	// ListenAddr defaults to 127.0.0.1:<config port>; must stay loopback.
	ListenAddr string
	// SessionID defaults to sunshine.ActiveConsoleSessionID (overridable for tests).
	SessionID func() uint32
	Logger    *log.Logger
}

// Server is the running control endpoint.
type Server struct {
	config      config.Config
	supervisor  *sunshine.Supervisor
	installRoot string
	sessionID   func() uint32
	logger      *log.Logger
	listenAddr  string

	listener net.Listener
	wg       sync.WaitGroup
	closed   atomic.Bool
	sem      chan struct{}
}

// New validates options and returns a server that is not listening yet.
func New(options Options) (*Server, error) {
	if options.Supervisor == nil {
		return nil, errors.New("control: 缺少 sunshine supervisor")
	}
	if options.InstallRoot == "" {
		return nil, errors.New("control: 缺少受保护安装目录")
	}
	if err := options.Config.Validate(); err != nil {
		return nil, fmt.Errorf("control: 配置无效：%w", err)
	}
	addr := options.ListenAddr
	if addr == "" {
		addr = fmt.Sprintf("127.0.0.1:%d", options.Config.Port)
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("control: 监听地址无效：%w", err)
	}
	if host != "127.0.0.1" {
		return nil, fmt.Errorf("control: 只能绑定 127.0.0.1，收到 %q", host)
	}
	sessionID := options.SessionID
	if sessionID == nil {
		sessionID = sunshine.ActiveConsoleSessionID
	}
	logger := options.Logger
	if logger == nil {
		logger = log.New(io.Discard, "", 0)
	}
	return &Server{
		config:      options.Config,
		supervisor:  options.Supervisor,
		installRoot: options.InstallRoot,
		sessionID:   sessionID,
		logger:      logger,
		listenAddr:  addr,
		sem:         make(chan struct{}, maxConns),
	}, nil
}

// Start opens the listener and spawns the accept loop.
func (s *Server) Start() error {
	listener, err := net.Listen("tcp", s.listenAddr)
	if err != nil {
		return fmt.Errorf("control: 无法监听 %s：%w", s.listenAddr, err)
	}
	s.listener = listener
	s.logger.Printf("[service] 控制端口已监听 %s（仅回环）", listener.Addr().String())
	s.wg.Add(1)
	go s.acceptLoop()
	return nil
}

// Addr returns the actual listen address (useful when port 0 is used in tests).
func (s *Server) Addr() string {
	if s.listener == nil {
		return ""
	}
	return s.listener.Addr().String()
}

// Close stops accepting and waits briefly for in-flight connections.
func (s *Server) Close() error {
	if s.closed.Swap(true) {
		return nil
	}
	var err error
	if s.listener != nil {
		err = s.listener.Close()
	}
	wait := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(wait)
	}()
	select {
	case <-wait:
	case <-time.After(3 * time.Second):
		s.logger.Printf("[service] 关闭控制端口时有连接未退出（继续关闭）")
	}
	return err
}

func (s *Server) acceptLoop() {
	defer s.wg.Done()
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			if s.closed.Load() || errors.Is(err, net.ErrClosed) {
				return
			}
			s.logger.Printf("[service] accept 失败：%v", err)
			time.Sleep(50 * time.Millisecond)
			continue
		}
		select {
		case s.sem <- struct{}{}:
			s.wg.Add(1)
			go func() {
				defer s.wg.Done()
				defer func() { <-s.sem }()
				s.handle(conn)
			}()
		default:
			// Too many concurrent connections: reply busy and drop.
			_ = conn.SetWriteDeadline(time.Now().Add(time.Second))
			writeError(conn, "busy", "服务繁忙，请稍后重试")
			_ = conn.Close()
		}
	}
}

type response struct {
	Ok             bool             `json:"ok"`
	Service        bool             `json:"service,omitempty"`
	Version        string           `json:"version,omitempty"`
	SessionID      *uint32          `json:"sessionId,omitempty"`
	Sunshine       *sunshine.Status `json:"sunshine,omitempty"`
	PID            uint32           `json:"pid,omitempty"`
	AlreadyRunning bool             `json:"alreadyRunning,omitempty"`
	Stopped        bool             `json:"stopped,omitempty"`
	Error          *protocol.Error  `json:"error,omitempty"`
}

func (s *Server) handle(conn net.Conn) {
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(readTimeout))
	_ = conn.SetWriteDeadline(time.Now().Add(writeTimeout))
	reader := bufio.NewReaderSize(conn, 4096)

	line, err := protocol.ReadLine(reader)
	if err != nil {
		if errors.Is(err, protocol.ErrTooLarge) {
			writeError(conn, "request_too_large", "请求超过大小上限")
			return
		}
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return // probe/health connections may just connect and close
		}
		writeError(conn, "request_invalid", "无法读取请求")
		return
	}

	req, perr := protocol.Decode(line)
	if perr != nil {
		writeErrorWith(conn, perr)
		return
	}
	if subtle.ConstantTimeCompare([]byte(req.Token), []byte(s.config.Token)) != 1 {
		s.logger.Printf("[service] 拒绝未授权请求（令牌不匹配）")
		writeError(conn, "unauthorized", "令牌无效")
		return
	}
	if perr := protocol.ValidateCommand(req); perr != nil {
		writeErrorWith(conn, perr)
		return
	}

	switch req.Cmd {
	case protocol.CmdStatus:
		s.writeStatus(conn)
	case protocol.CmdStartSunshine:
		s.handleStart(conn, req)
	case protocol.CmdStopSunshine:
		s.handleStop(conn)
	}
}

func (s *Server) writeStatus(conn net.Conn) {
	status := s.supervisor.Status()
	sessionID := s.sessionID()
	_ = json.NewEncoder(conn).Encode(response{
		Ok:        true,
		Service:   true,
		Version:   Version,
		SessionID: &sessionID,
		Sunshine:  &status,
	})
}

func (s *Server) handleStart(conn net.Conn, req *protocol.Request) {
	params, perr := protocol.ValidateStart(req, s.installRoot)
	if perr != nil {
		s.logger.Printf("[service] 拒绝启动 Sunshine：%s", perr.Code)
		writeErrorWith(conn, perr)
		return
	}

	// Idempotent: if Sunshine is already running, report its PID instead of
	// spawning a second copy. The daemon treats this as "already running".
	if current := s.supervisor.Status(); current.Running {
		_ = json.NewEncoder(conn).Encode(response{
			Ok:             true,
			PID:            current.Pid,
			AlreadyRunning: true,
			Sunshine:       &current,
		})
		return
	}

	sessionID := s.sessionID()
	status, already, err := s.supervisor.Start(sunshine.LaunchSpec{
		Exe:         params.Exe,
		Config:      params.Config,
		Cwd:         params.Cwd,
		Env:         params.Env,
		DisplayMode: params.DisplayMode,
		SessionID:   sessionID,
	})
	if err != nil {
		code, message := errorCode(err)
		s.logger.Printf("[service] 启动 Sunshine 失败：%s（%v）", code, err)
		writeError(conn, code, message)
		return
	}
	s.logger.Printf("[service] Sunshine 已启动 pid=%d session=%d mode=%s", status.Pid, sessionID, params.DisplayMode)
	_ = json.NewEncoder(conn).Encode(response{
		Ok:             true,
		PID:            status.Pid,
		AlreadyRunning: already,
		Sunshine:       &status,
	})
}

func (s *Server) handleStop(conn net.Conn) {
	status, err := s.supervisor.Stop()
	if err != nil {
		code, message := errorCode(err)
		s.logger.Printf("[service] 停止 Sunshine 失败：%s（%v）", code, err)
		writeError(conn, code, message)
		return
	}
	s.logger.Printf("[service] Sunshine 已停止（exit=%v）", exitCodeText(status.ExitCode))
	_ = json.NewEncoder(conn).Encode(response{Ok: true, Stopped: true, Sunshine: &status})
}

func errorCode(err error) (string, string) {
	if opErr, ok := sunshine.AsOpError(err); ok {
		return opErr.Code, opErr.Message
	}
	if launchErr, ok := sunshine.AsLaunchError(err); ok {
		message := launchErr.Message
		if launchErr.Err != nil {
			message = fmt.Sprintf("%s（%v）", message, launchErr.Err)
		}
		return launchErr.Code, message
	}
	return "internal_error", strings.TrimSpace(err.Error())
}

func exitCodeText(code *int) string {
	if code == nil {
		return "unknown"
	}
	return fmt.Sprintf("%d", *code)
}

func writeError(conn net.Conn, code, message string) {
	writeErrorWith(conn, &protocol.Error{Code: code, Message: message})
}

func writeErrorWith(conn net.Conn, perr *protocol.Error) {
	_ = json.NewEncoder(conn).Encode(response{Ok: false, Error: perr})
}
