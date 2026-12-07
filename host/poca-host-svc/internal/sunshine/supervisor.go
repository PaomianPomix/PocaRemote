// Package sunshine owns the supervised Sunshine child process: launch through
// the protected launcher, track its phase/PID/exit code, and stop it with
// WM_CLOSE followed by TerminateProcess.
//
// The supervisor is platform-neutral so it can be unit tested with a fake
// launcher; only launch_windows.go performs the SYSTEM CreateProcessAsUser
// work. `--dry-run` uses SimulatedLauncher to exercise the full protocol on
// machines that are not running as LocalSystem.
package sunshine

import (
	"errors"
	"fmt"
	"sync"
	"time"
)

// InvalidSessionID is the value WTSGetActiveConsoleSessionId returns when no
// user is logged on to the console.
const InvalidSessionID uint32 = 0xFFFFFFFF

// Process is a launched Sunshine child.
type Process interface {
	Pid() uint32
	// Wait blocks until the process exits and returns its exit code.
	Wait() (int, error)
	// Close asks the process to exit gracefully (WM_CLOSE on its top-level
	// windows). If it has no windows this is a no-op.
	Close() error
	// Terminate force-kills the process.
	Terminate() error
	// Release frees process/job handles. It must be idempotent.
	Release()
}

// LaunchSpec is the validated child description handed to a Launcher.
type LaunchSpec struct {
	Exe         string
	Config      string
	Cwd         string
	Env         map[string]string
	DisplayMode string
	SessionID   uint32
}

// ensureServiceModeEnv forces POCA_SERVICE_MODE=1 for every Sunshine process
// launched by this service. P3's Winlogon capture/input is enabled only by that
// variable; trusting the caller to send it would silently disable P3 on a
// misconfigured daemon.
func ensureServiceModeEnv(env map[string]string) map[string]string {
	if env == nil {
		env = make(map[string]string, 1)
	}
	env["POCA_SERVICE_MODE"] = "1"
	return env
}

// Launcher starts a Sunshine process. The Windows implementation duplicates the
// service's SYSTEM token into the requested console session; the simulated
// implementation just models a process.
type Launcher interface {
	Start(LaunchSpec) (Process, error)
}

// LaunchError carries a stable code the control layer returns to the daemon.
type LaunchError struct {
	Code    string
	Message string
	Err     error
}

func (e *LaunchError) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("%s: %s (%v)", e.Code, e.Message, e.Err)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func (e *LaunchError) Unwrap() error { return e.Err }

// Phases reported in status responses.
const (
	PhaseIdle     = "idle"
	PhaseStarting = "starting"
	PhaseRunning  = "running"
	PhaseStopping = "stopping"
	PhaseStopped  = "stopped"
	PhaseError    = "error"
)

const (
	// DefaultStopGrace is how long WM_CLOSE gets before force termination.
	DefaultStopGrace = 5 * time.Second
	// DefaultTerminateGrace bounds the wait after TerminateProcess.
	DefaultTerminateGrace = 2 * time.Second
)

// Status is the sunshine subtree of the status response.
type Status struct {
	Running   bool    `json:"running"`
	Pid       uint32  `json:"pid"`
	Phase     string  `json:"phase"`
	StartedAt *string `json:"startedAt"`
	ExitCode  *int    `json:"exitCode"`
	SessionID uint32  `json:"sessionId"`
	Detail    string  `json:"detail,omitempty"`
}

// OpError is a supervisor operation failure with a stable code.
type OpError struct {
	Code    string
	Message string
}

func (e *OpError) Error() string { return e.Code + ": " + e.Message }

// Supervisor serializes Sunshine lifecycle operations.
type Supervisor struct {
	mu        sync.Mutex
	launcher  Launcher
	phase     string
	proc      Process
	retired   Process
	pid       uint32
	startedAt time.Time
	exitCode  *int
	lastErr   string
	sessionID uint32
	stopping  bool
	done      chan struct{}

	stopGrace      time.Duration
	terminateGrace time.Duration
}

// New creates an idle supervisor around launcher.
func New(launcher Launcher) *Supervisor {
	return NewWithGraces(launcher, DefaultStopGrace, DefaultTerminateGrace)
}

// NewWithGraces lets tests (and future config) shorten the stop escalation
// windows; production callers use New.
func NewWithGraces(launcher Launcher, stopGrace, terminateGrace time.Duration) *Supervisor {
	if stopGrace <= 0 {
		stopGrace = DefaultStopGrace
	}
	if terminateGrace <= 0 {
		terminateGrace = DefaultTerminateGrace
	}
	return &Supervisor{
		launcher:       launcher,
		phase:          PhaseIdle,
		stopGrace:      stopGrace,
		terminateGrace: terminateGrace,
	}
}

// Status snapshots the current child state.
func (s *Supervisor) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.statusLocked()
}

func (s *Supervisor) statusLocked() Status {
	status := Status{
		Running:   s.proc != nil,
		Pid:       s.pid,
		Phase:     s.phase,
		ExitCode:  s.exitCode,
		SessionID: s.sessionID,
		Detail:    s.lastErr,
	}
	if !s.startedAt.IsZero() {
		stamp := s.startedAt.Format(time.RFC3339)
		status.StartedAt = &stamp
	}
	return status
}

// Start launches Sunshine unless one is already running. Already-running is
// idempotent: the caller gets the existing PID back instead of an error.
func (s *Supervisor) Start(spec LaunchSpec) (Status, bool, error) {
	s.mu.Lock()
	if s.proc != nil {
		status := s.statusLocked()
		s.mu.Unlock()
		return status, true, nil
	}
	if s.phase == PhaseStopping {
		s.mu.Unlock()
		return Status{}, false, &OpError{Code: "sunshine_busy", Message: "Sunshine 正在停止，请稍后重试"}
	}
	retired := s.retired
	s.retired = nil
	s.phase = PhaseStarting
	s.lastErr = ""
	s.exitCode = nil
	s.mu.Unlock()
	if retired != nil {
		retired.Release()
	}

	proc, err := s.launcher.Start(spec)
	if err != nil {
		s.mu.Lock()
		s.phase = PhaseError
		s.lastErr = err.Error()
		status := s.statusLocked()
		s.mu.Unlock()
		if launchErr, ok := err.(*LaunchError); ok {
			return status, false, launchErr
		}
		return status, false, err
	}

	done := make(chan struct{})
	s.mu.Lock()
	s.proc = proc
	s.pid = proc.Pid()
	s.startedAt = time.Now()
	s.phase = PhaseRunning
	s.exitCode = nil
	s.lastErr = ""
	s.stopping = false
	s.sessionID = spec.SessionID
	s.done = done
	status := s.statusLocked()
	s.mu.Unlock()
	go s.wait(proc, done)
	return status, false, nil
}

func (s *Supervisor) wait(proc Process, done chan struct{}) {
	code, err := proc.Wait()

	s.mu.Lock()
	s.retired = s.proc
	s.proc = nil
	s.pid = 0
	exit := code
	s.exitCode = &exit
	s.done = nil
	if s.stopping {
		s.phase = PhaseIdle
		s.lastErr = ""
	} else {
		s.phase = PhaseError
		if err != nil {
			s.lastErr = fmt.Sprintf("Sunshine 意外退出（exit=%d）：%v", code, err)
		} else {
			s.lastErr = fmt.Sprintf("Sunshine 意外退出（exit=%d）", code)
		}
	}
	s.stopping = false
	s.mu.Unlock()
	close(done)
}

// Stop asks Sunshine to exit, escalating to force termination after StopGrace
// and TerminateGrace. Stopping an already-stopped child is idempotent.
func (s *Supervisor) Stop() (Status, error) {
	s.mu.Lock()
	proc := s.proc
	done := s.done
	if proc == nil {
		if s.phase != PhaseError {
			s.phase = PhaseIdle
		}
		status := s.statusLocked()
		s.mu.Unlock()
		return status, nil
	}
	s.stopping = true
	s.phase = PhaseStopping
	s.mu.Unlock()

	graceful := proc.Close() == nil && waitDone(done, s.stopGrace)
	if !graceful {
		// WM_CLOSE timed out (or there is no message window): force-terminate.
		_ = proc.Terminate()
		if waitDone(done, s.terminateGrace) {
			graceful = true
		}
	}

	s.mu.Lock()
	if graceful {
		s.phase = PhaseIdle
		s.lastErr = ""
		status := s.statusLocked()
		s.mu.Unlock()
		return status, nil
	}
	s.stopping = false
	s.phase = PhaseError
	s.lastErr = "Sunshine 无法在超时内退出（WM_CLOSE 与 TerminateProcess 均未生效）"
	status := s.statusLocked()
	s.mu.Unlock()
	return status, &OpError{Code: "sunshine_stop_failed", Message: "Sunshine 无法在超时内退出（WM_CLOSE 与 TerminateProcess 均未生效）"}
}

// Shutdown stops Sunshine and releases any retired handles. Called when the
// service/console process is going away.
func (s *Supervisor) Shutdown() {
	_, _ = s.Stop()
	s.mu.Lock()
	retired := s.retired
	s.retired = nil
	s.mu.Unlock()
	if retired != nil {
		retired.Release()
	}
}

func waitDone(done <-chan struct{}, timeout time.Duration) bool {
	if done == nil {
		return true
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-done:
		return true
	case <-timer.C:
		return false
	}
}

// AsOpError extracts *OpError from err.
func AsOpError(err error) (*OpError, bool) {
	var target *OpError
	if errors.As(err, &target) {
		return target, true
	}
	return nil, false
}

// AsLaunchError extracts *LaunchError from err.
func AsLaunchError(err error) (*LaunchError, bool) {
	var target *LaunchError
	if errors.As(err, &target) {
		return target, true
	}
	return nil, false
}
