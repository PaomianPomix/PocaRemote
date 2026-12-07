// 状态采集：把状态目录（device.json / sunshine.conf / 日志 / 票据）、
// 系统探测（端口 / 进程 / 显示器 / 服务）和控制器的进程状态汇总成契约里的整包 state。
// 原则：任何子采集失败都降级为 null / []，GET /api/state 永不 500。
import os from 'node:os';
import path from 'node:path';
import { HttpError, errorText, existsFileSync, isoAt, isoFromUnixSeconds, isoNow, readTail, readTextSafe, statSafe } from './util.mjs';
import {
  extractGrantMeta,
  parseAgentLogLines,
  parseLogLine,
  parseSunshineConf,
  parseSunshineLogLines,
  summarizePorts,
} from './parsers.mjs';
import {
  collectLan,
  collectMonitors,
  collectPorts,
  collectProcessInfo,
  probeGuard,
  probeService,
} from './probes.mjs';
import { loadEnrollment } from './settings.mjs';

/** agent 版本号来源：host/pocahost-agent/cmd/pocahost-agent/main.go 的 -agent-version 默认值。 */
export const AGENT_VERSION = 'pocahost-agent/0.2.3-p2p2';

/** dry-run 模拟的 Sunshine 版本（取自本机 sunshine.log 实测版本行）。 */
export const DRY_SUNSHINE_VERSION = '2026.1122.325';

const DRY_SERVICE_VERSION = '0.2.3-p2p2';

function safe(build, fallback) {
  try {
    return build();
  } catch {
    return fallback;
  }
}

function emptySession() {
  return {
    active: false,
    id: null,
    client: null,
    path: null,
    since: null,
    expiresAt: null,
    metrics: { bitrateKbps: null, rttMs: null, fps: null },
    metricsHistory: [],
  };
}

/** 安全桌面检测的最小快照：探针未启用/旧调用时使用（reason=unknown，不猜测）。 */
export function defaultSecureDesktopState() {
  return {
    active: false,
    desktop: null,
    reason: 'unknown',
    since: null,
    checkedAt: null,
    error: null,
  };
}

/** 运行时安全桌面快照（lib/secure-desktop.mjs 的 SecureDesktopMonitor）；失败降级为最小快照。 */
function secureDesktopSnapshot(runtime) {
  return safe(() => {
    const snap = runtime?.secureDesktop?.snapshot?.();
    if (!snap || typeof snap !== 'object') return defaultSecureDesktopState();
    return {
      active: Boolean(snap.active),
      desktop: typeof snap.desktop === 'string' ? snap.desktop : null,
      reason: typeof snap.reason === 'string' ? snap.reason : 'unknown',
      since: typeof snap.since === 'string' ? snap.since : null,
      checkedAt: typeof snap.checkedAt === 'string' ? snap.checkedAt : null,
      error: Number.isInteger(snap.error) ? snap.error : null,
    };
  }, defaultSecureDesktopState());
}

function normalizeSessionId(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : value;
}

function sanitizeSession(raw) {
  const session = raw && typeof raw === 'object' ? raw : {};
  const metrics = session.metrics && typeof session.metrics === 'object' ? session.metrics : {};
  return {
    active: Boolean(session.active),
    id: normalizeSessionId(session.id),
    client: session.client ?? null,
    path: session.path ?? null,
    since: session.since ?? null,
    expiresAt: session.expiresAt ?? null,
    metrics: {
      bitrateKbps: Number.isFinite(metrics.bitrateKbps) ? metrics.bitrateKbps : null,
      rttMs: Number.isFinite(metrics.rttMs) ? metrics.rttMs : null,
      fps: Number.isFinite(metrics.fps) ? metrics.fps : null,
    },
    metricsHistory: Array.isArray(session.metricsHistory) ? session.metricsHistory.slice(-120) : [],
  };
}

function emptyNetwork() {
  return {
    lan: [],
    publicIp: null,
    nat: { class: null, checkedAt: null, source: null },
    listening: { tcp: [], udp: [] },
    ports: { tcp: [], udp: [] },
    otherListening: { tcp: 0, udp: 0 },
  };
}

function emptyComponents(port = null) {
  return [
    {
      id: 'sunshine',
      label: 'Sunshine',
      state: 'stopped',
      version: null,
      pid: null,
      port,
      detail: null,
      managed: false,
    },
    {
      id: 'agent',
      label: '账号代理',
      state: 'stopped',
      version: null,
      pid: null,
      port: null,
      detail: null,
      managed: false,
    },
    {
      id: 'guard',
      label: '虚拟屏驱动',
      state: 'unknown',
      version: null,
      pid: null,
      port: null,
      detail: null,
      managed: false,
    },
  ];
}

/** 非敏感的管理员会话摘要：只暴露是否登录与管理名/角色，绝不包含令牌。 */
function adminSummary(runtime) {
  const admin = runtime?.admin;
  if (admin && typeof admin.summaryForState === 'function') return admin.summaryForState();
  return { loggedIn: false, name: null, role: null };
}

/** 最小可用 state：用于首帧 / 采集异常兜底，字段齐全且全部为 null/空数组。 */
export function defaultState(runtime) {
  return {
    updatedAt: isoNow(),
    console: {
      version: runtime?.version ?? '0.1.0',
      startedAt: isoAt(runtime?.startedAt ?? Date.now()),
      pid: process.pid,
      dryRun: Boolean(runtime?.dryRun),
      // P1 服务模式：true = Sunshine 由受保护服务 PocaHostSvc 以 SYSTEM 托管。
      serviceMode: false,
    },
    host: {
      name: runtime?.settings?.deviceName ?? os.hostname(),
      phase: 'idle',
      online: false,
      service: { url: null, reachable: null, latencyMs: null, version: null, checkedAt: null },
      enrolled: null,
      port: runtime?.settings?.port ?? 47989,
    },
    components: emptyComponents(runtime?.settings?.port ?? 47989),
    display: { mode: 'physical', guardReady: false, monitors: [] },
    driver: null,
    network: emptyNetwork(),
    session: emptySession(),
    secureDesktop: secureDesktopSnapshot(runtime),
    admin: adminSummary(runtime),
    events: [],
  };
}

function mergeEvents(...groups) {
  const all = [];
  for (const group of groups) {
    if (Array.isArray(group)) all.push(...group);
  }
  all.sort((a, b) => (Date.parse(b?.ts ?? '') || 0) - (Date.parse(a?.ts ?? '') || 0));
  return all.slice(0, 100);
}

export class StateCollector {
  constructor({ runtime, controller }) {
    this.runtime = runtime;
    this.controller = controller;
    this.cache = {
      staticAt: 0,
      identity: { service: null, id: null },
      conf: parseSunshineConf(''),
      bin: { sunshine: false, agent: false, guard: false },
      serviceUrl: null,
      monitorsAt: 0,
      monitors: [],
      monitorsError: null,
      guardAt: 0,
      guard: { ready: null, detail: null, checkedAt: null },
      serviceAt: 0,
      service: { reachable: null, version: null, latencyMs: null, checkedAt: null, error: null },
      portsAt: 0,
      ports: { ok: false, entries: [], tcpListen: [], udpBind: [], error: null },
      procsAt: 0,
      procs: { ok: false, byName: { 'sunshine.exe': [], 'pocahost-agent.exe': [] }, error: null },
      logsAt: 0,
      agentParsed: parseAgentLogLines([]),
      sunshineParsed: parseSunshineLogLines([]),
      agentEvents: [],
      sunshineEvents: [],
      grant: { exists: false, meta: { sessionId: null, expiresAt: null } },
    };
    this.displayMode = null;
    this.state = null;
    this.timer = null;
    this.busy = false;
    this.inflight = { service: null, guard: null, monitors: null };
    this.metricsHistory = [];
    this.metricsSampleAt = 0;
    this.metricsSessionId = null;
    this.driverProbeTimer = null;
  }

  async init() {
    await this.safeStep(() => this.loadStatic());
    await this.safeStep(() => this.loadLogs());
    this.state = this.buildState();
    if (!this.runtime.dryRun) {
      await this.safeStep(() => this.loadSystem());
      await this.safeStep(() => this.loadGrant());
      this.state = this.buildState();
    }
    this.timer = setInterval(() => {
      this.refresh().catch(() => {});
    }, 1000);
    this.timer.unref?.();
    this.kickBackground(true);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.driverProbeTimer) clearTimeout(this.driverProbeTimer);
    this.driverProbeTimer = null;
  }

  async safeStep(fn) {
    try {
      await fn();
    } catch {
      /* 单步失败不影响其它采集 */
    }
  }

  async refresh() {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = Date.now();
      await this.safeStep(() => this.loadStatic(now));
      if (!this.runtime.dryRun) {
        if (now - this.cache.systemAt >= 2000) await this.safeStep(() => this.loadSystem(now));
        await this.safeStep(() => this.loadLogs(now));
        await this.safeStep(() => this.loadGrant(now));
        this.kickBackground(false);
      }
      this.state = this.buildState();
    } catch {
      this.state = this.state ?? defaultState(this.runtime);
    } finally {
      this.busy = false;
    }
  }

  async refreshNow() {
    await this.refresh();
    return this.getState();
  }

  getState() {
    // 每次读取都按当前控制器的 phase 与缓存重建一次（纯内存 + 轻量系统信息），
    // 保证动作返回后立刻 GET /api/state 或 SSE 推送不会再拿到旧 phase。
    this.state = this.buildState();
    // 管理会话摘要每次读取时现取：登录/登出后无需等待下一次状态采集。
    this.state.admin = adminSummary(this.runtime);
    return this.state;
  }

  async loadStatic(now = Date.now()) {
    if (now - this.cache.staticAt < 5000) return;
    this.cache.staticAt = now;
    const { paths, settings } = this.runtime;
    const { identity, conf } = await loadEnrollment(paths);
    this.cache.identity = identity;
    this.cache.conf = conf;
    const binDir = settings.binDir ?? '';
    this.cache.bin = {
      sunshine: Boolean(binDir) && existsFileSync(path.join(binDir, 'sunshine.exe')),
      agent: Boolean(binDir) && existsFileSync(path.join(binDir, 'pocahost-agent.exe')),
      guard: Boolean(binDir) && existsFileSync(path.join(binDir, 'poca-display-guard.exe')),
    };
    const url = settings.serverUrl ?? identity.service ?? null;
    if (url !== this.cache.serviceUrl) {
      this.cache.serviceUrl = url;
      this.cache.service = { reachable: null, version: null, latencyMs: null, checkedAt: null, error: null };
      this.cache.serviceAt = 0;
    }
  }

  async loadSystem(now = Date.now()) {
    if (now - this.cache.systemAt < 1500) return;
    this.cache.systemAt = now;
    const [ports, procs] = await Promise.all([collectPorts(), collectProcessInfo()]);
    this.cache.portsAt = now;
    this.cache.ports = ports;
    this.cache.procsAt = now;
    this.cache.procs = procs;
  }

  async loadLogs() {
    const { paths } = this.runtime;
    const [agentStat, sunshineStat, agentLines, sunshineLines] = await Promise.all([
      statSafe(paths.agentLog),
      statSafe(paths.sunshineLog),
      readTail(paths.agentLog, 240),
      readTail(paths.sunshineLog, 160),
    ]);
    const agentFallback = agentStat ? isoAt(agentStat.mtime) : null;
    const sunshineFallback = sunshineStat ? isoAt(sunshineStat.mtime) : null;
    this.cache.agentParsed = parseAgentLogLines(agentLines);
    this.cache.sunshineParsed = parseSunshineLogLines(sunshineLines);
    this.cache.agentEvents = agentLines
      .map((line) => parseLogLine(line, 'agent', agentFallback))
      .filter(Boolean)
      .slice(-80)
      .map((item) => ({ ts: item.ts, level: item.level, source: 'agent', message: item.text }));
    this.cache.sunshineEvents = sunshineLines
      .map((line) => parseLogLine(line, 'sunshine', sunshineFallback))
      .filter(Boolean)
      .slice(-40)
      .map((item) => ({ ts: item.ts, level: item.level, source: 'sunshine', message: item.text }));
    this.cache.logsAt = Date.now();
  }

  async loadGrant() {
    const { paths } = this.runtime;
    const st = await statSafe(paths.grantFile);
    if (!st || !st.isFile()) {
      this.cache.grant = { exists: false, meta: { sessionId: null, expiresAt: null } };
      return;
    }
    const text = await readTextSafe(paths.grantFile);
    this.cache.grant = { exists: true, meta: extractGrantMeta(text) };
  }

  currentServiceUrl() {
    return this.cache.serviceUrl;
  }

  effectivePort() {
    return this.cache.conf?.port ?? this.runtime.settings.port ?? 47989;
  }

  kickBackground(force) {
    const now = Date.now();
    const { settings } = this.runtime;

    if (!this.inflight.monitors && (force || now - this.cache.monitorsAt > 10000)) {
      this.cache.monitorsAt = now;
      this.inflight.monitors = collectMonitors(this.runtime.paths.monitorsScript, settings.binDir)
        .then((result) => {
          this.cache.monitors = result.monitors ?? [];
          this.cache.monitorsError = result.error ?? null;
        })
        .catch(() => {})
        .finally(() => {
          this.inflight.monitors = null;
        });
    }

    if (!this.inflight.guard && (force || now - this.cache.guardAt > 60000)) {
      this.cache.guardAt = now;
      this.inflight.guard = probeGuard(settings.binDir)
        .then((result) => {
          this.cache.guard = result;
        })
        .catch(() => {})
        .finally(() => {
          this.inflight.guard = null;
        });
    }

    const url = this.cache.serviceUrl;
    if (url && !this.inflight.service && (force || now - this.cache.serviceAt > 30000)) {
      this.cache.serviceAt = now;
      this.inflight.service = probeService(url)
        .then((result) => {
          this.cache.service = result;
        })
        .catch(() => {})
        .finally(() => {
          this.inflight.service = null;
        });
    }
  }

  /** /api/service/check 与上线后的主动探测。 */
  async checkService() {
    if (this.runtime.dryRun) return this.controller.checkService();
    const url = this.currentServiceUrl();
    if (!url) {
      return { ok: true, reachable: false, version: null, latencyMs: null, error: '未配置服务端地址' };
    }
    const probe = await probeService(url);
    this.cache.service = probe;
    this.cache.serviceUrl = url;
    this.cache.serviceAt = Date.now();
    this.state = this.buildState();
    return {
      ok: true,
      reachable: probe.reachable,
      version: probe.version,
      latencyMs: probe.latencyMs,
      error: probe.error ?? null,
    };
  }

  /** /api/guard/probe。 */
  async probeGuardNow() {
    if (this.runtime.dryRun) return this.controller.probeGuard();
    const guard = await probeGuard(this.runtime.settings.binDir);
    this.cache.guard = guard;
    this.cache.guardAt = Date.now();
    this.state = this.buildState();
    return { ok: true, ready: guard.ready, detail: guard.detail ?? '' };
  }

  /** 设置保存后强制重新读取状态文件与网络探测缓存。 */
  notifySettingsChanged() {
    this.cache.staticAt = 0;
    this.cache.systemAt = 0;
    this.cache.procsAt = 0;
    this.cache.serviceAt = 0;
    this.cache.monitorsAt = 0;
    this.cache.guardAt = 0;
  }

  /** 驱动状态变化（安装/启用/禁用/下载）后强制刷新探针与显示器列表。 */
  notifyDriverChanged() {
    this.cache.guardAt = 0;
    this.cache.monitorsAt = 0;
    this.kickBackground(true);
    // 设备状态刚变化时 Windows 的显示枚举/探针可能还没稳定，3.5s 后再补一次。
    if (this.driverProbeTimer) clearTimeout(this.driverProbeTimer);
    this.driverProbeTimer = setTimeout(() => {
      this.cache.guardAt = 0;
      this.cache.monitorsAt = 0;
      this.kickBackground(true);
    }, 3500);
    this.driverProbeTimer.unref?.();
  }

  setDisplayMode(mode) {
    this.displayMode = mode;
    this.state = this.buildState();
  }

  /** GET /api/logs?source=&lines= */
  async getLogs(source, lines) {
    if (this.runtime.dryRun) return this.controller.logs(source, lines);
    if (source === 'console') {
      // 事件存储为新→旧；日志面板与其它来源保持一致，按时间升序返回。
      const list = this.runtime.events.list(lines).slice().reverse();
      return {
        source,
        lines: list.map((event) => ({ ts: event.ts, level: event.level, text: event.message })),
      };
    }
    const fileMap = {
      agent: this.runtime.paths.agentLog,
      sunshine: this.runtime.paths.sunshineLog,
      guard: this.runtime.paths.guardLog,
    };
    const file = fileMap[source];
    if (!file) throw new HttpError(400, 'invalid_source', `未知日志来源：${source}`);
    const stat = await statSafe(file);
    const fallbackTs = stat ? isoAt(stat.mtime) : null;
    const rawLines = await readTail(file, lines);
    const parsed = rawLines
      .map((line) => parseLogLine(line, source, fallbackTs))
      .filter(Boolean)
      .slice(-lines);
    return { source, lines: parsed };
  }

  buildState() {
    const base = {
      updatedAt: isoNow(),
      console: {
        version: this.runtime.version,
        startedAt: isoAt(this.runtime.startedAt),
        pid: process.pid,
        dryRun: Boolean(this.runtime.dryRun),
        // 组件状态以 controller 为准：服务模式下 Sunshine 由 PocaHostSvc 托管。
        serviceMode: Boolean(this.controller?.serviceMode),
      },
    };
    try {
      return this.runtime.dryRun ? this.buildDryState(base) : this.buildRealState(base);
    } catch (error) {
      const message = errorText(error);
      if (message !== this.lastBuildError) {
        this.lastBuildError = message;
        process.stderr.write(`[console] state 构建失败，降级为基础状态：${message}\n`);
      }
      return { ...defaultState(this.runtime), console: base.console };
    }
  }

  describeDriver(driver) {
    if (!driver) return null;
    if (driver.state === 'not-installed') return '未安装虚拟屏驱动（可在显示页下载安装）';
    if (driver.state === 'staged') return '驱动包已安装，尚未创建虚拟显示器（可在显示页安装）';
    if (driver.device && driver.device.status === 'problem') {
      return `驱动设备异常（状态 ${driver.device.status}，代码 ${driver.device.problemCode ?? '未知'}）`;
    }
    if (driver.state === 'installed-disabled') return '虚拟屏驱动已禁用（可在显示页启用）';
    if (driver.updateAvailable) return '虚拟屏驱动有新版本可下载（当前显示页仍使用已安装版本）';
    return driver.readyDetail ?? null;
  }

  buildDryState(base) {
    const settings = this.runtime.settings;
    const snap = this.controller.snapshot();
    const driverSnap = safe(() => this.runtime.driver?.snapshot() ?? null, null);
    const port = this.effectivePort();
    // dry-run 的模拟登记优先于真实 device.json（验收时不读写真实身份）。
    const identity = this.runtime.dryEnrollment ?? this.cache.identity;
    const state = {
      ...base,
      host: {
        name: settings.deviceName,
        phase: snap.phase ?? 'idle',
        online: snap.phase === 'online',
        service: snap.service ?? {
          url: this.currentServiceUrl(),
          reachable: true,
          latencyMs: 31,
          version: DRY_SERVICE_VERSION,
          checkedAt: isoNow(),
        },
        enrolled:
          identity?.id != null
            ? { deviceId: String(identity.id), name: settings.deviceName, service: identity.service }
            : null,
        port,
      },
      components: [
        {
          id: 'sunshine',
          label: 'Sunshine',
          state: snap.componentStates?.sunshine ?? 'stopped',
          version: DRY_SUNSHINE_VERSION,
          pid: snap.managedPids?.sunshine ?? null,
          port,
          detail: null,
          managed: true,
        },
        {
          id: 'agent',
          label: '账号代理',
          state: snap.componentStates?.agent ?? 'stopped',
          version: AGENT_VERSION,
          pid: snap.managedPids?.agent ?? null,
          port: null,
          detail: null,
          managed: true,
        },
        {
          id: 'guard',
          label: '虚拟屏驱动',
          state: driverSnap ? (driverSnap.ready ? 'ready' : 'not-ready') : snap.guard?.ready ? 'ready' : 'not-ready',
          version: null,
          pid: null,
          port: null,
          detail: this.describeDriver(driverSnap) ?? snap.guard?.detail ?? null,
          managed: false,
        },
      ],
      display: {
        mode: snap.displayMode ?? this.displayMode ?? 'physical',
        guardReady: driverSnap ? Boolean(driverSnap.ready) : Boolean(snap.guard?.ready),
        monitors: snap.monitors ?? [],
      },
      driver: driverSnap,
      network: snap.network ?? emptyNetwork(),
      session: sanitizeSession(snap.session),
      secureDesktop: secureDesktopSnapshot(this.runtime),
      events: mergeEvents(this.runtime.events.list(100), snap.events ?? []),
    };
    return state;
  }

  buildRealState(base) {
    const settings = this.runtime.settings;
    const port = this.effectivePort();
    const identity = this.cache.identity;
    const snap = this.controller.snapshot();
    const service = this.cache.service;
    const serviceUrl = this.currentServiceUrl();
    const serviceView = {
      url: serviceUrl,
      reachable: service.reachable ?? null,
      latencyMs: service.latencyMs ?? null,
      version: service.version ?? null,
      checkedAt: service.checkedAt ?? null,
    };
    const agentRunning = snap.componentStates?.agent === 'running';
    const online = snap.phase === 'online' && agentRunning && serviceView.reachable !== false;
    const driverSnap = safe(
      () =>
        this.runtime.driver?.snapshot({
          ready: this.cache.guard.ready ?? null,
          detail: this.cache.guard.detail ?? null,
        }) ?? null,
      null,
    );

    return {
      ...base,
      host: {
        name: settings.deviceName ?? os.hostname(),
        phase: snap.phase ?? 'idle',
        online,
        service: serviceView,
        enrolled:
          identity?.id != null
            ? { deviceId: String(identity.id), name: settings.deviceName, service: identity.service }
            : null,
        port,
      },
      components: safe(() => this.buildComponents(snap, port, driverSnap), emptyComponents(port)),
      display: safe(() => this.buildDisplay(snap, driverSnap), {
        mode: this.displayMode ?? 'physical',
        guardReady: false,
        monitors: [],
      }),
      driver: driverSnap,
      network: safe(() => this.buildNetwork(port), emptyNetwork()),
      session: safe(() => this.buildSession(snap, port), emptySession()),
      secureDesktop: secureDesktopSnapshot(this.runtime),
      events: safe(
        () => mergeEvents(this.runtime.events.list(100), this.cache.agentEvents, this.cache.sunshineEvents),
        [],
      ),
    };
  }

  buildComponents(snap, port, driverSnap = null) {
    const settings = this.runtime.settings;
    const managedPids = snap.managedPids ?? {};
    const states = snap.componentStates ?? {};
    const details = snap.componentDetails ?? {};
    const byName = this.cache.procs?.byName ?? {};
    const sunshineExternal = (byName['sunshine.exe'] ?? []).filter((p) => p.pid !== managedPids.sunshine);
    const agentExternal = (byName['pocahost-agent.exe'] ?? []).filter((p) => p.pid !== managedPids.agent);

    const sunshineState = this.pickState(states.sunshine, sunshineExternal.length > 0);
    const agentState = this.pickState(states.agent, agentExternal.length > 0);

    const externalNote = (list) => (list.length ? `外部进程 PID ${list.map((p) => p.pid).join('、')}（只读，不受控制）` : null);
    const sunshineDetail = details.sunshine
      ?? externalNote(sunshineExternal)
      ?? (settings.binDir && !this.cache.bin.sunshine ? `未找到 ${settings.binDir}\\sunshine.exe` : null);
    const agentDetail = details.agent
      ?? externalNote(agentExternal)
      ?? (settings.binDir && !this.cache.bin.agent ? `未找到 ${settings.binDir}\\pocahost-agent.exe` : null);

    const sunshinePid = managedPids.sunshine ?? sunshineExternal[0]?.pid ?? null;
    const agentPid = managedPids.agent ?? agentExternal[0]?.pid ?? null;

    const guardReady = driverSnap?.ready != null ? Boolean(driverSnap.ready) : this.cache.guard.ready;
    const guardState = guardReady === true ? 'ready' : guardReady === false ? 'not-ready' : 'unknown';

    return [
      {
        id: 'sunshine',
        label: 'Sunshine',
        state: sunshineState,
        version: this.cache.sunshineParsed?.version ?? null,
        pid: sunshinePid,
        port,
        detail: sunshineDetail,
        managed: Boolean(managedPids.sunshine),
      },
      {
        id: 'agent',
        label: '账号代理',
        state: agentState,
        version: this.cache.bin.agent ? AGENT_VERSION : null,
        pid: agentPid,
        port: null,
        detail: agentDetail,
        managed: Boolean(managedPids.agent),
      },
      {
        id: 'guard',
        label: '虚拟屏驱动',
        state: guardState,
        version: null,
        pid: null,
        port: null,
        detail: this.describeDriver(driverSnap) ?? this.cache.guard.detail ?? null,
        managed: false,
      },
    ];
  }

  pickState(controllerState, hasExternal) {
    if (['running', 'starting', 'stopping', 'error'].includes(controllerState)) return controllerState;
    if (hasExternal) return 'running';
    return 'stopped';
  }

  buildDisplay(snap = {}, driverSnap = null) {
    const monitors = this.cache.monitors ?? [];
    // 在线时以控制器实际启动的模式为准；离线时展示下次上线将使用的模式。
    const mode =
      snap.displayMode ?? this.displayMode ?? (monitors.some((m) => m.virtual) ? 'virtual' : 'physical');
    const guardReady =
      driverSnap?.ready != null ? Boolean(driverSnap.ready) : this.cache.guard.ready === true;
    return {
      mode,
      guardReady,
      monitors,
    };
  }

  buildNetwork(port) {
    const summary = summarizePorts(this.cache.ports, port);
    return {
      lan: collectLan(),
      publicIp: this.cache.agentParsed?.publicIp ?? null,
      nat: {
        class: this.cache.agentParsed?.localNat ?? null,
        checkedAt: this.cache.agentParsed?.natAt ?? null,
        source: this.cache.agentParsed?.localNat ? 'agent.log' : null,
      },
      listening: summary.listening,
      ports: summary.ports,
      otherListening: summary.otherListening,
    };
  }

  buildSession(snap) {
    if (snap.phase !== 'online' || snap.componentStates?.agent !== 'running') return emptySession();
    const grant = this.cache.grant;
    // 票据是会话是否有效的权威来源：agent.log 里上一次连接留下的 [session] 行不能算会话。
    if (!grant.exists) return emptySession();
    const parsed = this.cache.agentParsed;
    const current = parsed?.session;
    if (!current || current.ended) return emptySession();
    if (String(grant.meta.sessionId ?? '') !== String(current.id)) return emptySession();
    const expiresAt = isoFromUnixSeconds(grant.meta.expiresAt);
    const metrics = this.sessionMetrics();
    return {
      active: true,
      id: current.id,
      client: null,
      path: current.path ?? null,
      since: current.since ?? null,
      expiresAt,
      metrics,
      metricsHistory: this.sampleMetrics(current.id, metrics),
    };
  }

  /**
   * 真实会话指标：bitrate/fps 来自 sunshine.log 本场的编码参数；rtt 目前没有可用的
   * 本地来源（agent 只把打洞 RTT 上报给账号服务），保持 null 而不是编造读数。
   */
  sessionMetrics() {
    const sunshine = this.cache.sunshineParsed;
    const bitrateKbps = Number.isFinite(sunshine?.bitrateKbps) && sunshine.bitrateKbps > 0 ? sunshine.bitrateKbps : null;
    const fps = Number.isFinite(sunshine?.fps) && sunshine.fps > 0 ? sunshine.fps : null;
    return { bitrateKbps, rttMs: null, fps };
  }

  /** 会话指标历史：同一会话每 2s 采一点，最多 120 点；换会话即清零。 */
  sampleMetrics(sessionId, metrics) {
    if (this.metricsSessionId !== sessionId) {
      this.metricsSessionId = sessionId;
      this.metricsHistory = [];
      this.metricsSampleAt = 0;
    }
    const now = Date.now();
    if (now - this.metricsSampleAt < 2000) return this.metricsHistory;
    this.metricsSampleAt = now;
    this.metricsHistory.push({
      t: isoAt(now), // 与事件流一致的秒级时间戳，前端按本地时间格式化
      bitrateKbps: metrics.bitrateKbps,
      rttMs: metrics.rttMs,
      fps: metrics.fps,
    });
    if (this.metricsHistory.length > 120) this.metricsHistory.splice(0, this.metricsHistory.length - 120);
    return this.metricsHistory;
  }
}
