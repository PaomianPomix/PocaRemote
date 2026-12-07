package sunshine

import (
	"sync"
	"testing"
	"time"
)

// fakeProcess models a child whose exit is triggered by Close (graceful) or
// Terminate (forced), or explicitly by the test.
type fakeProcess struct {
	pid  uint32
	exit chan int
	once sync.Once

	mu         sync.Mutex
	closeCalls int
	termCalls  int
	releases   int
	ignoresWm  bool
}

func newFakeProcess(pid uint32) *fakeProcess {
	return &fakeProcess{pid: pid, exit: make(chan int, 1)}
}

func (p *fakeProcess) finish(code int) { p.once.Do(func() { p.exit <- code }) }

func (p *fakeProcess) Pid() uint32 { return p.pid }

func (p *fakeProcess) Wait() (int, error) { return <-p.exit, nil }

func (p *fakeProcess) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closeCalls++
	if !p.ignoresWm {
		p.finish(0)
	}
	return nil
}

func (p *fakeProcess) Terminate() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.termCalls++
	p.finish(1)
	return nil
}

func (p *fakeProcess) Release() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.releases++
}

func (p *fakeProcess) counters() (closeCalls, termCalls, releases int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.closeCalls, p.termCalls, p.releases
}

type fakeLauncher struct {
	mu       sync.Mutex
	procs    []*fakeProcess
	failWith error
}

func (l *fakeLauncher) Start(spec LaunchSpec) (Process, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.failWith != nil {
		return nil, l.failWith
	}
	proc := newFakeProcess(uint32(42000 + len(l.procs)))
	l.procs = append(l.procs, proc)
	return proc, nil
}

func (l *fakeLauncher) last() *fakeProcess {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.procs) == 0 {
		return nil
	}
	return l.procs[len(l.procs)-1]
}

func spec() LaunchSpec {
	return LaunchSpec{Exe: `/protected/sunshine.exe`, Config: `/protected/conf`, Cwd: `/protected`, SessionID: 3}
}

func TestSupervisorStartStopGraceful(t *testing.T) {
	launcher := &fakeLauncher{}
	supervisor := NewWithGraces(launcher, time.Second, time.Second)
	status, already, err := supervisor.Start(spec())
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if already {
		t.Fatal("首次启动不应是 alreadyRunning")
	}
	if !status.Running || status.Pid == 0 || status.Phase != PhaseRunning {
		t.Fatalf("启动后状态异常：%+v", status)
	}
	if status.SessionID != 3 {
		t.Fatalf("sessionId 未记录：%d", status.SessionID)
	}

	again, already, err := supervisor.Start(spec())
	if err != nil || !already || again.Pid != status.Pid {
		t.Fatalf("重复启动应幂等返回同一 PID：%+v already=%v err=%v", again, already, err)
	}
	if len(launcher.procs) != 1 {
		t.Fatalf("重复启动创建了第二个进程：%d", len(launcher.procs))
	}

	stopped, err := supervisor.Stop()
	if err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if stopped.Running || stopped.Phase != PhaseIdle {
		t.Fatalf("停止后状态异常：%+v", stopped)
	}
	if stopped.ExitCode == nil || *stopped.ExitCode != 0 {
		t.Fatalf("未记录退出码：%+v", stopped.ExitCode)
	}
	proc := launcher.last()
	if closeCalls, termCalls, _ := proc.counters(); closeCalls != 1 || termCalls != 0 {
		t.Fatalf("优雅停止应只 WM_CLOSE：close=%d term=%d", closeCalls, termCalls)
	}

	// 重复 stop 幂等，不再触碰进程。
	if _, err := supervisor.Stop(); err != nil {
		t.Fatalf("重复 Stop 失败：%v", err)
	}
	if closeCalls, termCalls, _ := proc.counters(); closeCalls != 1 || termCalls != 0 {
		t.Fatalf("重复 Stop 触碰了进程：close=%d term=%d", closeCalls, termCalls)
	}
}

func TestSupervisorStopEscalatesToTerminate(t *testing.T) {
	launcher := &fakeLauncher{}
	supervisor := NewWithGraces(launcher, 30*time.Millisecond, time.Second)
	if _, _, err := supervisor.Start(spec()); err != nil {
		t.Fatal(err)
	}
	launcher.last().ignoresWm = true // WM_CLOSE has no window to act on
	status, err := supervisor.Stop()
	if err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if status.Running || status.Phase != PhaseIdle {
		t.Fatalf("强制终止后状态异常：%+v", status)
	}
	closeCalls, termCalls, _ := launcher.last().counters()
	if closeCalls != 1 || termCalls != 1 {
		t.Fatalf("升级路径错误：close=%d term=%d", closeCalls, termCalls)
	}
}

func TestSupervisorUnexpectedExit(t *testing.T) {
	launcher := &fakeLauncher{}
	supervisor := NewWithGraces(launcher, 30*time.Millisecond, 30*time.Millisecond)
	if _, _, err := supervisor.Start(spec()); err != nil {
		t.Fatal(err)
	}
	launcher.last().finish(3)
	waitForPhase(t, supervisor, PhaseError)
	status := supervisor.Status()
	if status.Running {
		t.Fatal("进程退出后 running 应为 false")
	}
	if status.ExitCode == nil || *status.ExitCode != 3 {
		t.Fatalf("exitCode 未记录：%+v", status.ExitCode)
	}
	if status.Detail == "" {
		t.Fatal("意外退出应记录 detail")
	}

	// 再次启动会释放上一个已退出进程的句柄。
	before := launcher.last()
	if _, _, err := supervisor.Start(spec()); err != nil {
		t.Fatalf("退出后重新启动失败：%v", err)
	}
	if _, _, releases := before.counters(); releases != 1 {
		t.Fatalf("retired 进程未释放：%d", releases)
	}
}

func TestSupervisorStartFailure(t *testing.T) {
	launcher := &fakeLauncher{failWith: &LaunchError{Code: "user_token_unavailable", Message: "no token"}}
	supervisor := New(launcher)
	status, _, err := supervisor.Start(spec())
	if err == nil {
		t.Fatal("启动失败应返回错误")
	}
	if _, ok := AsLaunchError(err); !ok {
		t.Fatalf("错误应携带稳定 code：%v", err)
	}
	if status.Phase != PhaseError || status.Running {
		t.Fatalf("失败后状态异常：%+v", status)
	}
	// 失败后应允许重试。
	launcher.failWith = nil
	if _, _, err := supervisor.Start(spec()); err != nil {
		t.Fatalf("重试启动失败：%v", err)
	}
	_, _ = supervisor.Stop()
}

func TestSimulatedLauncherRoundTrip(t *testing.T) {
	launcher := NewSimulatedLauncher()
	supervisor := New(launcher)
	status, _, err := supervisor.Start(spec())
	if err != nil {
		t.Fatalf("模拟启动失败：%v", err)
	}
	if status.Pid < 45000 {
		t.Fatalf("模拟 PID 异常：%d", status.Pid)
	}
	status, err = supervisor.Stop()
	if err != nil {
		t.Fatalf("模拟停止失败：%v", err)
	}
	if status.Running || status.Phase != PhaseIdle {
		t.Fatalf("模拟停止后状态异常：%+v", status)
	}
	if launcher.StartedCount() != 1 {
		t.Fatalf("模拟启动次数异常：%d", launcher.StartedCount())
	}
}

func TestEnsureServiceModeEnv(t *testing.T) {
	if got := ensureServiceModeEnv(nil); got["POCA_SERVICE_MODE"] != "1" {
		t.Fatalf("nil env 未强制 POCA_SERVICE_MODE=1：%v", got)
	}
	input := map[string]string{"POCA_SERVICE_MODE": "0", "OTHER": "x"}
	got := ensureServiceModeEnv(input)
	if got["POCA_SERVICE_MODE"] != "1" || got["OTHER"] != "x" {
		t.Fatalf("override 结果异常：%v", got)
	}
	if input["POCA_SERVICE_MODE"] != "1" {
		t.Fatalf("调用方 env 未被原地修正：%v", input)
	}
}

func waitForPhase(t *testing.T, supervisor *Supervisor, phase string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if supervisor.Status().Phase == phase {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("未在超时内进入 phase=%s（当前 %s）", phase, supervisor.Status().Phase)
}
