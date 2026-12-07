package sunshine

import (
	"fmt"
	"sync"
	"sync/atomic"
	"time"
)

// SimulatedLauncher models Sunshine lifecycle without creating a real process.
// It exists for `--console --dry-run` protocol/state tests on machines that are
// not running as LocalSystem; it must never be used by the installed service.
type SimulatedLauncher struct {
	nextPID uint32
	mu      sync.Mutex
	started int
}

// NewSimulatedLauncher returns a launcher whose PIDs start at 45000.
func NewSimulatedLauncher() *SimulatedLauncher {
	return &SimulatedLauncher{nextPID: 45000}
}

// Start returns a simulated process that exits with code 0 on Close and code 1
// on Terminate.
func (l *SimulatedLauncher) Start(spec LaunchSpec) (Process, error) {
	if spec.Exe == "" || spec.Config == "" {
		return nil, &LaunchError{Code: "sunshine_start_failed", Message: "模拟启动缺少 exe/config"}
	}
	pid := atomic.AddUint32(&l.nextPID, 1)
	l.mu.Lock()
	l.started++
	l.mu.Unlock()
	return &simProcess{pid: pid, exit: make(chan int, 1), startedAt: time.Now()}, nil
}

// StartedCount reports how many processes the fake launcher created (tests).
func (l *SimulatedLauncher) StartedCount() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.started
}

type simProcess struct {
	pid       uint32
	exit      chan int
	once      sync.Once
	startedAt time.Time
}

func (p *simProcess) Pid() uint32 { return p.pid }

func (p *simProcess) Wait() (int, error) {
	code, ok := <-p.exit
	if !ok {
		return 0, fmt.Errorf("模拟进程已被释放")
	}
	return code, nil
}

func (p *simProcess) Close() error {
	p.finish(0)
	return nil
}

func (p *simProcess) Terminate() error {
	p.finish(1)
	return nil
}

func (p *simProcess) Release() {}

func (p *simProcess) finish(code int) {
	p.once.Do(func() { p.exit <- code })
}
