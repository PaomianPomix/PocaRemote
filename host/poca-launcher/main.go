// Command poca-launcher is the silent GUI entry point of the PocaRemote host
// console on Windows. It replaces the old "shortcut points at powershell.exe"
// entry: the binary uses the GUI subsystem (-H windowsgui), so it never owns a
// console window, and it starts poca-console/start-console.ps1 with
// CREATE_NO_WINDOW so the Windows PowerShell 5.1 host has no console either.
//
// Usage:
//
//	poca-launcher.exe --open        start/activate the console (default); the
//	                                script may raise one UAC prompt when high
//	                                integrity is needed for protected games
//	poca-launcher.exe --autostart   logon autostart: adds -NoElevate, no UAC
//	poca-launcher.exe --stop        stop console/tray/window: adds
//	                                -NoElevate -Stop, no UAC
//	poca-launcher.exe --install-service
//	                                raise one UAC prompt and run the protected
//	                                service installer (installer component path)
//	poca-launcher.exe --uninstall-service
//	                                raise one UAC prompt and uninstall the
//	                                protected service (uninstaller path)
//	poca-launcher.exe --allow-lan   raise one UAC prompt and add the inbound
//	                                firewall rules used by LAN direct streaming
//	poca-launcher.exe --deny-lan    raise one UAC prompt and remove those rules
//	                                again (uninstaller path)
//
// Standard library only: no third-party dependencies.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	// createNoWindow is CreateProcess's CREATE_NO_WINDOW flag: the console
	// application still runs, but Windows does not create a console window (and
	// no visible conhost window) for it.
	createNoWindow = 0x08000000

	exitOK          = 0
	exitFailure     = 1 // bad arguments, missing powershell.exe, start failure
	exitMissingFile = 2 // start-console.ps1 not found (incomplete install)
)

const windowTitle = "PocaRemote 启动器"

const usageText = `PocaRemote 静默启动器

用法：
  poca-launcher.exe --open       启动或激活控制台（默认；需要高完整性时会请求一次 UAC）
  poca-launcher.exe --autostart  登录自启（普通权限，不请求 UAC）
  poca-launcher.exe --stop       停止控制台、托盘与主界面窗口（不请求 UAC）
  poca-launcher.exe --install-service    请求一次 UAC 并安装/启动受保护服务
  poca-launcher.exe --uninstall-service  请求一次 UAC 并卸载受保护服务
  poca-launcher.exe --allow-lan          请求一次 UAC 并放行局域网直连（防火墙入站规则）
  poca-launcher.exe --deny-lan           请求一次 UAC 并撤销局域网直连的防火墙规则
`

type launchMode int

const (
	modeOpen launchMode = iota
	modeAutostart
	modeStop
	modeInstallService
	modeUninstallService
	modeAllowLAN
	modeDenyLAN
)

func (m launchMode) String() string {
	switch m {
	case modeAutostart:
		return "autostart"
	case modeStop:
		return "stop"
	case modeInstallService:
		return "install-service"
	case modeUninstallService:
		return "uninstall-service"
	case modeAllowLAN:
		return "allow-lan"
	case modeDenyLAN:
		return "deny-lan"
	default:
		return "open"
	}
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(argv []string) int {
	log := newLauncherLog()

	mode, err := parseMode(argv)
	if err != nil {
		log.printf("error", "参数错误：%v", err)
		text := usageText
		if !errors.Is(err, flag.ErrHelp) {
			text = fmt.Sprintf("%v\n\n%s", err, usageText)
		}
		notifyMessage(windowTitle, text)
		return exitFailure
	}

	exePath, err := os.Executable()
	if err != nil {
		log.printf("error", "无法定位启动器自身路径：%v", err)
		notifyMessage(windowTitle, fmt.Sprintf("无法定位 poca-launcher.exe 自身路径：\n%v", err))
		return exitFailure
	}

	// 安装/卸载受保护服务必须由安装程序显式触发：这里只负责请求一次 UAC、
	// 等待 elevated PowerShell 完成，并把退出码原样返回给 NSIS（1223=用户取消）。
	if mode == modeInstallService || mode == modeUninstallService {
		code, err := runElevatedServiceAction(exePath, mode == modeUninstallService)
		if err != nil {
			log.printf("error", "受保护服务操作失败（mode=%s）：%v", mode, err)
		}
		log.printf("info", "mode=%s exit=%d", mode, code)
		return code
	}

	// 局域网直连的防火墙规则同样由安装程序显式触发：一次 UAC，等 elevated
	// PowerShell 写完/删完规则，再把退出码原样交给 NSIS（1223=用户取消）。
	if mode == modeAllowLAN || mode == modeDenyLAN {
		code, err := runElevatedFirewallAction(exePath, mode == modeDenyLAN)
		if err != nil {
			log.printf("error", "局域网直连防火墙操作失败（mode=%s）：%v", mode, err)
		}
		log.printf("info", "mode=%s exit=%d", mode, code)
		return code
	}

	scriptPath := scriptPathFor(exePath)
	if info, statErr := os.Stat(scriptPath); statErr != nil || info.IsDir() {
		log.printf("error", "找不到控制台启动脚本：%s", scriptPath)
		// 登录自启失败不弹窗（用户不在键盘前，弹窗只会卡在登录后不久）；
		// 交互启动/停止则明确告诉用户安装不完整。
		if mode != modeAutostart {
			notifyMessage(windowTitle, fmt.Sprintf(
				"找不到控制台启动脚本：\n%s\n\nPocaRemote 被控端可能没有完整安装，请重新安装后再试。", scriptPath))
		}
		return exitMissingFile
	}

	powershell, err := powershellPath()
	if err != nil {
		log.printf("error", "%v", err)
		if mode != modeAutostart {
			notifyMessage(windowTitle, err.Error())
		}
		return exitFailure
	}

	log.printf("info", "mode=%s powershell=%q script=%q", mode, powershell, scriptPath)
	// --stop 必须同步等待：安装包升级/卸载要先确认控制台已下线，再覆盖安装目录里的文件。
	// --open/--autostart 只负责拉起，立即返回，不阻塞资源管理器或登录流程。
	code, err := startConsole(powershell, scriptArgs(mode, scriptPath), childLogPath(), mode == modeStop)
	if err != nil {
		log.printf("error", "启动控制台失败（mode=%s）：%v", mode, err)
		if mode != modeAutostart {
			notifyMessage(windowTitle, fmt.Sprintf("启动 PocaRemote 控制台失败：\n%v", err))
		}
		return exitFailure
	}
	if mode == modeStop && code != 0 {
		log.printf("warn", "停止控制台返回退出码 %d", code)
		return code
	}
	return exitOK
}

// parseMode maps the command line to exactly one launch mode. No flags means
// the historical interactive behavior (--open).
func parseMode(argv []string) (launchMode, error) {
	flags := flag.NewFlagSet("poca-launcher", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.Usage = func() {}

	openFlag := flags.Bool("open", false, "启动或激活控制台（默认）")
	autostartFlag := flags.Bool("autostart", false, "登录自启，不请求 UAC")
	stopFlag := flags.Bool("stop", false, "停止控制台，不请求 UAC")
	installServiceFlag := flags.Bool("install-service", false, "请求 UAC 安装受保护服务")
	uninstallServiceFlag := flags.Bool("uninstall-service", false, "请求 UAC 卸载受保护服务")
	allowLANFlag := flags.Bool("allow-lan", false, "请求 UAC 放行局域网直连（防火墙入站规则）")
	denyLANFlag := flags.Bool("deny-lan", false, "请求 UAC 撤销局域网直连的防火墙入站规则")
	if err := flags.Parse(argv); err != nil {
		return modeOpen, err
	}
	if flags.NArg() > 0 {
		return modeOpen, fmt.Errorf("不支持的位置参数：%s", strings.Join(flags.Args(), " "))
	}

	selected := 0
	for _, on := range []bool{*openFlag, *autostartFlag, *stopFlag, *installServiceFlag, *uninstallServiceFlag, *allowLANFlag, *denyLANFlag} {
		if on {
			selected++
		}
	}
	switch {
	case selected > 1:
		return modeOpen, errors.New("--open、--autostart、--stop、--install-service、--uninstall-service、--allow-lan、--deny-lan 只能选一个")
	case *stopFlag:
		return modeStop, nil
	case *autostartFlag:
		return modeAutostart, nil
	case *installServiceFlag:
		return modeInstallService, nil
	case *uninstallServiceFlag:
		return modeUninstallService, nil
	case *allowLANFlag:
		return modeAllowLAN, nil
	case *denyLANFlag:
		return modeDenyLAN, nil
	default:
		// 无参数或只给 --open：交互启动。
		return modeOpen, nil
	}
}

// scriptPathFor resolves the console script relative to the launcher executable:
// the launcher lives in the install root, next to the poca-console directory.
func scriptPathFor(exePath string) string {
	return filepath.Join(filepath.Dir(exePath), "poca-console", "start-console.ps1")
}

// serviceScriptPathFor resolves the protected-service installer/uninstaller,
// which is staged under <install>\tools by build-host-package.ps1.
func serviceScriptPathFor(exePath string) string {
	return filepath.Join(filepath.Dir(exePath), "tools", "install-host-service.ps1")
}

// firewallScriptPathFor resolves the LAN firewall helper, staged in the same
// <install>\tools directory as the protected-service installer.
func firewallScriptPathFor(exePath string) string {
	return filepath.Join(filepath.Dir(exePath), "tools", "host-firewall.ps1")
}

// scriptArgs builds the Windows PowerShell 5.1 command line passed to
// start-console.ps1. Everything after "-File <script>" is bound to the script's
// parameters, so -NoElevate/-Stop must come last.
func scriptArgs(mode launchMode, scriptPath string) []string {
	// -WindowStyle Hidden 是双保险：真正的「无窗口」由 CREATE_NO_WINDOW 保证；
	// 若有人手工用 powershell.exe 跑同一条命令行，也不会弹出控制台窗口。
	args := []string{
		"-NoProfile",
		"-ExecutionPolicy", "Bypass",
		"-WindowStyle", "Hidden",
		"-File", scriptPath,
	}
	switch mode {
	case modeAutostart:
		args = append(args, "-NoElevate")
	case modeStop:
		args = append(args, "-NoElevate", "-Stop")
	}
	return args
}

// powershellPath returns Windows PowerShell 5.1. The console's tray script and
// start-console.ps1 require 5.1, so pwsh.exe (PowerShell 7) is not an option.
func powershellPath() (string, error) {
	root := os.Getenv("SystemRoot")
	if root == "" {
		root = os.Getenv("WINDIR")
	}
	if root == "" {
		root = `C:\Windows`
	}
	candidate := filepath.Join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
	if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
		return candidate, nil
	}
	if found, err := exec.LookPath("powershell.exe"); err == nil {
		return found, nil
	}
	return "", errors.New("未找到 Windows PowerShell 5.1（powershell.exe）；PocaRemote 控制台依赖它启动托盘与守护进程")
}

// sanitizedEnv removes PowerShell 7 module paths from the child environment:
// Windows PowerShell 5.1 would otherwise inherit PS7 modules from a PS7 parent
// shell and fail to load CimCmdlets in the tray. Explorer-launched processes do
// not carry these variables, so this only matters for manual starts from PS7.
func sanitizedEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name, _, found := strings.Cut(entry, "=")
		if found && (strings.EqualFold(name, "PSModulePath") || strings.EqualFold(name, "PSHOME")) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

// consoleDataDir mirrors start-console.ps1's default data directory so the
// launcher's diagnostics sit next to daemon.log/tray.log.
func consoleDataDir() string {
	if base := os.Getenv("LOCALAPPDATA"); base != "" {
		return filepath.Join(base, "PocaRemote", "Console")
	}
	if dir, err := os.UserConfigDir(); err == nil {
		return filepath.Join(dir, "PocaRemote", "Console")
	}
	return filepath.Join(os.TempDir(), "PocaRemote-Console")
}

func childLogPath() string {
	return filepath.Join(consoleDataDir(), "launcher-child.log")
}

// launcherLog is a tiny append-only diagnostic log (best effort: a launcher with
// no window must not fail just because it cannot write a log).
type launcherLog struct {
	path string
}

func newLauncherLog() *launcherLog {
	dir := consoleDataDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return &launcherLog{}
	}
	return &launcherLog{path: filepath.Join(dir, "launcher.log")}
}

func (l *launcherLog) printf(level, format string, args ...any) {
	if l == nil || l.path == "" {
		return
	}
	const maxSize = 256 << 10
	if info, err := os.Stat(l.path); err == nil && info.Size() > maxSize {
		_ = os.Remove(l.path)
	}
	file, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer file.Close()
	fmt.Fprintf(file, "%s [%s] %s\n", time.Now().Format("2006-01-02 15:04:05"), level, fmt.Sprintf(format, args...))
}
