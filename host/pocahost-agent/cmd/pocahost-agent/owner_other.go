//go:build !windows && !linux && !darwin && !freebsd && !openbsd && !netbsd && !dragonfly

package main

import (
	"context"
	"errors"
	"os"
)

// Fail closed for account mode rather than running two writers on an unsupported OS.
func lockAccountState(string) (*os.File, error) {
	return nil, errors.New("account ownership lock unsupported on this OS")
}
func watchLauncher(context.Context, context.CancelFunc, int) error {
	return errors.New("launcher monitoring unsupported on this OS")
}
