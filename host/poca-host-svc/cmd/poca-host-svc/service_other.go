//go:build !windows

package main

import (
	"fmt"
	"os"
)

func runServiceMode() int {
	fmt.Fprintln(os.Stderr, "PocaHostSvc 的 Windows 服务模式只支持 Windows；请用 --console 自测协议")
	return 2
}
