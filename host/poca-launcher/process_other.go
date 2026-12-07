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

// runElevatedServiceAction is only meaningful on Windows; keep the package
// cross-compilable for Linux CI.
func runElevatedServiceAction(string, bool) (int, error) {
	return exitFailure, errors.New("poca-launcher 的受保护服务安装/卸载只支持 Windows")
}

// runElevatedFirewallAction is only meaningful on Windows; keep the package
// cross-compilable for Linux CI.
func runElevatedFirewallAction(string, bool) (int, error) {
	return exitFailure, errors.New("poca-launcher 的局域网直连防火墙规则只支持 Windows")
}
