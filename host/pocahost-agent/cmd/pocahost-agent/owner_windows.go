package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// No sharing: the handle is held until the last grant cleanup has completed.
// Keep the empty file; unlinking/recreating a lock can split ownership.
func lockAccountState(dir string) (*os.File, error) {
	name := filepath.Join(dir, accountOwnerFile)
	p, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_ALWAYS, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return nil, errAgentBusy
	}
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), name), nil
}

// Waiting on an actual process handle (not a periodically looked up PID)
// catches a closed PowerShell window even when finally blocks never ran.
func watchLauncher(ctx context.Context, stop context.CancelFunc, pid int) error {
	if pid <= 0 || pid != os.Getppid() {
		return fmt.Errorf("specified launcher is not the spawning process")
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return fmt.Errorf("open launcher: %w", err)
	}
	var parent, child, exited, kernel, user windows.Filetime
	err = windows.GetProcessTimes(h, &parent, &exited, &kernel, &user)
	if err == nil {
		err = windows.GetProcessTimes(windows.CurrentProcess(), &child, &exited, &kernel, &user)
	}
	state, waitErr := windows.WaitForSingleObject(h, 0)
	if err != nil || waitErr != nil || state != uint32(windows.WAIT_TIMEOUT) || parent.Nanoseconds() > child.Nanoseconds() {
		windows.CloseHandle(h)
		return fmt.Errorf("launcher already exited or could not be verified")
	}
	go func() {
		defer windows.CloseHandle(h)
		for ctx.Err() == nil {
			state, err := windows.WaitForSingleObject(h, 250)
			if err != nil || state != uint32(windows.WAIT_TIMEOUT) {
				stop()
				return
			}
		}
	}()
	return nil
}
