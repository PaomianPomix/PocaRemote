//go:build windows

package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"

	"github.com/pocaremote/host/poca-host-svc/internal/config"
	"github.com/pocaremote/host/poca-host-svc/internal/control"
	"github.com/pocaremote/host/poca-host-svc/internal/sunshine"
)

// ServiceName is the SCM service name used by the installer.
const ServiceName = "PocaHostSvc"

// WTS session-change event types delivered through SERVICE_CONTROL_SESSIONCHANGE.
const (
	wtsConsoleConnect    = 0x1
	wtsConsoleDisconnect = 0x2
	wtsSessionLogon      = 0x5
	wtsSessionLogoff     = 0x6
)

func runServiceMode() int {
	logger, closeLog := newServiceLogger()
	defer closeLog()
	handler := &serviceHandler{logger: logger}
	if err := svc.Run(ServiceName, handler); err != nil {
		if errors.Is(err, windows.ERROR_FAILED_SERVICE_CONTROLLER_CONNECT) {
			fmt.Fprintln(os.Stderr, "PocaHostSvc 需要通过服务控制管理器启动；调试请用 --console [--config <service.json>] [--dry-run]")
			return 2
		}
		logger.Printf("[service] svc.Run 失败：%v", err)
		fmt.Fprintf(os.Stderr, "PocaHostSvc 启动失败：%v\n", err)
		return 1
	}
	return 0
}

// newServiceLogger writes %ProgramData%\PocaRemote\service.log (1 MB cap).
// A service has no console, so this is the only place failures are visible.
func newServiceLogger() (*log.Logger, func()) {
	path := filepath.Join(config.DataDir(), "service.log")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return log.New(os.Stderr, "", log.LstdFlags), func() {}
	}
	const maxSize = 1 << 20
	if info, err := os.Stat(path); err == nil && info.Size() > maxSize {
		_ = os.Remove(path)
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return log.New(os.Stderr, "", log.LstdFlags), func() {}
	}
	return log.New(file, "", log.LstdFlags), func() { _ = file.Close() }
}

type serviceHandler struct {
	logger *log.Logger

	mu         sync.Mutex
	server     *control.Server
	supervisor *sunshine.Supervisor
}

func (h *serviceHandler) Execute(_ []string, requests <-chan svc.ChangeRequest, changes chan<- svc.Status) (bool, uint32) {
	changes <- svc.Status{State: svc.StartPending}
	if err := h.start(); err != nil {
		h.logger.Printf("[service] 启动失败：%v", err)
		return false, 1
	}
	accepted := svc.AcceptStop | svc.AcceptShutdown | svc.AcceptSessionChange
	changes <- svc.Status{State: svc.Running, Accepts: accepted}
	for request := range requests {
		switch request.Cmd {
		case svc.Interrogate:
			changes <- svc.Status{State: svc.Running, Accepts: accepted}
		case svc.Stop, svc.Shutdown:
			changes <- svc.Status{State: svc.StopPending}
			h.stop()
			return false, 0
		case svc.SessionChange:
			h.handleSessionChange(uint32(request.EventType))
		}
	}
	return false, 0
}

func (h *serviceHandler) start() error {
	cfg, created, err := config.LoadOrCreate(config.DefaultPath())
	if err != nil {
		return fmt.Errorf("加载 %s：%w", config.DefaultPath(), err)
	}
	if created {
		h.logger.Printf("[service] 已生成 %s（建议用 tools/install-host-service.ps1 重建以限制 ACL）", config.DefaultPath())
	}
	executable, err := os.Executable()
	if err != nil {
		return fmt.Errorf("定位服务程序路径：%w", err)
	}
	installRoot := filepath.Dir(executable)
	supervisor := sunshine.New(sunshine.NewSystemLauncher())
	server, err := control.New(control.Options{
		Config:      cfg,
		Supervisor:  supervisor,
		InstallRoot: installRoot,
		Logger:      h.logger,
	})
	if err != nil {
		return err
	}
	if err := server.Start(); err != nil {
		return err
	}
	h.mu.Lock()
	h.server = server
	h.supervisor = supervisor
	h.mu.Unlock()
	h.logger.Printf("[service] PocaHostSvc v%s 已启动；安装目录 %s；session=%d",
		control.Version, installRoot, sunshine.ActiveConsoleSessionID())
	return nil
}

func (h *serviceHandler) stop() {
	h.mu.Lock()
	server := h.server
	supervisor := h.supervisor
	h.server = nil
	h.supervisor = nil
	h.mu.Unlock()
	if server != nil {
		_ = server.Close()
	}
	if supervisor != nil {
		supervisor.Shutdown()
	}
	h.logger.Printf("[service] 已停止（Sunshine 已清理）")
}

func (h *serviceHandler) handleSessionChange(eventType uint32) {
	switch eventType {
	case wtsSessionLogoff, wtsConsoleDisconnect:
		h.logger.Printf("[service] 会话注销/控制台断开（event=%d），停止 Sunshine", eventType)
		h.mu.Lock()
		supervisor := h.supervisor
		h.mu.Unlock()
		if supervisor != nil {
			go supervisor.Stop()
		}
	case wtsSessionLogon, wtsConsoleConnect:
		h.logger.Printf("[service] 会话登录/控制台连接（event=%d，session=%d）；Sunshine 由 daemon 按需启动",
			eventType, sunshine.ActiveConsoleSessionID())
	}
}
