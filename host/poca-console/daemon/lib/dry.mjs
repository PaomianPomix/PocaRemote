// dry-run 模拟控制器：不启动 / 不杀真实进程，也不读取真实日志。
// 供前端联调与视觉 QA：POST /api/host/start 后 starting -> online（约 1.2s），
// online 期间输出模拟会话与码率/延迟序列；stop 回到 idle。
import { HttpError, isoAt, isoNow, sleep } from './util.mjs';
import { normalizeDisplayMode } from './controller.mjs';
import { expectedPorts } from './parsers.mjs';
import { DRY_SUNSHINE_VERSION } from './state.mjs';

const DRY_SERVICE_VERSION = '0.2.3-p2p2';
const SIM_SESSION_ID = 87;
const SIM_CLIENT = 'Pixel 8 Pro';
const PRIMARY_MONITOR = { id: '\\\\.\\DISPLAY1', name: 'PG27UCDM', width: 2560, height: 1440, hz: 165, primary: true, virtual: false };
const VIRTUAL_MONITOR = { id: 'MONITOR\\MttVDD\\5&9f4c', name: 'MttVDD', width: 2560, height: 1440, hz: 165, primary: false, virtual: true };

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

export class DryRunController {
  constructor(runtime) {
    this.runtime = runtime;
    this.phase = 'idle';
    this.lastError = null;
    this.phaseStartedAt = Date.now();
    this.sunshineState = 'stopped';
    this.agentState = 'stopped';
    this.session = emptySession();
    this.metricsTimer = null;
    this.stopPromise = null;
    this.displayMode = 'physical';
    this.service = {
      url: this.runtime.settings.serverUrl ?? null,
      reachable: true,
      latencyMs: 31,
      version: DRY_SERVICE_VERSION,
      checkedAt: isoNow(),
    };
    this.guard = {
      ready: true,
      detail: 'READY: 虚拟屏驱动就绪（dry-run 模拟）',
      checkedAt: isoNow(),
    };
    this.monitors = [PRIMARY_MONITOR];
  }

  snapshot() {
    return {
      phase: this.phase,
      lastError: this.lastError,
      managedPids: {
        sunshine: this.phase === 'online' || this.phase === 'starting' || this.phase === 'stopping' ? 41000 : null,
        agent: this.phase === 'online' ? 41024 : null,
      },
      componentStates: { sunshine: this.sunshineState, agent: this.agentState },
      componentDetails: { sunshine: null, agent: null },
      service: { ...this.service },
      guard: { ...this.guard },
      session: JSON.parse(JSON.stringify(this.session)),
      monitors: this.monitors.map((monitor) => ({ ...monitor })),
      displayMode: this.displayMode,
      network: this.buildNetwork(),
      events: this.buildSyntheticEvents(),
    };
  }

  buildNetwork() {
    const online = this.phase === 'online';
    const port = this.runtime.settings.port ?? 47989;
    const ports = expectedPorts(port);
    return {
      lan: [{ iface: '以太网', ip: '192.168.1.23', prefix: 24 }],
      publicIp: '203.0.113.24',
      nat: {
        class: online ? 'edm-linear' : null,
        checkedAt: online ? isoNow() : null,
        source: 'dry-run',
      },
      listening: online ? { tcp: ports.tcp, udp: ports.udp.slice(0, 3) } : { tcp: [], udp: [] },
      ports,
      otherListening: { tcp: online ? 2 : 0, udp: online ? 10 : 0 },
    };
  }

  buildSyntheticEvents() {
    if (this.phase !== 'online') return [];
    const ts = isoAt(this.phaseStartedAt + 1000);
    return [
      { ts, level: 'info', source: 'agent', message: `[session] installed id=${SIM_SESSION_ID}` },
      { ts, level: 'info', source: 'agent', message: `[p2p] id=${SIM_SESSION_ID} local-nat=edm-linear` },
      { ts, level: 'info', source: 'agent', message: `[p2p] id=${SIM_SESSION_ID} peer-check=direct` },
      { ts, level: 'info', source: 'agent', message: `[p2p] id=${SIM_SESSION_ID} path=udp-quic-direct ready` },
    ];
  }

  async start({ displayMode, allowPrivacy = false } = {}) {
    if (this.phase !== 'idle' && this.phase !== 'error') {
      throw new HttpError(409, 'host_busy', `当前状态为 ${this.phase}，不能重复上线`);
    }
    if (this.runtime.driver?.isBusy?.()) {
      throw new HttpError(409, 'driver_busy', '虚拟屏驱动操作进行中，请等待操作结束后再上线');
    }
    const mode =
      displayMode == null
        ? allowPrivacy
          ? 'privacy'
          : this.displayMode
        : normalizeDisplayMode(displayMode, allowPrivacy);
    this.displayMode = mode;
    this.monitors = mode === 'physical'
      ? [PRIMARY_MONITOR]
      : [{ ...PRIMARY_MONITOR, primary: false }, { ...VIRTUAL_MONITOR, primary: true }];
    this.phase = 'starting';
    this.lastError = null;
    this.phaseStartedAt = Date.now();
    this.sunshineState = 'starting';
    this.agentState = 'starting';
    this.runtime.events.add({ source: 'console', level: 'info', message: 'dry-run：开始上线（模拟）' });

    await sleep(450);
    this.sunshineState = 'running';
    await sleep(750);
    this.agentState = 'running';
    this.startSession();
    this.phase = 'online';
    this.metricsTimer = setInterval(() => this.sampleMetrics(), 1000);
    this.metricsTimer.unref?.();
    this.runtime.events.add({ source: 'console', level: 'info', message: 'dry-run：已上线（模拟会话已建立）' });
    return { ok: true, phase: 'online' };
  }

  startSession() {
    const now = Date.now();
    this.session = {
      active: true,
      id: SIM_SESSION_ID,
      client: SIM_CLIENT,
      path: 'p2p-direct',
      since: isoAt(now),
      expiresAt: isoAt(now + 2 * 60 * 60 * 1000),
      metrics: { bitrateKbps: null, rttMs: null, fps: null },
      metricsHistory: [],
    };
    this.sampleMetrics();
  }

  sampleMetrics() {
    if (!this.session?.active) return;
    const t = Date.now();
    const bitrateKbps = Math.round(21000 + 3200 * Math.sin(t / 9000) + (Math.random() * 600 - 300));
    const rttMs = Math.max(8, Math.round(20 + 9 * Math.sin(t / 7000) + (Math.random() * 6 - 3)));
    const fps = 60;
    this.session.metrics = { bitrateKbps, rttMs, fps };
    this.session.metricsHistory.push({ t: isoNow(), bitrateKbps, rttMs, fps });
    if (this.session.metricsHistory.length > 60) {
      this.session.metricsHistory = this.session.metricsHistory.slice(-60);
    }
  }

  endSession() {
    this.session = emptySession();
  }

  async stop() {
    if (this.phase === 'idle') return { ok: true, phase: 'idle' };
    if (this.phase === 'starting') throw new HttpError(409, 'host_busy', '上线进行中，暂不能下线');
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      this.phase = 'stopping';
      this.runtime.events.add({ source: 'console', level: 'info', message: 'dry-run：开始下线（模拟）' });
      if (this.metricsTimer) {
        clearInterval(this.metricsTimer);
        this.metricsTimer = null;
      }
      this.sunshineState = 'stopping';
      this.agentState = 'stopping';
      await sleep(250);
      this.endSession();
      await sleep(250);
      this.sunshineState = 'stopped';
      this.agentState = 'stopped';
      this.phase = 'idle';
      this.runtime.events.add({ source: 'console', level: 'info', message: 'dry-run：已下线（模拟）' });
      return { ok: true, phase: 'idle' };
    })();
    try {
      return await this.stopPromise;
    } finally {
      this.stopPromise = null;
    }
  }

  async disconnect() {
    this.endSession();
    this.runtime.events.add({ source: 'console', level: 'info', message: 'dry-run：会话已断开（模拟）' });
    return { ok: true };
  }

  async checkService() {
    this.service = {
      url: this.runtime.settings.serverUrl ?? null,
      reachable: true,
      latencyMs: 26 + Math.round(Math.random() * 12),
      version: DRY_SERVICE_VERSION,
      checkedAt: isoNow(),
    };
    return {
      ok: true,
      reachable: true,
      version: this.service.version,
      latencyMs: this.service.latencyMs,
      error: null,
    };
  }

  async probeGuard() {
    const driverSnap = this.runtime.driver?.snapshot?.() ?? null;
    const ready = driverSnap ? Boolean(driverSnap.ready) : true;
    const detail = ready
      ? 'READY: 虚拟屏驱动已启用（dry-run 模拟）'
      : 'UNAVAILABLE: 虚拟屏驱动未启用（dry-run 模拟）';
    this.guard = { ready, detail, checkedAt: isoNow() };
    return { ok: true, ready, detail };
  }

  setDisplayMode(mode) {
    const next = normalizeDisplayMode(mode);
    this.displayMode = next;
    this.monitors = next === 'physical'
      ? [PRIMARY_MONITOR]
      : [{ ...PRIMARY_MONITOR, primary: false }, { ...VIRTUAL_MONITOR, primary: true }];
    return { ok: true, mode: next, applied: this.phase === 'online' };
  }

  async shutdown() {
    if (this.metricsTimer) clearInterval(this.metricsTimer);
    this.metricsTimer = null;
    this.phase = 'idle';
    this.endSession();
  }

  /** dry-run 的 /api/logs：生成可信的模拟日志，不读取真实 AccountHost 日志。 */
  logs(source, lines) {
    const now = isoNow();
    const port = this.runtime.settings.port ?? 47989;
    const sid = this.session?.id ?? String(SIM_SESSION_ID);
    const online = this.phase === 'online';
    const agent = [
      `[conn] connected to wss://${this.runtime.settings.serverUrl?.replace(/^https:\/\//, '') ?? 'service.example'}/api/ws`,
      `[session] installed id=${sid}`,
      `[p2p] id=${sid} local-nat=edm-linear`,
      `[p2p] id=${sid} peer-check=direct`,
      `[p2p] id=${sid} path=udp-quic-direct ready`,
    ].map((text) => ({ ts: now, level: 'info', text }));
    const sunshine = [
      `Info: Sunshine version: ${DRY_SUNSHINE_VERSION} commit: dry-run`,
      `Info: config: 'port' = ${port}`,
      `Info: New streaming session started [active sessions: ${online ? 1 : 0}]`,
      online ? 'Info: CLIENT CONNECTED' : 'Info: CLIENT DISCONNECTED',
    ].map((text) => ({ ts: now, level: 'info', text }));
    const guard = [
      'READY: 虚拟屏驱动就绪（dry-run 模拟）',
      'one dedicated detached Amyuni usbmmIdd/MttVDD target; attach/detach only',
    ].map((text) => ({ ts: now, level: 'info', text }));
    // EventStore.list 是新→旧；日志面板需要旧→新，这里反转为时间升序。
    const consoleLimit = Math.max(1, Math.min(200, Number(lines) || 200));
    const consoleLines = this.runtime.events
      .list(consoleLimit)
      .slice()
      .reverse()
      .map((event) => ({ ts: event.ts, level: event.level, text: event.message }));
    const sourceLines = source === 'sunshine' ? sunshine : source === 'guard' ? guard : source === 'console' ? consoleLines : agent;
    return { source, lines: sourceLines.slice(-lines) };
  }

  get managedPids() {
    return this.snapshot().managedPids;
  }
}

export const _internal = { SIM_SESSION_ID, SIM_CLIENT };
