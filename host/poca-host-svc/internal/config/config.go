// Package config loads the loopback control-plane configuration shared by the
// PocaHostSvc service and its `--console` debug mode.
//
// The file lives in a protected directory so an unelevated user cannot swap the
// token or the port:
//
//	%ProgramData%\PocaRemote\service.json
//	{"port":47810,"token":"<32 hex chars>","installDir":"C:\\Program Files\\PocaRemote"}
//
// `installDir` is an optional additive field written by the install script; the
// service itself always trusts its own executable directory as the protected
// root. Keeping it in the file lets the non-elevated console compute which
// sunshine.exe the service expects.
package config

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	// DefaultPort is the control port assigned by tools/install-host-service.ps1.
	// It deliberately avoids the console port (47800) and the Sunshine /
	// GameStream port range (47984-48010).
	DefaultPort = 47810

	minPort = 1030
	maxPort = 65535

	// ConsolePort is poca-console's HTTP port; the control plane must not use it.
	ConsolePort = 47800

	minTokenBytes  = 16
	maxTokenBytes  = 128
	maxConfigBytes = 64 << 10
)

// Config is the on-disk service.json schema.
type Config struct {
	Port       int    `json:"port"`
	Token      string `json:"token"`
	InstallDir string `json:"installDir,omitempty"`
}

// DataDir returns %ProgramData%\PocaRemote (or a best-effort fallback for
// unusual environments). Tests and the install script pass explicit paths.
func DataDir() string {
	if value := strings.TrimSpace(os.Getenv("ProgramData")); value != "" {
		return filepath.Join(value, "PocaRemote")
	}
	return `C:\ProgramData\PocaRemote`
}

// DefaultPath is %ProgramData%\PocaRemote\service.json.
func DefaultPath() string {
	return filepath.Join(DataDir(), "service.json")
}

// ReservedPort reports whether port collides with the console or Sunshine.
func ReservedPort(port int) bool {
	if port == ConsolePort {
		return true
	}
	return port >= 47984 && port <= 48010
}

// Validate enforces the port/token rules. It never echoes the token.
func (c Config) Validate() error {
	if c.Port < minPort || c.Port > maxPort {
		return fmt.Errorf("port %d 超出范围 %d..%d", c.Port, minPort, maxPort)
	}
	if ReservedPort(c.Port) {
		return fmt.Errorf("port %d 与 PocaRemote 控制台/Sunshine 端口冲突，请换一个端口", c.Port)
	}
	if err := validateToken(c.Token); err != nil {
		return err
	}
	if c.InstallDir != "" {
		if err := validateAbsolutePath("installDir", c.InstallDir); err != nil {
			return err
		}
	}
	return nil
}

func validateToken(token string) error {
	if len(token) < minTokenBytes || len(token) > maxTokenBytes {
		return fmt.Errorf("token 长度需在 %d..%d 之间", minTokenBytes, maxTokenBytes)
	}
	for _, r := range token {
		if r <= 0x20 || r >= 0x7f {
			return errors.New("token 只能包含可打印 ASCII 字符（不含空格）")
		}
	}
	return nil
}

func validateAbsolutePath(name, value string) error {
	if strings.TrimSpace(value) != value || value == "" {
		return fmt.Errorf("%s 不能为空或包含首尾空白", name)
	}
	if strings.ContainsAny(value, "\x00\r\n\"") {
		return fmt.Errorf("%s 包含非法字符", name)
	}
	if !filepath.IsAbs(value) {
		return fmt.Errorf("%s 必须是绝对路径", name)
	}
	return nil
}

// GenerateToken returns a 32-character hex token (16 cryptographic random bytes).
func GenerateToken() (string, error) {
	buf := make([]byte, minTokenBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("生成随机令牌失败：%w", err)
	}
	return hex.EncodeToString(buf), nil
}

// Load reads and validates an existing service.json. Unknown fields are
// ignored so a newer installer can add metadata without breaking an older
// service binary.
func Load(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	if len(data) > maxConfigBytes {
		return Config{}, fmt.Errorf("service.json 超过 %d 字节", maxConfigBytes)
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, fmt.Errorf("解析 service.json 失败：%w", err)
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// LoadOrCreate is the service bootstrap: read service.json, or create a fresh
// one with a random token when it does not exist yet (the install script
// normally creates it first; this keeps a manually started service working).
// It never overwrites an existing but invalid file — that would silently
// rotate the token out from under the daemon.
func LoadOrCreate(path string) (Config, bool, error) {
	cfg, err := Load(path)
	if err == nil {
		return cfg, false, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return Config{}, false, fmt.Errorf("读取 %s 失败（不会覆盖既有配置）：%w", path, err)
	}
	token, err := GenerateToken()
	if err != nil {
		return Config{}, false, err
	}
	cfg = Config{Port: DefaultPort, Token: token}
	if err := Save(path, cfg); err != nil {
		return Config{}, false, err
	}
	return cfg, true, nil
}

// Save atomically writes service.json with owner-only permissions (the
// install script additionally applies an explicit ProgramData ACL).
func Save(path string, cfg Config) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("创建配置目录失败：%w", err)
	}
	body, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	body = append(body, '\n')
	tmp := fmt.Sprintf("%s.tmp-%s", path, strconv.Itoa(os.Getpid()))
	if err := os.WriteFile(tmp, body, 0o600); err != nil {
		return fmt.Errorf("写入配置失败：%w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("替换配置失败：%w", err)
	}
	return nil
}

// CleanPath returns a filepath.Clean'ed absolute path, rejecting quotes and
// control characters that would corrupt a Windows command line.
func CleanPath(value string) (string, error) {
	if value == "" || strings.TrimSpace(value) != value {
		return "", errors.New("路径为空或包含首尾空白")
	}
	if strings.ContainsAny(value, "\x00\r\n\"") {
		return "", errors.New("路径包含非法字符")
	}
	if !filepath.IsAbs(value) {
		return "", errors.New("路径必须是绝对路径")
	}
	return filepath.Clean(value), nil
}
