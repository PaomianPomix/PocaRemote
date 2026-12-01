//go:build linux || darwin || freebsd || openbsd || netbsd || dragonfly

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func lockAccountState(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, accountOwnerFile), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil, errAgentBusy
		}
		return nil, err
	}
	return f, nil
}

func watchLauncher(context.Context, context.CancelFunc, int) error {
	return errors.New("--launcher-pid is a Windows launcher option")
}
