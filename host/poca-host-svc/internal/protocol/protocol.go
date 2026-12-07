// Package protocol defines the one-line JSON request/response protocol spoken
// over 127.0.0.1 by the protected service, and the strict validation applied
// before anything is launched.
//
// Request:  {"token":"...","cmd":"status"}
//
//	{"token":"...","cmd":"start-sunshine","exe":"...","config":"...","cwd":"...","env":{...},"displayMode":"physical"}
//	{"token":"...","cmd":"stop-sunshine"}
//
// Response: one JSON line, then the connection is closed.
//
// The service never accepts a command line, a file write, a registry
// operation, or an executable outside its protected install root.
package protocol

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Commands understood by the service.
const (
	CmdStatus        = "status"
	CmdStartSunshine = "start-sunshine"
	CmdStopSunshine  = "stop-sunshine"
)

const (
	// MaxRequestBytes caps a single request line (token + small JSON body).
	MaxRequestBytes = 64 << 10
	// MaxEnvValueBytes caps one allowlisted environment value.
	MaxEnvValueBytes = 4 << 10
	// MaxEnvEntries caps the allowlisted environment map.
	MaxEnvEntries = 32
	// MaxExecutableBytes caps the protected sunshine.exe. Current Sunshine
	// builds with the static runtime are ~110 MB after stripping, so the old
	// 64 MB (MaxConfigFileBytes*16) guard made every real start-sunshine request
	// fail with sunshine_missing and silently fell back to the medium-integrity
	// legacy path (which cannot capture/inject the secure desktop).
	MaxExecutableBytes = 512 << 20
	// MaxConfigFileBytes caps the sunshine.conf size the service will hand to
	// Sunshine (a normal config is a few KiB).
	MaxConfigFileBytes = 4 << 20
)

// Display modes accepted from the daemon.
var displayModes = map[string]bool{
	"":         true,
	"physical": true,
	"virtual":  true,
	"privacy":  true,
}

// EnvAllowlist maps case-insensitive environment names the daemon may override
// on top of the user environment block.
var EnvAllowlist = map[string]string{
	"POCAREMOTE_ACCOUNT_HOST": "POCAREMOTE_ACCOUNT_HOST",
	"POCAREMOTE_SESSION_FILE": "POCAREMOTE_SESSION_FILE",
	"POCAREMOTE_AUDIO_POLICY": "POCAREMOTE_AUDIO_POLICY",
	"POCA_DISPLAY_TOOLS":      "POCA_DISPLAY_TOOLS",
	"POCA_SERVICE_MODE":       "POCA_SERVICE_MODE",
}

// Request is the wire request. Fields not relevant to a command must be empty;
// the service rejects unexpected fields to keep the surface minimal.
type Request struct {
	Token       string            `json:"token"`
	Cmd         string            `json:"cmd"`
	Exe         string            `json:"exe,omitempty"`
	Config      string            `json:"config,omitempty"`
	Cwd         string            `json:"cwd,omitempty"`
	Env         map[string]string `json:"env,omitempty"`
	DisplayMode string            `json:"displayMode,omitempty"`
}

// Error is the stable, UI-facing error shape.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// ErrTooLarge is returned by ReadLine when a client sends an over-long line.
var ErrTooLarge = errors.New("请求超过大小上限")

// ReadLine reads exactly one newline-terminated request line and enforces
// MaxRequestBytes. The returned slice excludes the trailing newline.
//
// The control server reads through an io.LimitedReader so a client cannot
// make the service allocate an unbounded buffer by never sending '\n'.
func ReadLine(r *bufio.Reader) ([]byte, error) {
	var line []byte
	for {
		fragment, err := r.ReadSlice('\n')
		line = append(line, fragment...)
		if len(line) > MaxRequestBytes {
			return nil, ErrTooLarge
		}
		if err == nil {
			return bytes.TrimRight(line, "\r\n"), nil
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if errors.Is(err, io.EOF) {
			return nil, io.ErrUnexpectedEOF
		}
		return nil, err
	}
}

// Decode parses one request strictly: unknown fields, trailing data, and a
// missing command are rejected before any side effect.
func Decode(data []byte) (*Request, *Error) {
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return nil, &Error{Code: "empty_request", Message: "请求体为空"}
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var req Request
	if err := decoder.Decode(&req); err != nil {
		return nil, &Error{Code: "invalid_request", Message: "请求不是合法 JSON 或包含未知字段"}
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, &Error{Code: "invalid_request", Message: "请求包含多余内容"}
	}
	if req.Token == "" {
		return nil, &Error{Code: "unauthorized", Message: "缺少令牌"}
	}
	return &req, nil
}

// Params is the validated launch specification produced from a start command.
type Params struct {
	Exe         string
	Config      string
	Cwd         string
	Env         map[string]string
	DisplayMode string
}

// ValidateCommand checks the command name and rejects payload fields that do
// not belong to it.
func ValidateCommand(req *Request) *Error {
	switch req.Cmd {
	case CmdStatus, CmdStopSunshine:
		if req.Exe != "" || req.Config != "" || req.Cwd != "" || len(req.Env) > 0 || req.DisplayMode != "" {
			return &Error{Code: "unexpected_field", Message: "该命令不接受 exe/config/cwd/env/displayMode"}
		}
		return nil
	case CmdStartSunshine:
		return nil
	case "":
		return &Error{Code: "invalid_request", Message: "缺少 cmd"}
	default:
		return &Error{Code: "unknown_command", Message: fmt.Sprintf("未知命令：%s", Sanitize(req.Cmd, 64))}
	}
}

// ValidateStart enforces the protected-root rules from the architecture doc:
//   - exe must be <installRoot>\sunshine.exe (absolute, existing regular file);
//   - cwd must be installRoot or below it and must exist;
//   - config must be an absolute existing regular file;
//   - env only allowlisted names, values printable without NUL/CR/LF;
//   - displayMode physical|virtual|privacy and is authoritative over
//     POCA_DISPLAY_TOOLS.
func ValidateStart(req *Request, installRoot string) (Params, *Error) {
	if strings.TrimSpace(installRoot) == "" || !filepath.IsAbs(installRoot) {
		return Params{}, &Error{Code: "invalid_install_root", Message: "服务未配置受保护安装目录"}
	}
	root, err := filepath.Abs(installRoot)
	if err != nil {
		return Params{}, &Error{Code: "invalid_install_root", Message: "服务未配置受保护安装目录"}
	}
	root = filepath.Clean(root)

	exe, perr := validateProtectedExe(req.Exe, root)
	if perr != nil {
		return Params{}, perr
	}
	if err := validateExistingFile(req.Exe, "sunshine.exe", MaxExecutableBytes); err != nil {
		return Params{}, &Error{Code: "sunshine_missing", Message: fmt.Sprintf("受保护目录中没有可执行的 sunshine.exe：%v", err)}
	}

	configPath, err := validateAbsoluteExistingFile(req.Config, MaxConfigFileBytes, "sunshine.conf")
	if err != nil {
		return Params{}, &Error{Code: "config_invalid", Message: err.Error()}
	}

	cwd, err := filepath.Abs(filepath.Clean(req.Cwd))
	if err != nil || !filepath.IsAbs(req.Cwd) {
		return Params{}, &Error{Code: "invalid_cwd", Message: "cwd 必须是绝对路径"}
	}
	if !pathWithin(root, cwd) {
		return Params{}, &Error{Code: "invalid_cwd", Message: "cwd 必须位于受保护安装目录内"}
	}
	if info, statErr := os.Stat(cwd); statErr != nil || !info.IsDir() {
		return Params{}, &Error{Code: "invalid_cwd", Message: "cwd 不存在或不是目录"}
	}

	env, perr := validateEnv(req.Env)
	if perr != nil {
		return Params{}, perr
	}
	if !displayModes[req.DisplayMode] {
		return Params{}, &Error{Code: "invalid_display_mode", Message: "displayMode 必须是 physical/virtual/privacy"}
	}
	mode := req.DisplayMode
	if mode == "" {
		mode = "physical"
	}
	// displayMode is authoritative: a physical session must not inherit a
	// stale POCA_DISPLAY_TOOLS override from the caller.
	if mode == "physical" {
		delete(env, "POCA_DISPLAY_TOOLS")
	} else {
		env["POCA_DISPLAY_TOOLS"] = mode
	}
	if _, ok := env["POCA_SERVICE_MODE"]; !ok {
		env["POCA_SERVICE_MODE"] = "1"
	}
	return Params{Exe: exe, Config: configPath, Cwd: cwd, Env: env, DisplayMode: mode}, nil
}

func validateProtectedExe(raw, root string) (string, *Error) {
	invalid := &Error{Code: "invalid_exe", Message: "exe 必须是受保护安装目录下的 sunshine.exe"}
	if raw == "" || strings.ContainsAny(raw, "\x00\r\n\"") {
		return "", invalid
	}
	if !filepath.IsAbs(raw) {
		return "", invalid
	}
	exe := filepath.Clean(raw)
	if !strings.EqualFold(filepath.Base(exe), "sunshine.exe") {
		return "", invalid
	}
	if !strings.EqualFold(filepath.Dir(exe), root) {
		return "", invalid
	}
	return exe, nil
}

func validateExistingFile(raw, label string, maxBytes int64) error {
	if strings.ContainsAny(raw, "\x00\r\n\"") {
		return fmt.Errorf("%s 路径包含非法字符", label)
	}
	info, err := os.Stat(raw)
	if err != nil {
		return fmt.Errorf("%s 不存在：%w", label, err)
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s 不是普通文件", label)
	}
	if info.Size() > maxBytes {
		return fmt.Errorf("%s 文件过大（%d 字节）", label, info.Size())
	}
	return nil
}

func validateAbsoluteExistingFile(raw string, maxBytes int64, label string) (string, error) {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return "", fmt.Errorf("%s 路径为空或包含首尾空白", label)
	}
	if strings.ContainsAny(raw, "\x00\r\n\"") {
		return "", fmt.Errorf("%s 路径包含非法字符", label)
	}
	if !filepath.IsAbs(raw) {
		return "", fmt.Errorf("%s 必须是绝对路径", label)
	}
	clean := filepath.Clean(raw)
	if err := validateExistingFile(clean, label, maxBytes); err != nil {
		return "", err
	}
	return clean, nil
}

func pathWithin(root, child string) bool {
	rel, err := filepath.Rel(root, child)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func validateEnv(input map[string]string) (map[string]string, *Error) {
	out := make(map[string]string, len(input)+1)
	if len(input) > MaxEnvEntries {
		return nil, &Error{Code: "invalid_env", Message: "env 条目过多"}
	}
	seen := make(map[string]string, len(input))
	for name, value := range input {
		canonical, ok := EnvAllowlist[strings.ToUpper(name)]
		if !ok {
			return nil, &Error{Code: "env_not_allowed", Message: fmt.Sprintf("env 键不在白名单：%s", Sanitize(name, 64))}
		}
		if previous, dup := seen[canonical]; dup && previous != name {
			return nil, &Error{Code: "invalid_env", Message: "env 键重复（大小写不同）"}
		}
		seen[canonical] = name
		if len(value) > MaxEnvValueBytes {
			return nil, &Error{Code: "invalid_env", Message: fmt.Sprintf("env.%s 值过长", canonical)}
		}
		if strings.ContainsAny(value, "\x00\r\n") {
			return nil, &Error{Code: "invalid_env", Message: fmt.Sprintf("env.%s 值包含 NUL/换行", canonical)}
		}
		if canonical == "POCA_DISPLAY_TOOLS" && value != "virtual" && value != "privacy" && value != "physical" {
			return nil, &Error{Code: "invalid_env", Message: "env.POCA_DISPLAY_TOOLS 必须是 physical/virtual/privacy"}
		}
		out[canonical] = value
	}
	return out, nil
}

// Sanitize trims untrusted text for inclusion in an error message.
func Sanitize(text string, max int) string {
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > max {
		text = text[:max] + "…"
	}
	return text
}
