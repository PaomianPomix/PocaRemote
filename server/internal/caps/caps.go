// Package caps defines the capability registry and the three-layer
// override evaluation (device > group > user > default-allow).
//
// Core invariant (ADR-012): NO override record means ALLOWED.
// The panel only ever writes explicit allow/deny overrides; clearing an
// override returns the subject to the default-all-open state.
package caps

import "fmt"

// Key describes one governable capability.
type Key struct {
	Key      string `json:"key"`
	Category string `json:"category"`
	Desc     string `json:"desc"`
}

// Registry is the full v1 capability list (default: all on).
var Registry = []Key{
	{"capture_desktop", "capture", "捕获整桌面"},
	{"capture_window", "capture", "按窗口捕获"},
	{"capture_audio", "capture", "采集系统音频"},
	{"virtual_display", "capture", "虚拟显示器"},
	{"input_keyboard", "input", "键盘注入"},
	{"input_mouse", "input", "鼠标注入"},
	{"input_touch", "input", "触摸注入"},
	{"input_pen", "input", "触控笔/压感注入"},
	{"input_gamepad", "input", "手柄注入"},
	{"clipboard", "data", "剪贴板同步"},
	{"file_transfer", "data", "文件传输"},
	{"terminal", "data", "远程终端"},
	{"port_forward", "data", "端口映射"},
	{"wol", "data", "Wake-on-LAN 唤醒"},
	{"launch_app", "power", "远程启动应用"},
	{"ctrl_power", "power", "宿主机电源控制（重启/锁屏）"},
	{"use_turn_relay", "resource", "使用 TURN 中继"},
	{"use_p2p_relay", "resource", "使用 P2P 直连中继"},
}

var byKey = func() map[string]Key {
	m := make(map[string]Key, len(Registry))
	for _, k := range Registry {
		m[k.Key] = k
	}
	return m
}()

// Valid reports whether the given cap key exists.
func Valid(k string) bool { _, ok := byKey[k]; return ok }

// OverrideLayer is one subject layer's overrides: cap_key -> allow.
type OverrideLayer map[string]bool

// State strings as returned to the panel/API.
const (
	StateDefault = "default" // no record — allowed
	StateAllow   = "allow"
	StateDeny    = "deny"
)

// Entry is the evaluated state of one capability for a subject chain.
type Entry struct {
	Key       string `json:"key"`
	Category  string `json:"category"`
	Desc      string `json:"desc"`
	State     string `json:"state"`     // default|allow|deny
	Source    string `json:"source"`    // empty when default
	Effective bool   `json:"effective"` // resolved permission
}

// Evaluate merges the three layers (priority: device > group > user)
// and produces the full matrix plus the effective scope.
func Evaluate(dev, grp, usr OverrideLayer) ([]Entry, map[string]bool) {
	entries := make([]Entry, 0, len(Registry))
	scope := make(map[string]bool, len(Registry))
	for _, k := range Registry {
		state, source := StateDefault, ""
		switch {
		case dev != nil && lookup(dev, k.Key):
			state, source = StateFrom(dev[k.Key]), "device"
		case grp != nil && lookup(grp, k.Key):
			state, source = StateFrom(grp[k.Key]), "group"
		case usr != nil && lookup(usr, k.Key):
			state, source = StateFrom(usr[k.Key]), "user"
		}
		allowed := state != StateDeny
		entries = append(entries, Entry{Key: k.Key, Category: k.Category, Desc: k.Desc,
			State: state, Source: source, Effective: allowed})
		scope[k.Key] = allowed
	}
	return entries, scope
}

func lookup(l OverrideLayer, k string) (present bool) { _, present = l[k]; return }

// StateFrom converts a stored bool into a state string.
func StateFrom(allow bool) string {
	if allow {
		return StateAllow
	}
	return StateDeny
}

// ErrUnknownKey is returned when an override references an unknown cap.
type ErrUnknownKey struct{ Key string }

func (e ErrUnknownKey) Error() string { return fmt.Sprintf("unknown capability: %s", e.Key) }
