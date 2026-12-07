//go:build windows

package sunshine

import (
	"errors"
	"fmt"
	"runtime"
	"sort"
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// ActiveConsoleSessionID returns the console session that owns the physical
// console, or InvalidSessionID when nobody is logged on.
func ActiveConsoleSessionID() uint32 {
	return windows.WTSGetActiveConsoleSessionId()
}

type systemLauncher struct{}

// NewSystemLauncher launches Sunshine as SYSTEM inside the active console
// session (winsta0\default). It only works when the caller is the LocalSystem
// service: WTSQueryUserToken and CreateProcessAsUser need SYSTEM privileges.
func NewSystemLauncher() Launcher { return &systemLauncher{} }

func (l *systemLauncher) Start(spec LaunchSpec) (Process, error) {
	if spec.SessionID == InvalidSessionID {
		return nil, &LaunchError{
			Code:    "no_active_session",
			Message: "当前没有活动控制台会话（用户未登录或会话已断开），无法以 SYSTEM 在用户桌面启动 Sunshine",
		}
	}

	// 1) User environment: SYSTEM must still see the user's %LOCALAPPDATA%,
	// %TEMP%, etc. so Sunshine writes its config/log/cert where the daemon
	// expects them. WTSQueryUserToken requires SeTcbPrivilege (LocalSystem).
	if err := enablePrivileges("SeTcbPrivilege", "SeAssignPrimaryTokenPrivilege", "SeIncreaseQuotaPrivilege"); err != nil {
		return nil, &LaunchError{
			Code:    "privilege_unavailable",
			Message: "无法启用 CreateProcessAsUser 所需特权（需要 LocalSystem 服务上下文）",
			Err:     err,
		}
	}
	var userToken windows.Token
	if err := windows.WTSQueryUserToken(spec.SessionID, &userToken); err != nil {
		return nil, &LaunchError{
			Code:    "user_token_unavailable",
			Message: fmt.Sprintf("无法获取控制台会话 %d 的用户令牌（需要 LocalSystem；--console 自测请加 --dry-run）", spec.SessionID),
			Err:     err,
		}
	}
	var envBlock *uint16
	if err := windows.CreateEnvironmentBlock(&envBlock, userToken, false); err != nil {
		_ = userToken.Close()
		return nil, &LaunchError{
			Code:    "environment_unavailable",
			Message: "无法为控制台用户创建环境块",
			Err:     err,
		}
	}
	userEntries, parseErr := parseEnvironmentBlock(envBlock)
	_ = windows.DestroyEnvironmentBlock(envBlock)
	_ = userToken.Close()
	if parseErr != nil {
		return nil, &LaunchError{Code: "environment_invalid", Message: "解析用户环境块失败", Err: parseErr}
	}
	// P3：由本服务启动的 Sunshine 必须启用安全桌面采集/输入桌面同步。不要把该开关
	// 交给调用方决定，否则缺少该环境变量时 P3 会静默退回普通 DDA/输入行为。
	spec.Env = ensureServiceModeEnv(spec.Env)
	merged, mergeErr := mergeEnvironment(userEntries, spec.Env)
	if mergeErr != nil {
		return nil, &LaunchError{Code: "environment_invalid", Message: "合并白名单环境变量失败", Err: mergeErr}
	}
	envUTF16, err := encodeEnvironmentBlock(merged)
	if err != nil {
		return nil, &LaunchError{Code: "environment_invalid", Message: "编码环境块失败", Err: err}
	}

	// 2) Duplicate the service's own SYSTEM primary token and move it into the
	// console session. The child then has the protected (SYSTEM) integrity
	// needed for Winlogon (P3) and protected games (P1).
	var processToken windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(),
		windows.TOKEN_DUPLICATE|windows.TOKEN_QUERY|windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_ADJUST_SESSIONID,
		&processToken); err != nil {
		return nil, &LaunchError{Code: "system_token_unavailable", Message: "无法打开服务进程令牌", Err: err}
	}
	defer processToken.Close()
	var systemToken windows.Token
	if err := windows.DuplicateTokenEx(processToken, windows.TOKEN_ALL_ACCESS, nil,
		windows.SecurityImpersonation, windows.TokenPrimary, &systemToken); err != nil {
		return nil, &LaunchError{Code: "system_token_unavailable", Message: "无法复制 SYSTEM 主令牌", Err: err}
	}
	defer systemToken.Close()
	sessionID := spec.SessionID
	if err := windows.SetTokenInformation(systemToken, windows.TokenSessionId,
		(*byte)(unsafe.Pointer(&sessionID)), uint32(unsafe.Sizeof(sessionID))); err != nil {
		return nil, &LaunchError{
			Code:    "system_token_unavailable",
			Message: "无法把 SYSTEM 令牌切换到控制台会话（需要 LocalSystem）",
			Err:     err,
		}
	}
	// Best effort for the duplicate: CreateProcessAsUser uses the caller's
	// token privileges, but enabling them on the duplicate as well keeps the
	// child's profile consistent.
	_ = enablePrivilegesOnToken(systemToken, "SeAssignPrimaryTokenPrivilege", "SeIncreaseQuotaPrivilege")

	// 3) Job object: closing it (service stop) kills the whole Sunshine tree.
	job, jobErr := createKillOnCloseJob()
	if jobErr != nil {
		job = 0
	}

	// 4) CreateProcessAsUser in the user's default desktop.
	appName, err := windows.UTF16PtrFromString(spec.Exe)
	if err != nil {
		closeJobIfNeeded(job)
		return nil, &LaunchError{Code: "invalid_exe", Message: "sunshine.exe 路径无法编码", Err: err}
	}
	commandLine, err := windows.UTF16PtrFromString(`"` + spec.Exe + `" "` + spec.Config + `"`)
	if err != nil {
		closeJobIfNeeded(job)
		return nil, &LaunchError{Code: "invalid_config", Message: "命令行参数无法编码", Err: err}
	}
	currentDir, err := windows.UTF16PtrFromString(spec.Cwd)
	if err != nil {
		closeJobIfNeeded(job)
		return nil, &LaunchError{Code: "invalid_cwd", Message: "cwd 无法编码", Err: err}
	}
	desktop, err := windows.UTF16PtrFromString(`winsta0\default`)
	if err != nil {
		closeJobIfNeeded(job)
		return nil, &LaunchError{Code: "invalid_desktop", Message: "桌面名无法编码", Err: err}
	}
	startup := &windows.StartupInfo{
		Cb:      uint32(unsafe.Sizeof(windows.StartupInfo{})),
		Desktop: desktop,
	}
	var info windows.ProcessInformation
	flags := uint32(windows.CREATE_UNICODE_ENVIRONMENT | windows.CREATE_NO_WINDOW)
	envPtr := unsafe.SliceData(envUTF16)
	// Keep the UTF-16 environment buffer alive until CreateProcessAsUser has
	// copied it (the syscall only receives a raw pointer).
	createErr := windows.CreateProcessAsUser(systemToken, appName, commandLine, nil, nil, false,
		flags, envPtr, currentDir, startup, &info)
	runtime.KeepAlive(envUTF16)
	if createErr != nil {
		closeJobIfNeeded(job)
		return nil, &LaunchError{
			Code:    "create_process_failed",
			Message: "CreateProcessAsUser 失败（需要 LocalSystem 服务与可用的控制台会话）",
			Err:     createErr,
		}
	}
	_ = windows.CloseHandle(info.Thread)

	proc := &winProcess{pid: info.ProcessId, handle: info.Process, job: job}
	if job != 0 {
		if err := windows.AssignProcessToJobObject(job, info.Process); err != nil {
			// Job is an insurance policy, not a hard requirement: keep the
			// process manageable through its own handle instead.
			_ = windows.CloseHandle(job)
			proc.job = 0
		}
	}
	return proc, nil
}

const (
	wmClose = 0x0010
	// maxEnvironmentEntries bounds a hostile/anomalous user environment block.
	maxEnvironmentEntries = 8192
)

type envEntry struct {
	Name  string
	Value string
}

func parseEnvironmentBlock(block *uint16) ([]envEntry, error) {
	if block == nil {
		return nil, errors.New("空环境块")
	}
	entries := make([]envEntry, 0, 64)
	base := unsafe.Pointer(block)
	var offset uintptr
	for i := 0; i < maxEnvironmentEntries; i++ {
		current := (*uint16)(unsafe.Add(base, offset))
		if *current == 0 {
			return entries, nil
		}
		entry := windows.UTF16PtrToString(current)
		offset += uintptr(len(entry)+1) * 2
		if entry == "" || strings.HasPrefix(entry, "=") {
			continue // drive-relative dummy entries (`=C:=C:\...`) are not real env vars
		}
		name, value, found := strings.Cut(entry, "=")
		if !found || name == "" {
			continue
		}
		entries = append(entries, envEntry{Name: name, Value: value})
	}
	return nil, errors.New("环境块条目异常（缺少终止符）")
}

func mergeEnvironment(entries []envEntry, overrides map[string]string) ([]string, error) {
	out := make([]envEntry, 0, len(entries)+len(overrides))
	index := make(map[string]int, len(entries)+len(overrides))
	for _, entry := range entries {
		key := strings.ToUpper(entry.Name)
		if _, duplicate := index[key]; duplicate {
			continue
		}
		index[key] = len(out)
		out = append(out, entry)
	}
	for name, value := range overrides {
		if strings.ContainsRune(name, '=') || name == "" || strings.ContainsAny(name, "\x00") {
			return nil, fmt.Errorf("非法环境变量名")
		}
		if strings.ContainsAny(value, "\x00") {
			return nil, fmt.Errorf("环境变量 %s 的值包含 NUL", name)
		}
		key := strings.ToUpper(name)
		if position, exists := index[key]; exists {
			out[position].Name = name
			out[position].Value = value
			continue
		}
		index[key] = len(out)
		out = append(out, envEntry{Name: name, Value: value})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return strings.ToUpper(out[i].Name) < strings.ToUpper(out[j].Name)
	})
	lines := make([]string, 0, len(out))
	for _, entry := range out {
		lines = append(lines, entry.Name+"="+entry.Value)
	}
	return lines, nil
}

// encodeEnvironmentBlock produces the UTF-16, double-NUL-terminated block that
// CREATE_UNICODE_ENVIRONMENT expects.
func encodeEnvironmentBlock(lines []string) ([]uint16, error) {
	block := make([]uint16, 0, 256)
	for _, line := range lines {
		encoded, err := windows.UTF16FromString(line)
		if err != nil {
			return nil, err
		}
		block = append(block, encoded...)
	}
	block = append(block, 0)
	return block, nil
}

func enablePrivileges(names ...string) error {
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(),
		windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &token); err != nil {
		return err
	}
	defer token.Close()
	return enablePrivilegesOnToken(token, names...)
}

// enablePrivilegesOnToken enables each named privilege, ignoring "privilege not
// held by the token" because CreateProcessAsUser only needs the subset the
// context actually provides; a missing mandatory one fails there with a clear
// Win32 error.
func enablePrivilegesOnToken(token windows.Token, names ...string) error {
	var firstErr error
	for _, name := range names {
		namePtr, err := windows.UTF16PtrFromString(name)
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		var luid windows.LUID
		if err := windows.LookupPrivilegeValue(nil, namePtr, &luid); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		state := windows.Tokenprivileges{
			PrivilegeCount: 1,
			Privileges: [1]windows.LUIDAndAttributes{{
				Luid:       luid,
				Attributes: windows.SE_PRIVILEGE_ENABLED,
			}},
		}
		if err := windows.AdjustTokenPrivileges(token, false, &state, 0, nil, nil); err != nil {
			if firstErr == nil {
				firstErr = err
			}
		}
	}
	return firstErr
}

func createKillOnCloseJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{
			LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | windows.JOB_OBJECT_LIMIT_BREAKAWAY_OK,
		},
	}
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func closeJobIfNeeded(job windows.Handle) {
	if job != 0 {
		_ = windows.CloseHandle(job)
	}
}

type winProcess struct {
	pid         uint32
	handle      windows.Handle
	job         windows.Handle
	releaseOnce sync.Once
}

func (p *winProcess) Pid() uint32 { return p.pid }

func (p *winProcess) Wait() (int, error) {
	event, err := windows.WaitForSingleObject(p.handle, windows.INFINITE)
	if err != nil {
		return -1, err
	}
	if event != windows.WAIT_OBJECT_0 {
		return -1, fmt.Errorf("WaitForSingleObject 返回 %#x", event)
	}
	var code uint32
	if err := windows.GetExitCodeProcess(p.handle, &code); err != nil {
		return -1, err
	}
	return int(code), nil
}

// Close posts WM_CLOSE to every top-level window owned by the child. Sunshine
// has a message window; if enumeration finds none the supervisor escalates to
// TerminateProcess after the grace period.
func (p *winProcess) Close() error {
	r1, _, err := enumWindowsProc.Call(enumWindowsCallback, uintptr(p.pid))
	if r1 == 0 {
		return err
	}
	return nil
}

func (p *winProcess) Terminate() error {
	return windows.TerminateProcess(p.handle, 1)
}

func (p *winProcess) Release() {
	p.releaseOnce.Do(func() {
		if p.job != 0 {
			_ = windows.CloseHandle(p.job)
			p.job = 0
		}
		if p.handle != 0 {
			_ = windows.CloseHandle(p.handle)
			p.handle = 0
		}
	})
}

// EnumWindows callback plumbing. The target PID travels in lParam so a single
// package-level callback can be reused for every stop (callbacks are a limited
// resource).
var (
	user32                       = windows.NewLazySystemDLL("user32.dll")
	enumWindowsProc              = user32.NewProc("EnumWindows")
	getWindowThreadProcessIDProc = user32.NewProc("GetWindowThreadProcessId")
	postMessageProc              = user32.NewProc("PostMessageW")
	enumWindowsCallback          = windows.NewCallback(postCloseToWindowCallback)
)

func postCloseToWindowCallback(hwnd uintptr, lparam uintptr) uintptr {
	pid := uint32(lparam)
	var windowPID uint32
	if r1, _, _ := getWindowThreadProcessIDProc.Call(hwnd, uintptr(unsafe.Pointer(&windowPID))); r1 == 0 {
		return 1
	}
	if windowPID != pid {
		return 1
	}
	_, _, _ = postMessageProc.Call(hwnd, wmClose, 0, 0)
	return 1 // keep enumerating: later windows may also need WM_CLOSE
}
