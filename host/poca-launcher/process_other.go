//go:build !windows

package main

import "errors"

// startConsole has no real implementation outside Windows. The split exists so
// the package can still be vetted and unit-tested on Linux CI runners.
func startConsole(string, []string, string, bool) (int, error) {
	return 0, errors.New("poca-launcher 只支持 Windows：控制台启动脚本依赖 Windows PowerShell 5.1")
}

// notifyMessage is a no-op outside Windows (there is no MessageBox to show).
func notifyMessage(string, string) {}
