package protocol

import (
	"bufio"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testToken = "0123456789abcdef0123456789abcdef"

func decode(t *testing.T, body string) *Request {
	t.Helper()
	req, perr := Decode([]byte(body))
	if perr != nil {
		t.Fatalf("Decode(%q) 失败：%v", body, perr)
	}
	return req
}

func fixture(t *testing.T) (root, exe, conf string) {
	t.Helper()
	root = t.TempDir()
	exe = filepath.Join(root, "sunshine.exe")
	if err := os.WriteFile(exe, []byte("fake"), 0o600); err != nil {
		t.Fatal(err)
	}
	confDir := t.TempDir()
	conf = filepath.Join(confDir, "sunshine.conf")
	if err := os.WriteFile(conf, []byte("port = 47989\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return root, exe, conf
}

func startRequest(t *testing.T, exe, conf string) *Request {
	t.Helper()
	return decode(t, `{"token":"`+testToken+`","cmd":"start-sunshine","exe":`+quote(exe)+
		`,"config":`+quote(conf)+`,"cwd":`+quote(filepath.Dir(exe))+`}`)
}

func quote(value string) string {
	return `"` + strings.ReplaceAll(value, `\`, `\\`) + `"`
}

func TestDecodeStrictness(t *testing.T) {
	if req := decode(t, `{"token":"x","cmd":"status"}`); req.Cmd != CmdStatus {
		t.Fatalf("cmd 解析错误：%q", req.Cmd)
	}
	cases := []struct {
		name string
		body string
		code string
	}{
		{"empty", "", "empty_request"},
		{"not json", "{oops", "invalid_request"},
		{"unknown field", `{"token":"x","cmd":"status","shell":"whoami"}`, "invalid_request"},
		{"trailing", `{"token":"x","cmd":"status"} {}`, "invalid_request"},
		{"missing token", `{"cmd":"status"}`, "unauthorized"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, perr := Decode([]byte(tc.body))
			if perr == nil {
				t.Fatalf("%q 应被拒绝", tc.body)
			}
			if perr.Code != tc.code {
				t.Fatalf("错误码 %q，期望 %q", perr.Code, tc.code)
			}
		})
	}
}

func TestReadLineLimit(t *testing.T) {
	exact := strings.Repeat("a", MaxRequestBytes-1)
	reader := bufio.NewReaderSize(strings.NewReader(exact+"\n"), 4096)
	line, err := ReadLine(reader)
	if err != nil {
		t.Fatalf("上限内单行被拒：%v", err)
	}
	if len(line) != MaxRequestBytes-1 {
		t.Fatalf("行长 %d", len(line))
	}

	oversized := strings.Repeat("a", MaxRequestBytes+1)
	reader = bufio.NewReaderSize(strings.NewReader(oversized+"\n"), 4096)
	if _, err := ReadLine(reader); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("超长行应返回 ErrTooLarge，实际 %v", err)
	}

	reader = bufio.NewReaderSize(strings.NewReader(""), 4096)
	if _, err := ReadLine(reader); err == nil {
		t.Fatal("空连接应返回读取错误")
	}
}

func TestValidateCommand(t *testing.T) {
	ok := []*Request{
		{Token: testToken, Cmd: CmdStatus},
		{Token: testToken, Cmd: CmdStopSunshine},
		{Token: testToken, Cmd: CmdStartSunshine},
	}
	for _, req := range ok {
		if perr := ValidateCommand(req); perr != nil {
			t.Fatalf("%q 应通过：%v", req.Cmd, perr)
		}
	}
	if perr := ValidateCommand(&Request{Cmd: ""}); perr == nil || perr.Code != "invalid_request" {
		t.Fatalf("空命令错误码：%+v", perr)
	}
	if perr := ValidateCommand(&Request{Cmd: "shell"}); perr == nil || perr.Code != "unknown_command" {
		t.Fatalf("未知命令错误码：%+v", perr)
	}
	if perr := ValidateCommand(&Request{Cmd: CmdStatus, Exe: "x"}); perr == nil || perr.Code != "unexpected_field" {
		t.Fatalf("status 携带 exe 应被拒：%+v", perr)
	}
	// 未知命令的回显必须被压缩，不会把超长/控制字符原样带回给客户端。
	if perr := ValidateCommand(&Request{Cmd: strings.Repeat("x", 1000)}); perr == nil || len(perr.Message) > 200 {
		t.Fatalf("错误消息未压缩：%d", len(perr.Message))
	}
}

func TestValidateStartValid(t *testing.T) {
	root, exe, conf := fixture(t)
	req := startRequest(t, exe, conf)
	req.Env = map[string]string{
		"POCAREMOTE_ACCOUNT_HOST": "1",
		"POCAREMOTE_SESSION_FILE": filepath.Join(root, "session.json"),
		"POCA_DISPLAY_TOOLS":      "privacy",
	}
	req.DisplayMode = "virtual"
	params, perr := ValidateStart(req, root)
	if perr != nil {
		t.Fatalf("合法请求被拒：%v", perr)
	}
	if params.Exe != exe || params.Config != conf || params.Cwd != root {
		t.Fatalf("路径未规范化：%+v", params)
	}
	if params.Env["POCA_DISPLAY_TOOLS"] != "virtual" {
		t.Fatalf("displayMode 应覆盖 POCA_DISPLAY_TOOLS，实际 %q", params.Env["POCA_DISPLAY_TOOLS"])
	}
	if params.Env["POCA_SERVICE_MODE"] != "1" {
		t.Fatal("缺少 POCA_SERVICE_MODE=1")
	}
	if params.Env["POCAREMOTE_ACCOUNT_HOST"] != "1" {
		t.Fatal("白名单环境变量丢失")
	}
}

func TestValidateStartPhysicalDropsDisplayTools(t *testing.T) {
	root, exe, conf := fixture(t)
	req := startRequest(t, exe, conf)
	req.Env = map[string]string{"POCA_DISPLAY_TOOLS": "virtual"}
	req.DisplayMode = "physical"
	params, perr := ValidateStart(req, root)
	if perr != nil {
		t.Fatalf("合法请求被拒：%v", perr)
	}
	if _, exists := params.Env["POCA_DISPLAY_TOOLS"]; exists {
		t.Fatal("物理模式必须清掉 POCA_DISPLAY_TOOLS")
	}

	// displayMode 缺省时也按 physical 处理。
	req.Env = map[string]string{"POCA_DISPLAY_TOOLS": "privacy"}
	req.DisplayMode = ""
	params, perr = ValidateStart(req, root)
	if perr != nil {
		t.Fatalf("缺省 displayMode 被拒：%v", perr)
	}
	if _, exists := params.Env["POCA_DISPLAY_TOOLS"]; exists {
		t.Fatal("缺省 displayMode 必须按物理模式处理")
	}
}

func TestValidateStartAllowsLargeSunshine(t *testing.T) {
	root, exe, conf := fixture(t)
	// Real stripped Sunshine builds are ~110 MB; use a sparse file so the test
	// stays cheap while covering the size guard that previously rejected them.
	file, err := os.OpenFile(exe, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(128 << 20); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	if _, perr := ValidateStart(startRequest(t, exe, conf), root); perr != nil {
		t.Fatalf("128 MB sunshine.exe 被错误拒绝：%+v", perr)
	}
}

func TestValidateStartRejections(t *testing.T) {
	root, exe, conf := fixture(t)
	otherRoot := t.TempDir()
	outsideExe := filepath.Join(otherRoot, "sunshine.exe")
	if err := os.WriteFile(outsideExe, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		mutate func(*Request)
		code   string
	}{
		{"exe outside root", func(r *Request) { r.Exe = outsideExe }, "invalid_exe"},
		{"exe wrong basename", func(r *Request) {
			other := filepath.Join(root, "evil.exe")
			if err := os.WriteFile(other, nil, 0o600); err != nil {
				t.Fatal(err)
			}
			r.Exe = other
		}, "invalid_exe"},
		{"exe relative", func(r *Request) { r.Exe = "sunshine.exe" }, "invalid_exe"},
		{"exe missing file", func(r *Request) { r.Exe = filepath.Join(root, "missing", "sunshine.exe") }, "invalid_exe"},
		{"config relative", func(r *Request) { r.Config = "sunshine.conf" }, "config_invalid"},
		{"config missing", func(r *Request) { r.Config = filepath.Join(t.TempDir(), "nope.conf") }, "config_invalid"},
		{"cwd outside", func(r *Request) { r.Cwd = otherRoot }, "invalid_cwd"},
		{"cwd missing", func(r *Request) { r.Cwd = filepath.Join(root, "nope") }, "invalid_cwd"},
		{"cwd relative", func(r *Request) { r.Cwd = "." }, "invalid_cwd"},
		{"env not allowed", func(r *Request) { r.Env = map[string]string{"PATH": "C:\\evil"} }, "env_not_allowed"},
		{"env newline", func(r *Request) { r.Env = map[string]string{"POCA_SERVICE_MODE": "1\n2"} }, "invalid_env"},
		{"env bad display tools", func(r *Request) { r.Env = map[string]string{"POCA_DISPLAY_TOOLS": "desktop"} }, "invalid_env"},
		{"display mode", func(r *Request) { r.DisplayMode = "secure" }, "invalid_display_mode"},
		{"quote in config", func(r *Request) { r.Config = conf + `"` }, "config_invalid"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := startRequest(t, exe, conf)
			tc.mutate(req)
			if _, perr := ValidateStart(req, root); perr == nil || perr.Code != tc.code {
				t.Fatalf("期望错误码 %q，实际 %+v", tc.code, perr)
			}
		})
	}
}

func TestValidateStartMissingRoot(t *testing.T) {
	_, exe, conf := fixture(t)
	req := startRequest(t, exe, conf)
	if _, perr := ValidateStart(req, "relative-root"); perr == nil || perr.Code != "invalid_install_root" {
		t.Fatalf("相对安装根目录应被拒：%+v", perr)
	}
}
