// 安全桌面（UAC / 锁屏）检测：轮询当前输入桌面，向状态与事件流暴露 active 标记。
//
// P2 切片范围：只检测 + 本机控制台提示。不做 SYSTEM helper、不做 GDI 采集、
// 不做输入注入、不装 HID 驱动（P3/P4 待定）；Android 客户端通知/暂停需要协议
// 改动，同样不在本切片。
//
// 数据源是 scripts/secure-desktop-probe.ps1 的 JSON 行（只读、无窗口、无需提权）。
// 本模块负责：spawn/重启探针、逐行解析校验、两样本去抖、状态迁移事件、
// 以及探针不可用时的安全降级（永不抛错、永不把「未知」当成安全桌面）。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { DAEMON_DIR } from './settings.mjs';
import { errorText, existsFileSync, isoAt } from './util.mjs';

export const DEFAULT_PROBE_PATH = path.join(DAEMON_DIR, 'scripts', 'secure-desktop-probe.ps1');
export const DEFAULT_INTERVAL_MS = 250;
/** 去抖：连续 2 个同向样本才改变 active（250ms 间隔 -> 约 250–500ms 滞后）。 */
export const DEFAULT_STABLE_SAMPLES = 2;

/** 固定 Windows PowerShell 5.1 路径：服务/受限 PATH 下也能找到；找不到时再退回 PATH。 */
const POWERSHELL_EXE = path.join(
  process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
const MAX_LINE_BYTES = 1024;
const MAX_BUFFER_CHARS = 16 * 1024;
const RESTART_MIN_MS = 1000;
const RESTART_MAX_MS = 30000;
/** 探针时间戳与本地时间偏差超过该值视为异常/积压行，直接丢弃。 */
const SAMPLE_FRESHNESS_MS = 30000;
/** 探针启动后允许 Add-Type 编译的最长时间；超时视为探针不可用。 */
const STARTUP_GRACE_MS = 15000;
const STDERR_KEEP = 1000;

/** 探针报告的原因。unknown = 无法判定，消费者保持上一状态。 */
const PROBE_REASONS = new Set(['default', 'winlogon', 'access-denied', 'unknown']);

/** 状态快照的原因。unavailable = 探针无法运行（降级，不猜测）。 */
export const SECURE_DESKTOP_REASONS = Object.freeze([
  'default',
  'winlogon',
  'access-denied',
  'unknown',
  'unavailable',
]);

/** 首帧/降级用的最小快照。 */
export function defaultSecureDesktopSnapshot() {
  return {
    active: false,
    desktop: null,
    reason: 'unknown',
    since: null,
    checkedAt: null,
    error: null,
  };
}

function clampInterval(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_INTERVAL_MS;
  return Math.max(100, Math.min(10000, Math.round(number)));
}

/**
 * 解析并校验探针输出的一行。格式不合法返回 null（调用方忽略该行）。
 *
 * 合法：{"ts":<unix-ms>,"secure":bool,"desktop":string|null,
 *        "reason":"default|winlogon|access-denied|unknown","error":<int|null>}
 * 约束：reason 与 secure 必须自洽；unknown 行只用于保活/刷新 checkedAt。
 */
export function parseProbeLine(line) {
  if (typeof line !== 'string') return null;
  const text = line.trim();
  if (!text || text.length > MAX_LINE_BYTES || text[0] !== '{') return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { ts, secure, desktop, reason, error } = raw;
  if (!Number.isFinite(ts) || ts <= 0) return null;
  if (typeof reason !== 'string' || !PROBE_REASONS.has(reason)) return null;
  if (typeof secure !== 'boolean') return null;
  if (desktop !== null && typeof desktop !== 'string') return null;
  if (error !== null && (!Number.isInteger(error) || error < 0)) return null;
  const expectedSecure = reason === 'winlogon' || reason === 'access-denied';
  if (reason !== 'unknown' && secure !== expectedSecure) return null;
  return {
    ts: Math.trunc(ts),
    secure: expectedSecure,
    desktop: typeof desktop === 'string' && desktop.trim() ? desktop.trim().slice(0, 64) : null,
    reason,
    error: Number.isInteger(error) ? error : null,
  };
}

/**
 * 状态机：两样本去抖 + 迁移回调。纯内存、无 IO，便于单测。
 * unknown / 不合法样本不会改变 active，也不会重置待定计数。
 */
export class SecureDesktopTracker {
  constructor({
    stableSamples = DEFAULT_STABLE_SAMPLES,
    now = () => Date.now(),
    onTransition = null,
  } = {}) {
    const stable = Math.max(1, Math.trunc(Number(stableSamples) || DEFAULT_STABLE_SAMPLES));
    this.stableSamples = stable;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.onTransition = typeof onTransition === 'function' ? onTransition : null;
    this.state = defaultSecureDesktopSnapshot();
    this.pending = null;
    this.pendingCount = 0;
  }

  snapshot() {
    return { ...this.state };
  }

  /** 探针不可用：清空 active 并标记 unavailable，不发「安全桌面已结束」迁移（未被证实）。 */
  markUnavailable(at = this.now()) {
    this.pending = null;
    this.pendingCount = 0;
    this.state = {
      ...this.state,
      active: false,
      desktop: null,
      reason: 'unavailable',
      error: null,
      checkedAt: isoAt(new Date(at)),
    };
    return this.snapshot();
  }

  /** 喂入一条已校验样本；返回最新快照。迁移时同步调用 onTransition(prev, next)。 */
  feed(sample, at = this.now()) {
    if (!sample || typeof sample !== 'object' || !PROBE_REASONS.has(sample.reason)) {
      return this.snapshot();
    }
    this.state.checkedAt = isoAt(new Date(at));
    if (sample.reason === 'unknown') return this.snapshot();

    const secure = sample.reason === 'winlogon' || sample.reason === 'access-denied';
    const candidate = {
      active: secure,
      desktop: sample.desktop ?? null,
      reason: sample.reason,
      error: Number.isInteger(sample.error) ? sample.error : null,
    };
    const previous = this.snapshot();

    if (secure === this.state.active) {
      this.pending = null;
      this.pendingCount = 0;
      this.state.reason = candidate.reason;
      this.state.error = candidate.error;
      if (candidate.desktop) this.state.desktop = candidate.desktop;
      return this.snapshot();
    }

    if (!this.pending || this.pending.active !== secure) {
      this.pending = candidate;
      this.pendingCount = 1;
    } else {
      this.pending = candidate;
      this.pendingCount += 1;
    }
    if (this.pendingCount < this.stableSamples) return this.snapshot();

    this.state = {
      ...candidate,
      since: isoAt(new Date(at)),
      checkedAt: this.state.checkedAt,
    };
    this.pending = null;
    this.pendingCount = 0;
    if (this.onTransition) {
      try {
        this.onTransition(previous, this.snapshot());
      } catch {
        /* 事件回调失败不能影响检测 */
      }
    }
    return this.snapshot();
  }
}

function probeChildEnv() {
  const env = { ...process.env };
  // 与 util.runCommand 一致：避免从 PowerShell 7 启动时把 7 的模块路径带进 5.1。
  delete env.PSModulePath;
  delete env.PSHOME;
  return env;
}

/**
 * 探针生命周期管理：spawn 隐藏的 PowerShell、解析 stdout、退出后按指数退避重启。
 * 任何失败都只降级为 {active:false, reason:"unavailable"}，不抛错、不影响 daemon。
 */
export class SecureDesktopMonitor {
  constructor({
    probePath = DEFAULT_PROBE_PATH,
    intervalMs = DEFAULT_INTERVAL_MS,
    eventStore = null,
    spawnFn = spawn,
    platform = process.platform,
    now = () => Date.now(),
    logger = null,
  } = {}) {
    this.probePath = probePath;
    this.intervalMs = clampInterval(intervalMs);
    this.eventStore = eventStore && typeof eventStore.add === 'function' ? eventStore : null;
    this.spawnFn = typeof spawnFn === 'function' ? spawnFn : spawn;
    this.platform = platform;
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.logger = typeof logger === 'function' ? logger : null;
    this.tracker = new SecureDesktopTracker({
      stableSamples: DEFAULT_STABLE_SAMPLES,
      now: this.now,
      onTransition: (previous, next) => this.handleTransition(previous, next),
    });
    this.child = null;
    this.buffer = '';
    this.stderr = '';
    this.started = false;
    this.stopping = false;
    this.available = false;
    this.sampled = false;
    this.wasUnavailable = false;
    this.loggedUnavailable = false;
    this.lastSampleAt = 0;
    this.spawnedAt = 0;
    this.restartDelay = RESTART_MIN_MS;
    this.restartTimer = null;
    this.watchdogTimer = null;
  }

  snapshot() {
    return this.tracker.snapshot();
  }

  start() {
    if (this.started) return this.snapshot();
    this.started = true;
    this.stopping = false;
    this.spawnProbe();
    this.startWatchdog();
    return this.snapshot();
  }

  stop() {
    this.stopping = true;
    this.started = false;
    this.clearTimers();
    this.available = false;
    this.wasUnavailable = false;
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
    }
    this.tracker.markUnavailable(this.now());
    return this.snapshot();
  }

  /* ---------------- 内部：探针进程 ---------------- */

  spawnProbe() {
    if (this.stopping || this.child) return;
    if (this.platform !== 'win32') {
      this.markUnavailable('仅支持 Windows');
      return;
    }
    if (!existsFileSync(this.probePath)) {
      this.markUnavailable('缺少 scripts/secure-desktop-probe.ps1');
      this.scheduleRestart();
      return;
    }
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      this.probePath,
      '-IntervalMs',
      String(this.intervalMs),
    ];
    let child;
    try {
      child = this.spawnFn(POWERSHELL_EXE, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: probeChildEnv(),
      });
    } catch (error) {
      this.markUnavailable(`无法启动探针（${errorText(error)}）`);
      this.scheduleRestart();
      return;
    }
    this.child = child;
    this.buffer = '';
    this.stderr = '';
    this.spawnedAt = this.now();
    this.lastSampleAt = 0;
    this.available = true;
    child.stdout?.on('data', (chunk) => this.handleChunk(chunk));
    child.stderr?.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-STDERR_KEEP);
    });
    child.on('error', (error) => {
      this.failChild(child, `探针进程错误：${errorText(error)}`);
    });
    child.on('exit', (code, signal) => {
      const detail = `探针退出（code=${code ?? 'null'}${signal ? `，signal=${signal}` : ''}）`;
      this.failChild(child, detail);
    });
  }

  failChild(child, detail) {
    if (this.child !== child) return;
    this.child = null;
    if (this.stopping) return;
    const stderrTail = this.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-1)[0];
    this.markUnavailable(stderrTail ? `${detail}：${stderrTail}` : detail);
    this.scheduleRestart();
  }

  scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    const delay = this.restartDelay;
    this.restartDelay = Math.min(this.restartDelay * 2, RESTART_MAX_MS);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.spawnProbe();
    }, delay);
    this.restartTimer.unref?.();
  }

  startWatchdog() {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(
      () => this.checkStale(),
      Math.max(1000, this.intervalMs * 4),
    );
    this.watchdogTimer.unref?.();
  }

  checkStale() {
    if (this.stopping || !this.child) return;
    const now = this.now();
    if (!this.lastSampleAt) {
      if (this.spawnedAt && now - this.spawnedAt > STARTUP_GRACE_MS) {
        this.killChild('探针启动后没有输出');
      }
      return;
    }
    if (now - this.lastSampleAt > Math.max(5000, this.intervalMs * 12)) {
      this.killChild('探针输出停滞');
    }
  }

  killChild(detail) {
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
    }
    this.markUnavailable(detail);
    this.scheduleRestart();
  }

  /* ---------------- 内部：输出解析与状态 ---------------- */

  handleChunk(chunk) {
    this.buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
    if (this.buffer.length > MAX_BUFFER_CHARS) {
      this.buffer = this.buffer.slice(-Math.floor(MAX_BUFFER_CHARS / 2));
    }
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      this.handleLine(line);
      index = this.buffer.indexOf('\n');
    }
  }

  handleLine(line) {
    const sample = parseProbeLine(line);
    if (!sample) return; // 格式不合法的行（半行/探针版本不匹配/杂音）直接忽略
    const now = this.now();
    if (Math.abs(now - sample.ts) > SAMPLE_FRESHNESS_MS) return;
    this.lastSampleAt = now;
    if (this.wasUnavailable) {
      this.wasUnavailable = false;
      this.addEvent('info', '安全桌面检测已恢复');
    }
    this.sampled = true;
    this.loggedUnavailable = false;
    this.restartDelay = RESTART_MIN_MS;
    this.tracker.feed(sample, now);
  }

  markUnavailable(detail = '') {
    const hadSamples = this.sampled;
    const wasAvailable = this.available;
    const wasAlreadyUnavailable = this.wasUnavailable;
    this.available = false;
    this.tracker.markUnavailable(this.now());
    if (hadSamples) this.wasUnavailable = true;
    // 每个故障阶段只写一条事件，避免重启退避期间刷屏；恢复有效样本后再允许写。
    if (hadSamples && wasAvailable && !wasAlreadyUnavailable) {
      this.addEvent('warn', `安全桌面检测不可用（已降级）${detail ? `：${detail}` : ''}`);
    }
    // 每次故障只写一条 stderr，避免重启退避期间刷屏；恢复有效样本后允许再写。
    if (this.logger && !this.loggedUnavailable) {
      this.loggedUnavailable = true;
      try {
        this.logger(detail || 'secure desktop probe unavailable');
      } catch {
        /* ignore */
      }
    }
  }

  handleTransition(previous, next) {
    if (previous.active === next.active) return;
    if (next.active) {
      this.addEvent('warn', '检测到安全桌面（UAC/锁屏）');
    } else {
      this.addEvent('info', '安全桌面已结束');
    }
  }

  addEvent(level, message) {
    if (!this.eventStore) return;
    try {
      this.eventStore.add({ source: 'console', level, message });
    } catch {
      /* 事件写入失败不影响检测 */
    }
  }

  clearTimers() {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.restartTimer = null;
    this.watchdogTimer = null;
  }
}
