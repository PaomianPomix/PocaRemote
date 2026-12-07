//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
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
	user32          = syscall.NewLazyDLL("user32.dll")
	procMessageBoxW = user32.NewProc("MessageBoxW")
)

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
