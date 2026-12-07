package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testToken = "0123456789abcdef0123456789abcdef"

func TestValidate(t *testing.T) {
	installDir := filepath.Join(t.TempDir(), "PocaRemote")
	cases := []struct {
		name    string
		cfg     Config
		wantErr bool
	}{
		{name: "valid", cfg: Config{Port: 47810, Token: testToken}},
		{name: "valid with install dir", cfg: Config{Port: 47810, Token: testToken, InstallDir: installDir}},
		{name: "port too low", cfg: Config{Port: 80, Token: testToken}, wantErr: true},
		{name: "console port", cfg: Config{Port: ConsolePort, Token: testToken}, wantErr: true},
		{name: "sunshine port", cfg: Config{Port: 47989, Token: testToken}, wantErr: true},
		{name: "short token", cfg: Config{Port: 47810, Token: "abc"}, wantErr: true},
		{name: "token with space", cfg: Config{Port: 47810, Token: "0123456789abcde 0123456789abcdef"}, wantErr: true},
		{name: "token with newline", cfg: Config{Port: 47810, Token: "0123456789abcdef\n"}, wantErr: true},
		{name: "relative install dir", cfg: Config{Port: 47810, Token: testToken, InstallDir: filepath.Join("poca", "remote")}, wantErr: true},
		{name: "quoted install dir", cfg: Config{Port: 47810, Token: testToken, InstallDir: filepath.Join(t.TempDir(), `a"b`)}, wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.cfg.Validate()
			if tc.wantErr && err == nil {
				t.Fatalf("期望校验失败，实际通过：%+v", tc.cfg)
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("期望校验通过，实际失败：%v", err)
			}
		})
	}
}

func TestGenerateToken(t *testing.T) {
	first, err := GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	second, err := GenerateToken()
	if err != nil {
		t.Fatalf("GenerateToken: %v", err)
	}
	if len(first) != 32 || len(second) != 32 {
		t.Fatalf("token 长度不符合预期：%d / %d", len(first), len(second))
	}
	if first == second {
		t.Fatalf("两次生成的 token 相同：%s", first)
	}
	if err := (Config{Port: 47810, Token: first}).Validate(); err != nil {
		t.Fatalf("生成的 token 校验失败：%v", err)
	}
}

func TestLoadOrCreateAndRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "PocaRemote", "service.json")
	cfg, created, err := LoadOrCreate(path)
	if err != nil {
		t.Fatalf("LoadOrCreate: %v", err)
	}
	if !created {
		t.Fatal("首次调用应创建配置")
	}
	if cfg.Port != DefaultPort {
		t.Fatalf("默认端口 %d，实际 %d", DefaultPort, cfg.Port)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("配置文件未写入：%v", err)
	}

	again, createdAgain, err := LoadOrCreate(path)
	if err != nil {
		t.Fatalf("二次 LoadOrCreate: %v", err)
	}
	if createdAgain {
		t.Fatal("二次调用不应重新创建")
	}
	if again.Token != cfg.Token {
		t.Fatalf("token 被意外轮换：%s != %s", again.Token, cfg.Token)
	}

	cfg.InstallDir = filepath.Join(t.TempDir(), "Program Files", "PocaRemote")
	if err := Save(path, cfg); err != nil {
		t.Fatalf("Save: %v", err)
	}
	loaded, err := Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.InstallDir != cfg.InstallDir {
		t.Fatalf("installDir 未持久化：%q", loaded.InstallDir)
	}
}

func TestLoadDoesNotOverwriteInvalidConfig(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "service.json")
	bad := `{"port":47800,"token":"` + testToken + `"}`
	if err := os.WriteFile(path, []byte(bad), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := LoadOrCreate(path); err == nil {
		t.Fatal("非法既有配置应返回错误而不是被覆盖")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != bad {
		t.Fatalf("LoadOrCreate 覆盖了既有配置：%s", data)
	}
}

func TestLoadUnknownFieldsToleratedAndCorruptRejected(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "service.json")
	body := `{"port":47811,"token":"` + testToken + `","future":"x"}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load(path)
	if err != nil {
		t.Fatalf("未知字段应被容忍：%v", err)
	}
	if cfg.Port != 47811 {
		t.Fatalf("端口读取错误：%d", cfg.Port)
	}

	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil || !strings.Contains(err.Error(), "解析") {
		t.Fatalf("损坏配置应报解析错误，实际：%v", err)
	}
}

func TestCleanPath(t *testing.T) {
	if _, err := CleanPath(filepath.Join(t.TempDir(), "Program Files", "PocaRemote")); err != nil {
		t.Fatalf("合法路径被拒：%v", err)
	}
	for _, bad := range []string{"", " relative", "C:\\a\"b", "C:\\a\nb", filepath.Join("relative", "path")} {
		if _, err := CleanPath(bad); err == nil {
			t.Fatalf("非法路径被接受：%q", bad)
		}
	}
}
