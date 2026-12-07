//go:build !windows

package sunshine

// ActiveConsoleSessionID reports "no session" on non-Windows builds; the
// service itself is Windows-only but the packages must compile everywhere so
// `go test ./...` can run in any CI job.
func ActiveConsoleSessionID() uint32 { return InvalidSessionID }

type unsupportedLauncher struct{}

// NewSystemLauncher is unavailable outside Windows.
func NewSystemLauncher() Launcher { return unsupportedLauncher{} }

func (unsupportedLauncher) Start(LaunchSpec) (Process, error) {
	return nil, &LaunchError{Code: "unsupported_platform", Message: "PocaHostSvc 的 SYSTEM 启动仅支持 Windows"}
}
