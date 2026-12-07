package control

import (
	"bufio"
	"encoding/json"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pocaremote/host/poca-host-svc/internal/config"
	"github.com/pocaremote/host/poca-host-svc/internal/protocol"
	"github.com/pocaremote/host/poca-host-svc/internal/sunshine"
)

const testToken = "0123456789abcdef0123456789abcdef"

type testEnv struct {
	server   *Server
	root     string
	exe      string
	conf     string
	listener string
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	root := t.TempDir()
	exe := filepath.Join(root, "sunshine.exe")
	if err := os.WriteFile(exe, []byte("fake"), 0o600); err != nil {
		t.Fatal(err)
	}
	conf := filepath.Join(t.TempDir(), "sunshine.conf")
	if err := os.WriteFile(conf, []byte("port = 47989\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	server, err := New(Options{
		Config:      config.Config{Port: 47810, Token: testToken},
		Supervisor:  sunshine.New(sunshine.NewSimulatedLauncher()),
		InstallRoot: root,
		ListenAddr:  "127.0.0.1:0",
		SessionID:   func() uint32 { return 7 },
		Logger:      log.New(io.Discard, "", 0),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if err := server.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = server.Close() })
	return &testEnv{server: server, root: root, exe: exe, conf: conf, listener: server.Addr()}
}

type wireResponse struct {
	Ok             bool             `json:"ok"`
	Service        bool             `json:"service"`
	Version        string           `json:"version"`
	SessionID      *uint32          `json:"sessionId"`
	Sunshine       *sunshine.Status `json:"sunshine"`
	PID            uint32           `json:"pid"`
	AlreadyRunning bool             `json:"alreadyRunning"`
	Stopped        bool             `json:"stopped"`
	Error          *protocol.Error  `json:"error"`
}

func (env *testEnv) roundTrip(t *testing.T, body string) (wireResponse, string) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", env.listener, 2*time.Second)
	if err != nil {
		t.Fatalf("连接服务失败：%v", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err := io.WriteString(conn, body+"\n"); err != nil {
		t.Fatalf("写请求失败：%v", err)
	}
	reader := bufio.NewReader(conn)
	line, err := reader.ReadString('\n')
	if err != nil {
		t.Fatalf("读响应失败：%v", err)
	}
	var response wireResponse
	if err := json.Unmarshal([]byte(line), &response); err != nil {
		t.Fatalf("响应不是 JSON：%q (%v)", line, err)
	}
	return response, line
}

func (env *testEnv) request(t *testing.T, body string) wireResponse {
	t.Helper()
	response, _ := env.roundTrip(t, body)
	return response
}

func (env *testEnv) startPayload(t *testing.T, mutate map[string]any) string {
	t.Helper()
	payload := map[string]any{
		"token":  testToken,
		"cmd":    protocol.CmdStartSunshine,
		"exe":    env.exe,
		"config": env.conf,
		"cwd":    env.root,
	}
	for key, value := range mutate {
		payload[key] = value
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

func TestStatus(t *testing.T) {
	env := newTestEnv(t)
	response := env.request(t, `{"token":"`+testToken+`","cmd":"status"}`)
	if !response.Ok || !response.Service {
		t.Fatalf("status 失败：%+v", response)
	}
	if response.Version == "" {
		t.Fatal("status 缺少 version")
	}
	if response.SessionID == nil || *response.SessionID != 7 {
		t.Fatalf("sessionId 错误：%+v", response.SessionID)
	}
	if response.Sunshine == nil || response.Sunshine.Running || response.Sunshine.Phase != sunshine.PhaseIdle {
		t.Fatalf("sunshine 初始状态错误：%+v", response.Sunshine)
	}
	if host, _, err := net.SplitHostPort(env.listener); err != nil || host != "127.0.0.1" {
		t.Fatalf("未绑定回环：%q", env.listener)
	}
}

func TestAuthAndStrictValidation(t *testing.T) {
	env := newTestEnv(t)
	cases := []struct {
		name string
		body string
		code string
	}{
		{"wrong token", `{"token":"ffffffffffffffffffffffffffffffff","cmd":"status"}`, "unauthorized"},
		{"missing token", `{"cmd":"status"}`, "unauthorized"},
		{"unknown command", `{"token":"` + testToken + `","cmd":"exec"}`, "unknown_command"},
		{"unexpected field", `{"token":"` + testToken + `","cmd":"status","exe":"x"}`, "unexpected_field"},
		{"malformed json", `{"token":`, "invalid_request"},
		{"unknown field", `{"token":"` + testToken + `","cmd":"status","shell":"calc"}`, "invalid_request"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			response := env.request(t, tc.body)
			if response.Ok || response.Error == nil {
				t.Fatalf("请求应被拒绝：%+v", response)
			}
			if response.Error.Code != tc.code {
				t.Fatalf("错误码 %q，期望 %q", response.Error.Code, tc.code)
			}
		})
	}
}

func TestStartStatusStopRoundTrip(t *testing.T) {
	env := newTestEnv(t)
	start := env.request(t, env.startPayload(t, nil))
	if !start.Ok || start.PID == 0 {
		t.Fatalf("启动失败：%+v", start)
	}
	if start.AlreadyRunning {
		t.Fatal("首次启动不应 alreadyRunning")
	}

	status := env.request(t, `{"token":"`+testToken+`","cmd":"status"}`)
	if status.Sunshine == nil || !status.Sunshine.Running || status.Sunshine.Pid != start.PID {
		t.Fatalf("启动后 status 错误：%+v", status.Sunshine)
	}
	if status.Sunshine.Phase != sunshine.PhaseRunning {
		t.Fatalf("启动后 phase 错误：%q", status.Sunshine.Phase)
	}

	again := env.request(t, env.startPayload(t, nil))
	if !again.Ok || !again.AlreadyRunning || again.PID != start.PID {
		t.Fatalf("重复启动应幂等：%+v", again)
	}

	stop := env.request(t, `{"token":"`+testToken+`","cmd":"stop-sunshine"}`)
	if !stop.Ok || !stop.Stopped {
		t.Fatalf("停止失败：%+v", stop)
	}
	status = env.request(t, `{"token":"`+testToken+`","cmd":"status"}`)
	if status.Sunshine == nil || status.Sunshine.Running {
		t.Fatalf("停止后 status 错误：%+v", status.Sunshine)
	}
	if status.Sunshine.ExitCode == nil || *status.Sunshine.ExitCode != 0 {
		t.Fatalf("停止后 exitCode 错误：%+v", status.Sunshine.ExitCode)
	}

	// 重复停止幂等。
	if again := env.request(t, `{"token":"`+testToken+`","cmd":"stop-sunshine"}`); !again.Ok {
		t.Fatalf("重复停止失败：%+v", again)
	}
}

func TestStartRejectsInvalidPayloads(t *testing.T) {
	env := newTestEnv(t)
	otherRoot := t.TempDir()
	outsideExe := filepath.Join(otherRoot, "sunshine.exe")
	if err := os.WriteFile(outsideExe, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		mutate map[string]any
		code   string
	}{
		{"exe outside root", map[string]any{"exe": outsideExe}, "invalid_exe"},
		{"config missing", map[string]any{"config": filepath.Join(otherRoot, "absent.conf")}, "config_invalid"},
		{"cwd outside root", map[string]any{"cwd": otherRoot}, "invalid_cwd"},
		{"env not allowed", map[string]any{"env": map[string]string{"PATH": "C:\\evil"}}, "env_not_allowed"},
		{"env newline", map[string]any{"env": map[string]string{"POCA_SERVICE_MODE": "1\n2"}}, "invalid_env"},
		{"display mode", map[string]any{"displayMode": "secure"}, "invalid_display_mode"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			response := env.request(t, env.startPayload(t, tc.mutate))
			if response.Ok || response.Error == nil || response.Error.Code != tc.code {
				t.Fatalf("期望 %q，实际 %+v", tc.code, response)
			}
		})
	}
	// 被拒绝后不应有 Sunshine 在运行。
	status := env.request(t, `{"token":"`+testToken+`","cmd":"status"}`)
	if status.Sunshine == nil || status.Sunshine.Running {
		t.Fatalf("非法请求启动了进程：%+v", status.Sunshine)
	}
}

func TestOversizedRequest(t *testing.T) {
	env := newTestEnv(t)
	response := env.request(t, strings.Repeat("a", protocol.MaxRequestBytes+100))
	if response.Ok || response.Error == nil || response.Error.Code != "request_too_large" {
		t.Fatalf("超长请求未被拒绝：%+v", response)
	}
}

func TestResponseIsSingleLineAndNoTokenLeak(t *testing.T) {
	env := newTestEnv(t)
	_, line := env.roundTrip(t, `{"token":"`+testToken+`","cmd":"status"}`)
	if strings.Contains(line, testToken) {
		t.Fatalf("响应泄露了令牌：%s", line)
	}
	if strings.Count(strings.TrimRight(line, "\r\n"), "\n") != 0 {
		t.Fatalf("响应不是单行 JSON：%q", line)
	}
}

func TestNewValidation(t *testing.T) {
	root := t.TempDir()
	supervisor := sunshine.New(sunshine.NewSimulatedLauncher())
	base := Options{
		Config:      config.Config{Port: 47810, Token: testToken},
		Supervisor:  supervisor,
		InstallRoot: root,
		ListenAddr:  "127.0.0.1:0",
	}
	if _, err := New(base); err != nil {
		t.Fatalf("合法配置被拒：%v", err)
	}

	bad := base
	bad.Supervisor = nil
	if _, err := New(bad); err == nil {
		t.Fatal("缺少 supervisor 应被拒")
	}
	bad = base
	bad.InstallRoot = ""
	if _, err := New(bad); err == nil {
		t.Fatal("缺少安装目录应被拒")
	}
	bad = base
	bad.Config.Port = 47989
	if _, err := New(bad); err == nil {
		t.Fatal("Sunshine 端口应被拒")
	}
	bad = base
	bad.ListenAddr = "0.0.0.0:47810"
	if _, err := New(bad); err == nil {
		t.Fatal("非回环监听应被拒")
	}
	bad = base
	bad.ListenAddr = "not-an-address"
	if _, err := New(bad); err == nil {
		t.Fatal("非法监听地址应被拒")
	}
	// 默认监听地址使用配置端口。
	withDefault := base
	withDefault.ListenAddr = ""
	server, err := New(withDefault)
	if err != nil {
		t.Fatalf("默认监听地址被拒：%v", err)
	}
	if server.listenAddr != "127.0.0.1:47810" {
		t.Fatalf("默认监听地址错误：%s", server.listenAddr)
	}
}
