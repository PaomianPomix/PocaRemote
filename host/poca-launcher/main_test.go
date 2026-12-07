package main

import (
	"errors"
	"flag"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestParseMode(t *testing.T) {
	cases := []struct {
		name string
		argv []string
		want launchMode
	}{
		{name: "无参数按交互启动", argv: nil, want: modeOpen},
		{name: "显式 --open", argv: []string{"--open"}, want: modeOpen},
		{name: "--autostart", argv: []string{"--autostart"}, want: modeAutostart},
		{name: "--stop", argv: []string{"--stop"}, want: modeStop},
		{name: "--install-service", argv: []string{"--install-service"}, want: modeInstallService},
		{name: "--uninstall-service", argv: []string{"--uninstall-service"}, want: modeUninstallService},
		{name: "--allow-lan", argv: []string{"--allow-lan"}, want: modeAllowLAN},
		{name: "--deny-lan", argv: []string{"--deny-lan"}, want: modeDenyLAN},
		{name: "单横线同样接受", argv: []string{"-stop"}, want: modeStop},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseMode(tc.argv)
			if err != nil {
				t.Fatalf("parseMode(%v) 返回错误：%v", tc.argv, err)
			}
			if got != tc.want {
				t.Fatalf("parseMode(%v) = %v，期望 %v", tc.argv, got, tc.want)
			}
		})
	}
}

func TestParseModeRejects(t *testing.T) {
	cases := [][]string{
		{"--open", "--stop"},
		{"--open", "--autostart"},
		{"--autostart", "--stop"},
		{"--open", "--autostart", "--stop"},
		{"--install-service", "--uninstall-service"},
		{"--install-service", "--stop"},
		{"--allow-lan", "--deny-lan"},
		{"--allow-lan", "--install-service"},
		{"--deny-lan", "--stop"},
		{"--bogus"},
		{"unexpected-positional"},
	}
	for _, argv := range cases {
		if _, err := parseMode(argv); err == nil {
			t.Fatalf("parseMode(%v) 应该返回错误", argv)
		}
	}
}

func TestParseModeHelp(t *testing.T) {
	_, err := parseMode([]string{"-h"})
	if !errors.Is(err, flag.ErrHelp) {
		t.Fatalf("-h 应返回 flag.ErrHelp，实际：%v", err)
	}
}

func TestScriptArgs(t *testing.T) {
	script := filepath.Join("stage", "poca-console", "start-console.ps1")

	openArgs := scriptArgs(modeOpen, script)
	wantOpen := []string{
		"-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script,
	}
	if !slices.Equal(openArgs, wantOpen) {
		t.Fatalf("--open 参数 = %v，期望 %v", openArgs, wantOpen)
	}

	autostartArgs := scriptArgs(modeAutostart, script)
	if !slices.Contains(autostartArgs, "-NoElevate") {
		t.Fatalf("--autostart 必须带 -NoElevate：%v", autostartArgs)
	}
	if slices.Contains(autostartArgs, "-Stop") {
		t.Fatalf("--autostart 不应带 -Stop：%v", autostartArgs)
	}

	stopArgs := scriptArgs(modeStop, script)
	for _, wanted := range []string{"-NoElevate", "-Stop"} {
		if !slices.Contains(stopArgs, wanted) {
			t.Fatalf("--stop 必须带 %s：%v", wanted, stopArgs)
		}
	}
	// -File 之后才是脚本参数：-NoElevate/-Stop 必须在脚本路径之后。
	fileIndex := slices.Index(stopArgs, "-File")
	scriptIndex := slices.Index(stopArgs, script)
	if fileIndex < 0 || scriptIndex != fileIndex+1 {
		t.Fatalf("-File 后应紧跟脚本路径：%v", stopArgs)
	}
	for i, arg := range stopArgs {
		if (arg == "-NoElevate" || arg == "-Stop") && i < scriptIndex {
			t.Fatalf("脚本开关 %s 出现在 -File 之前，会被 powershell.exe 当作宿主参数：%v", arg, stopArgs)
		}
	}
}

func TestScriptPathFor(t *testing.T) {
	exe := filepath.Join("install root", "poca-launcher.exe")
	got := scriptPathFor(exe)
	want := filepath.Join("install root", "poca-console", "start-console.ps1")
	if got != want {
		t.Fatalf("scriptPathFor(%q) = %q，期望 %q", exe, got, want)
	}
}

func TestServiceScriptPathFor(t *testing.T) {
	exe := filepath.Join("install root", "poca-launcher.exe")
	got := serviceScriptPathFor(exe)
	want := filepath.Join("install root", "tools", "install-host-service.ps1")
	if got != want {
		t.Fatalf("serviceScriptPathFor(%q) = %q，期望 %q", exe, got, want)
	}
}

func TestFirewallScriptPathFor(t *testing.T) {
	exe := filepath.Join("install root", "poca-launcher.exe")
	got := firewallScriptPathFor(exe)
	want := filepath.Join("install root", "tools", "host-firewall.ps1")
	if got != want {
		t.Fatalf("firewallScriptPathFor(%q) = %q，期望 %q", exe, got, want)
	}
}

func TestSanitizedEnv(t *testing.T) {
	input := []string{
		"Path=C:\\Windows",
		"PSModulePath=C:\\Program Files\\PowerShell\\7\\Modules",
		"pshome=C:\\Program Files\\PowerShell\\7",
		"TEMP=C:\\Temp",
	}
	got := sanitizedEnv(input)
	want := []string{"Path=C:\\Windows", "TEMP=C:\\Temp"}
	if !slices.Equal(got, want) {
		t.Fatalf("sanitizedEnv() = %v，期望 %v", got, want)
	}
	for _, entry := range got {
		if strings.HasPrefix(strings.ToLower(entry), "psmodulepath=") || strings.HasPrefix(strings.ToLower(entry), "pshome=") {
			t.Fatalf("环境里仍有 PowerShell 7 变量：%v", got)
		}
	}
}
