//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

// startConsole starts Windows PowerShell with CREATE_NO_WINDOW so the child has
// no console window at all (not merely a hidden one). When wait is true it
// blocks until the child exits and returns its exit code (used by --stop, where
// the installer's upgrade/uninstall path must know the console is down before
// overwriting files).
func startConsole(powershellPath string, args []string, childLogPath string, wait bool) (int, error) {
	cmd := exec.Command(powershellPath, args...)
	cmd.Env = sanitizedEnv(os.Environ())
	// CREATE_NO_WINDOW guarantees no console/conhost window; HideWindow only sets
	// STARTUPINFO wShowWindow (harmless belt-and-braces).
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
	}
	if file, err := openChildLog(childLogPath); err == nil {
		defer file.Close()
		cmd.Stdout = file
		cmd.Stderr = file
	}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	if !wait {
		// --open/--autostart must return immediately: the non-elevated child
		// re-launches the elevated copy via UAC and its lifetime is unrelated.
		_ = cmd.Process.Release()
		return 0, nil
	}
	if err := cmd.Wait(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode(), nil
		}
		return 0, err
	}
	return 0, nil
}

// openChildLog advertises one child-output log file, truncated when it grows too
// large, so failures of the hidden PowerShell run are still diagnosable.
func openChildLog(path string) (*os.File, error) {
	if path == "" {
		return nil, errors.New("empty child log path")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	const maxSize = 256 << 10
	if info, err := os.Stat(path); err == nil && info.Size() > maxSize {
		_ = os.Remove(path)
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	fmt.Fprintf(file, "\n=== %s poca-launcher 启动控制台 ===\n", time.Now().Format("2006-01-02 15:04:05"))
	return file, nil
}

var (
	user32               = syscall.NewLazyDLL("user32.dll")
	shell32              = syscall.NewLazyDLL("shell32.dll")
	kernel32             = syscall.NewLazyDLL("kernel32.dll")
	procMessageBoxW      = user32.NewProc("MessageBoxW")
	procShellExecuteExW  = shell32.NewProc("ShellExecuteExW")
	procWaitForSingleObj = kernel32.NewProc("WaitForSingleObject")
	procGetExitCode      = kernel32.NewProc("GetExitCodeProcess")
	procCloseHandle      = kernel32.NewProc("CloseHandle")
)

const (
	seeMaskNoCloseProcess = 0x00000040
	seeMaskNoAsync        = 0x00000100
	swHide                = 0
	infinite              = 0xFFFFFFFF
	waitObject0           = 0
	errorCancelled        = 1223
)

// shellExecuteInfo mirrors SHELLEXECUTEINFOW. Only the fields needed by the
// launcher are declared; cbSize must be filled with unsafe.Sizeof.
type shellExecuteInfo struct {
	cbSize       uint32
	fMask        uint32
	hwnd         uintptr
	lpVerb       *uint16
	lpFile       *uint16
	lpParameters *uint16
	lpDirectory  *uint16
	nShow        int32
	hInstApp     uintptr
	lpIDList     uintptr
	lpClass      *uint16
	hkeyClass    uintptr
	dwHotKey     uint32
	hIcon        uintptr
	hProcess     syscall.Handle
}

// runElevatedServiceAction asks Windows for one UAC elevation and runs the
// protected-service install/uninstall script hidden. It returns the script's
// exit code, or errorCancelled (1223) when the user declines UAC. The NSIS
// installer uses that code to show a clear message instead of a manual command.
func runElevatedServiceAction(exePath string, uninstall bool) (int, error) {
	params := fmt.Sprintf(
		"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File %s -SourceDir %s",
		quoteWindowsArg(serviceScriptPathFor(exePath)),
		quoteWindowsArg(filepath.Dir(exePath)),
	)
	if uninstall {
		params += " -Uninstall"
	}
	return runElevatedScript(serviceScriptPathFor(exePath), filepath.Dir(exePath), params)
}

// runElevatedFirewallAction adds (or removes) the inbound firewall rules that
// make LAN direct streaming possible. It follows the same one-UAC contract as
// the service action: NSIS turns 1223 into a clear "cancelled" message and a
// firewall failure never aborts the surrounding install.
func runElevatedFirewallAction(exePath string, remove bool) (int, error) {
	installDir := filepath.Dir(exePath)
	action := "-Install"
	if remove {
		// -Remove 与 -Install 互斥；撤销时不需要传路径（按显示名前缀全删）。
		action = "-Remove"
	}
	if remove {
		params := fmt.Sprintf(
			"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File %s %s",
			quoteWindowsArg(firewallScriptPathFor(exePath)),
			action,
		)
		return runElevatedScript(firewallScriptPathFor(exePath), installDir, params)
	}
	params := fmt.Sprintf(
		"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File %s %s -SunshinePath %s -AgentPath %s",
		quoteWindowsArg(firewallScriptPathFor(exePath)),
		action,
		quoteWindowsArg(filepath.Join(installDir, "sunshine.exe")),
		quoteWindowsArg(filepath.Join(installDir, "pocahost-agent.exe")),
	)
	return runElevatedScript(firewallScriptPathFor(exePath), installDir, params)
}

// runElevatedScript runs one PowerShell script hidden after a single UAC
// elevation and returns its exit code (errorCancelled when the user declines).
func runElevatedScript(script, workDir, params string) (int, error) {
	if info, err := os.Stat(script); err != nil || info.IsDir() {
		return exitMissingFile, fmt.Errorf("找不到脚本：%s", script)
	}
	powershell, err := powershellPath()
	if err != nil {
		return exitFailure, err
	}

	verbPtr, err := syscall.UTF16PtrFromString("runas")
	if err != nil {
		return exitFailure, err
	}
	filePtr, err := syscall.UTF16PtrFromString(powershell)
	if err != nil {
		return exitFailure, err
	}
	paramsPtr, err := syscall.UTF16PtrFromString(params)
	if err != nil {
		return exitFailure, err
	}
	dirPtr, err := syscall.UTF16PtrFromString(workDir)
	if err != nil {
		return exitFailure, err
	}

	info := shellExecuteInfo{
		fMask:        seeMaskNoCloseProcess | seeMaskNoAsync,
		lpVerb:       verbPtr,
		lpFile:       filePtr,
		lpParameters: paramsPtr,
		lpDirectory:  dirPtr,
		nShow:        swHide,
	}
	info.cbSize = uint32(unsafe.Sizeof(info))

	ok, _, callErr := procShellExecuteExW.Call(uintptr(unsafe.Pointer(&info)))
	if ok == 0 {
		if errno, isErrno := callErr.(syscall.Errno); isErrno && errno == errorCancelled {
			return errorCancelled, nil
		}
		return exitFailure, fmt.Errorf("ShellExecuteEx(runas) 失败：%w", callErr)
	}
	if info.hProcess == 0 {
		return exitFailure, errors.New("ShellExecuteEx 未返回进程句柄")
	}
	defer procCloseHandle.Call(uintptr(info.hProcess))

	waitResult, _, waitErr := procWaitForSingleObj.Call(uintptr(info.hProcess), infinite)
	if waitResult != waitObject0 {
		return exitFailure, fmt.Errorf("等待提权脚本退出失败：%w", waitErr)
	}
	var code uint32
	ok, _, codeErr := procGetExitCode.Call(uintptr(info.hProcess), uintptr(unsafe.Pointer(&code)))
	if ok == 0 {
		return exitFailure, fmt.Errorf("读取提权脚本退出码失败：%w", codeErr)
	}
	return int(code), nil
}

// quoteWindowsArg quotes a single command-line argument for PowerShell's
// -File/-SourceDir parameters.
func quoteWindowsArg(arg string) string {
	if arg == "" {
		return `""`
	}
	if !strings.ContainsAny(arg, " \t\"") {
		return arg
	}
	var builder strings.Builder
	builder.WriteByte('"')
	for i := 0; i < len(arg); i++ {
		if arg[i] == '"' {
			builder.WriteString(`\"`)
			continue
		}
		builder.WriteByte(arg[i])
	}
	builder.WriteByte('"')
	return builder.String()
}

const (
	mbOK            = 0x00000000
	mbIconError     = 0x00000010
	mbTopMost       = 0x00040000
	mbSetForeground = 0x00010000
)

// notifyMessage shows a native MessageBox. A GUI-subsystem launcher has no
// console, so this is the only way to explain an incomplete install to someone
// who just double-clicked a shortcut.
func notifyMessage(title, text string) {
	if err := user32.Load(); err != nil {
		return
	}
	titlePtr, err := syscall.UTF16PtrFromString(title)
	if err != nil {
		return
	}
	textPtr, err := syscall.UTF16PtrFromString(text)
	if err != nil {
		return
	}
	_, _, _ = procMessageBoxW.Call(
		0,
		uintptr(unsafe.Pointer(textPtr)),
		uintptr(unsafe.Pointer(titlePtr)),
		uintptr(mbOK|mbIconError|mbTopMost|mbSetForeground),
	)
}
