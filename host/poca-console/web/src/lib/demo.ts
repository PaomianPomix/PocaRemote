// 开发/视觉评审用的离线演示数据源。
// 只有当 URL 带 ?demo=idle|online|session（或 Vite DEV 下控制守护不可达）时才启用；
// 生产构建不会把演示数据当成真实状态：无法连接守护时 UI 显示「未连接」。
import type {
  ActionName,
  ActionResult,
  AdminActiveSession,
  AdminAuditRow,
  AdminCapEntry,
  AdminCapMatrix,
  AdminDevice,
  AdminGroup,
  AdminRole,
  AdminSessionInfo,
  AdminUser,
  CapabilityKind,
  CapabilityState,
  ComponentInfo,
  ConsoleEvent,
  ConsoleSettings,
  ConsoleState,
  DisplayMode,
  DriverDevice,
  DriverInfo,
  DriverMirror,
  DriverOperation,
  DriverPackage,
  HistoryPoint,
  Level,
  MonitorInfo,
  SecureDesktopInfo,
  SessionInfo,
} from "./types";
import { nowIso } from "./format";

export type DemoMode = "idle" | "online" | "session";

/** demo 可模拟的驱动状态；update-available 落到 installed-enabled + updateAvailable。 */
export type DemoDriverState =
  | "not-installed"
  | "staged"
  | "installed-disabled"
  | "installed-enabled"
  | "update-available";

export const DEMO_DRIVER_STATES: DemoDriverState[] = [
  "not-installed",
  "staged",
  "installed-disabled",
  "installed-enabled",
  "update-available",
];

const DRIVER_VERSION = "25.7.23";
const DRIVER_INF_VERSION = "12/24/2024 11.30.4.434";
const DRIVER_OLD_VERSION = "12/24/2023 10.20.3.1";
const DRIVER_PACKAGE_SIZE = 132118;
const DRIVER_PACKAGE_SHA256 =
  "e24210692b442b39af763536330ce78b423f19342b7a7792c26de3944e418b3a";
const NEFCON_SHA256 =
  "a15557da24a9efca203158de3b43b0eaf982db231f0194031f1ed428bc13e669";

const DRIVER_MIRRORS: DriverMirror[] = [
  { id: "gh-proxy.com", name: "gh-proxy.com", url: "https://gh-proxy.com/{url}" },
  { id: "ghfast.top", name: "ghfast.top", url: "https://ghfast.top/{url}" },
  { id: "ghproxy.net", name: "ghproxy.net", url: "https://ghproxy.net/{url}" },
];

function driverIdleOperation(): DriverOperation {
  return {
    kind: null,
    phase: "idle",
    progress: null,
    message: null,
    asset: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
}

function driverPackage(): DriverPackage {
  return {
    arch: "x64",
    version: DRIVER_VERSION,
    path: "C:\\Users\\user\\AppData\\Local\\PocaRemote\\Console\\driver\\VirtualDisplayDriver-x64.Driver.Only.zip",
    sizeBytes: DRIVER_PACKAGE_SIZE,
    sha256: DRIVER_PACKAGE_SHA256,
    verified: true,
    downloadedAt: localIso(-8 * 60_000),
    source: "direct",
  };
}

function driverDevice(enabled: boolean): DriverDevice {
  return {
    instanceId: "ROOT\\DISPLAY\\0001",
    description: "Virtual Display Driver",
    provider: "MikeTheTech",
    status: enabled ? "started" : "disabled",
    problemCode: enabled ? null : 22,
    enabled,
  };
}

function driverMirrorName(settings: ConsoleSettings): string {
  const custom = settings.driverMirror?.trim();
  if (custom) {
    try {
      return new URL(custom).host || custom;
    } catch {
      return custom;
    }
  }
  return DRIVER_MIRRORS[0].name;
}

function buildDriver(
  state: DemoDriverState,
  settings: ConsoleSettings,
  operation: DriverOperation,
): DriverInfo {
  const installed = state !== "not-installed" && state !== "staged";
  const updateAvailable = state === "update-available";
  const enabled = state === "installed-enabled" || updateAvailable;
  const cached = state !== "not-installed";
  const mode = settings.driverSource ?? "auto";
  return {
    id: "mttvdd",
    name: "Virtual Display Driver",
    project: "VirtualDrivers/Virtual-Display-Driver",
    license: "MIT",
    version: DRIVER_VERSION,
    installed,
    installedVersion: installed
      ? updateAvailable
        ? DRIVER_OLD_VERSION
        : DRIVER_INF_VERSION
      : null,
    updateAvailable,
    state: state === "update-available" ? "installed-enabled" : state,
    device: installed ? driverDevice(enabled) : null,
    ready: enabled,
    readyDetail: enabled
      ? "READY: one dedicated detached Amyuni usbmmIdd/MttVDD target; attach/detach only"
      : installed
        ? "device disabled: ROOT\\DISPLAY\\0001"
        : "driver not installed",
    package: cached ? driverPackage() : null,
    nefcon: {
      version: "1.14.0",
      cached,
      sha256: NEFCON_SHA256,
      source: cached ? "direct" : null,
    },
    source: {
      mode,
      customMirror: settings.driverMirror ?? null,
      effectiveMirror: mode === "mirror" ? driverMirrorName(settings) : null,
    },
    mirrors: DRIVER_MIRRORS,
    otherVirtualAdapters: [],
    operation,
  };
}

const BASE_TIME = Date.now();

let seed = 20261123;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

function localIso(offsetMs: number): string {
  const d = new Date(BASE_TIME + offsetMs);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, "0");
  return `${new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

const MONITOR_PRIMARY: MonitorInfo = {
  id: "MONITOR\\PG27UCDM\\5&1a2b",
  name: "PG27UCDM",
  width: 2560,
  height: 1440,
  hz: 165,
  primary: true,
  virtual: false,
};

const MONITOR_VIRTUAL: MonitorInfo = {
  id: "MONITOR\\MttVDD\\5&9f4c",
  name: "MttVDD",
  width: 2560,
  height: 1440,
  hz: 165,
  primary: false,
  virtual: true,
};

function baseComponents(online: boolean, driverReady: boolean): ComponentInfo[] {
  return [
    {
      id: "sunshine",
      label: "Sunshine",
      state: online ? "running" : "stopped",
      version: "v0.23.1-poca",
      pid: online ? 28412 : null,
      port: 47989,
      detail: online ? "127.0.0.1:47989" : null,
    },
    {
      id: "agent",
      label: "账号代理",
      state: online ? "running" : "stopped",
      version: "pocahost-agent/0.2.3-p2p2",
      pid: online ? 28460 : null,
      port: null,
      detail: online ? "wss://example.test/api/ws" : null,
    },
    {
      id: "guard",
      label: "虚拟屏驱动",
      state: driverReady ? "ready" : "not-ready",
      version: null,
      pid: null,
      port: null,
      detail: driverReady
        ? "one dedicated detached Amyuni usbmmIdd/MttVDD target; attach/detach only"
        : "MttVDD 驱动未启用",
    },
  ];
}

function history(n: number): HistoryPoint[] {
  const out: HistoryPoint[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const wave = Math.sin((n - i) / 6.5) * 900 + Math.sin((n - i) / 2.3) * 220;
    out.push({
      t: localIso(-i * 1000),
      bitrateKbps: Math.round(6200 + wave + rnd() * 320),
      rttMs: Math.round((31 + rnd() * 9) * 10) / 10,
    });
  }
  return out;
}

function idleSession(): SessionInfo {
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

/** 演示用安全桌面快照：?demo=...&secure=1 时 active，便于视觉验收全局提示条。 */
function secureDesktopInfo(active: boolean): SecureDesktopInfo {
  return {
    active,
    desktop: active ? "Winlogon" : "Default",
    reason: active ? "winlogon" : "default",
    since: active ? localIso(-8000) : null,
    checkedAt: localIso(-1200),
    error: 0,
  };
}

function liveSession(): SessionInfo {
  const h = history(60);
  return {
    active: true,
    id: 86,
    client: "Xiaomi 14 · 5G",
    path: "relay",
    since: localIso(-4 * 60_000 - 12_000),
    expiresAt: localIso(6 * 60_000 - 12_000),
    metrics: { bitrateKbps: h[h.length - 1].bitrateKbps, rttMs: h[h.length - 1].rttMs, fps: 60 },
    metricsHistory: h,
  };
}

function ev(offsetMs: number, source: string, level: Level, message: string): ConsoleEvent {
  return { ts: localIso(offsetMs), level, source, message };
}

function baseEvents(online: boolean): ConsoleEvent[] {
  const idle: ConsoleEvent[] = [
    ev(-11 * 60_000, "console", "info", "控制台就绪"),
    ev(-11 * 60_000, "guard", "info", "READY: one dedicated detached Amyuni usbmmIdd/MttVDD target"),
    ev(-9 * 60_000, "console", "info", "设备已登记 · account.example.com"),
    ev(-3 * 60_000, "service", "info", "账号服务 0.2.3-p2p2 · 38 ms"),
  ];
  if (!online) return idle;
  return [
    ...idle,
    ev(-40_000, "console", "info", "上线请求已接受"),
    ev(-38_000, "sunshine", "info", "Sunshine 就绪 · 127.0.0.1:47989"),
    ev(-36_000, "agent", "info", "[conn] connected to wss://example.test/api/ws"),
    ev(-33_000, "agent", "info", "[session] installed id=86"),
    ev(-30_000, "agent", "warn", "[p2p] id=86 peer-check=relay"),
    ev(-28_000, "agent", "info", "[p2p] id=86 path=udp-quic-relay ready"),
    ev(-26_000, "console", "info", "会话 86 已建立 · 中继"),
  ];
}

export interface DemoStore {
  getState(): ConsoleState;
  act(name: ActionName, body?: unknown): Promise<ActionResult>;
  tick(): void;
  getSettings(): ConsoleSettings;
  saveSettings(next: ConsoleSettings): Promise<ActionResult>;
  getLogs(source: string): { ts: string; level: Level; text: string }[];
}

export function createDemoStore(
  mode: DemoMode,
  options: { driver?: DemoDriverState; secureDesktop?: boolean } = {},
): DemoStore {
  const online = mode !== "idle";
  const secureDesktopActive = options.secureDesktop === true;
  let phase: ConsoleState["host"]["phase"] = online ? "online" : "idle";
  let displayMode: DisplayMode = "physical";
  let session = mode === "session" ? liveSession() : idleSession();
  let events = baseEvents(online);
  const initialDriver: DemoDriverState =
    options.driver ?? (online ? "installed-enabled" : "installed-disabled");
  let driverCase: DemoDriverState = initialDriver;
  let packageCached = initialDriver !== "not-installed";
  let driverOperation: DriverOperation = driverIdleOperation();
  let settings: ConsoleSettings = {
    serverUrl: "https://account.example.com",
    deviceName: "DESKTOP-EXAMPLE",
    port: 47989,
    binDir: "C:\\PocaRemote\\PocaRemote-Windows-Host",
    consolePort: 47800,
    autoStart: true,
    autoOnline: true,
    audioTakeover: true,
    driverSource: "auto",
    driverMirror: null,
  };

  const timers: number[] = [];

  function pushEvent(source: string, level: Level, message: string) {
    events = [{ ts: nowIso(), level, source, message }, ...events].slice(0, 100);
  }

  function driverBusy(): boolean {
    return (
      driverOperation.phase === "running" ||
      driverOperation.phase === "waiting-elevation"
    );
  }

  function driverReady(): boolean {
    return driverCase === "installed-enabled" || driverCase === "update-available";
  }

  function beginOperation(
    kind: NonNullable<DriverOperation["kind"]>,
    message: string,
  ): void {
    driverOperation = {
      ...driverIdleOperation(),
      kind,
      phase: "running",
      progress: 0,
      message,
      startedAt: nowIso(),
    };
  }

  function advanceOperation(patch: Partial<DriverOperation>): void {
    driverOperation = { ...driverOperation, ...patch };
  }

  function finishOperation(): void {
    driverOperation = {
      ...driverOperation,
      phase: "succeeded",
      progress: 100,
      message: "已完成",
      finishedAt: nowIso(),
    };
  }

  function state(): ConsoleState {
    const isOnline = phase === "online";
    const driver = buildDriver(driverCase, settings, driverOperation);
    return {
      updatedAt: nowIso(),
      console: { version: "0.1.0", startedAt: localIso(-11 * 60_000), pid: 31204, dryRun: true },
      host: {
        name: settings.deviceName,
        phase,
        online: isOnline,
        service: {
          url: settings.serverUrl,
          reachable: true,
          latencyMs: 38,
          version: "0.2.3-p2p2",
          checkedAt: localIso(-3000),
        },
        enrolled: { deviceId: "dev_01HQ8ZK4M2", name: settings.deviceName, service: settings.serverUrl },
        port: settings.port,
      },
      components: baseComponents(isOnline, driver.ready === true),
      display: {
        mode: displayMode,
        guardReady: driver.ready === true,
        monitors:
          displayMode === "physical"
            ? [MONITOR_PRIMARY]
            : [
                { ...MONITOR_PRIMARY, primary: false },
                { ...MONITOR_VIRTUAL, primary: true },
              ],
      },
      network: {
        lan: [
          { iface: "以太网", ip: "192.168.1.23", prefix: 24 },
          { iface: "vEthernet (WSL)", ip: "172.24.112.1", prefix: 20 },
        ],
        publicIp: null,
        nat: { class: "edm-linear", checkedAt: localIso(-26_000), source: "agent.log" },
        listening: {
          tcp: isOnline ? [47984, 47989, 47990] : [],
          udp: isOnline ? [47998, 47999, 48000] : [],
        },
        ports: { tcp: [47984, 47989, 47990], udp: [47998, 47999, 48000, 41200] },
      },
      session,
      secureDesktop: secureDesktopInfo(secureDesktopActive),
      events,
      driver,
    };
  }

  function settle(delay: number, fn: () => void) {
    const id = window.setTimeout(() => {
      fn();
    }, delay);
    timers.push(id);
  }

  return {
    getState: state,
    tick() {
      if (phase === "online" && session.active) {
        const last = session.metricsHistory[session.metricsHistory.length - 1];
        const base = last?.bitrateKbps ?? 6200;
        const nextPoint: HistoryPoint = {
          t: nowIso(),
          bitrateKbps: Math.round(Math.min(8200, Math.max(4600, base + (rnd() - 0.5) * 420))),
          rttMs: Math.round((30 + rnd() * 10) * 10) / 10,
        };
        session = {
          ...session,
          metrics: {
            bitrateKbps: nextPoint.bitrateKbps,
            rttMs: nextPoint.rttMs,
            fps: 60,
          },
          metricsHistory: [...session.metricsHistory.slice(-59), nextPoint],
        };
      }
    },
    async act(name, body) {
      switch (name) {
        case "host/start": {
          if (phase !== "idle" && phase !== "error") {
            return { error: { code: "host_busy", message: "被控端已在运行" } };
          }
          phase = "starting";
          pushEvent("console", "info", "上线请求已接受");
          settle(1300, () => {
            phase = "online";
            pushEvent("sunshine", "info", "Sunshine 就绪 · 127.0.0.1:47989");
            pushEvent("agent", "info", "[conn] connected to wss://example.test/api/ws");
            pushEvent("console", "info", "被控端在线");
          });
          return { ok: true };
        }
        case "host/stop": {
          if (phase !== "online" && phase !== "starting") {
            return { error: { code: "host_idle", message: "被控端未运行" } };
          }
          phase = "stopping";
          pushEvent("console", "info", "下线请求已接受");
          session = idleSession();
          settle(1000, () => {
            phase = "idle";
            pushEvent("console", "info", "被控端已离线");
          });
          return { ok: true };
        }
        case "guard/probe": {
          pushEvent(
            "guard",
            "info",
            driverReady()
              ? "READY: one dedicated detached Amyuni usbmmIdd/MttVDD target"
              : "NOT READY: MttVDD 驱动未启用",
          );
          return { ok: true };
        }
        case "service/check": {
          pushEvent("service", "info", "账号服务可达 · 0.2.3-p2p2");
          return { ok: true };
        }
        case "display/mode": {
          const m = (body as { mode?: DisplayMode } | undefined)?.mode;
          if (!m || !["physical", "virtual", "privacy"].includes(m)) {
            return { error: { code: "bad_mode", message: "未知显示模式" } };
          }
          displayMode = m;
          pushEvent("guard", "info", m === "privacy" ? "隐私屏已启用" : m === "virtual" ? "虚拟屏已接入" : "物理屏已恢复");
          return { ok: true };
        }
        case "driver/download": {
          if (driverBusy()) {
            return { error: { code: "driver_busy", message: "驱动操作进行中" } };
          }
          const force = Boolean((body as { force?: boolean } | undefined)?.force);
          if (packageCached && !force) {
            pushEvent("driver", "info", "驱动包已缓存");
            return { ok: true };
          }
          beginOperation("download", "正在下载驱动包");
          advanceOperation({ asset: "driver" });
          settle(380, () => {
            if (driverOperation.phase !== "running") return;
            advanceOperation({ progress: 36 });
          });
          settle(800, () => {
            if (driverOperation.phase !== "running") return;
            advanceOperation({ progress: 71 });
          });
          settle(1250, () => {
            if (driverOperation.phase !== "running") return;
            advanceOperation({ progress: 93 });
          });
          settle(1600, () => {
            if (driverOperation.phase !== "running") return;
            packageCached = true;
            if (driverCase === "not-installed") driverCase = "staged";
            finishOperation();
            advanceOperation({ asset: null });
            pushEvent("driver", "info", "驱动包已下载");
          });
          return { ok: true };
        }
        case "driver/install": {
          if (driverBusy()) {
            return { error: { code: "driver_busy", message: "驱动操作进行中" } };
          }
          if (phase === "online" || phase === "starting" || phase === "stopping") {
            return { error: { code: "host_online", message: "上线中不能安装驱动" } };
          }
          if (driverCase !== "not-installed" && driverCase !== "staged") {
            return { error: { code: "already_installed", message: "驱动已安装" } };
          }
          const withDownload = Boolean((body as { download?: boolean } | undefined)?.download);
          if (!packageCached && !withDownload) {
            return { error: { code: "package_missing", message: "驱动包未下载" } };
          }
          const needsDownload = !packageCached;
          beginOperation("install", needsDownload ? "正在下载驱动包" : "正在校验驱动包");
          advanceOperation({ asset: needsDownload ? "driver" : null, progress: 12 });
          if (needsDownload) {
            settle(650, () => {
              if (driverOperation.phase !== "running") return;
              packageCached = true;
              advanceOperation({ progress: 52, message: "正在校验驱动包" });
            });
            settle(950, () => {
              if (driverOperation.phase !== "running") return;
              advanceOperation({ phase: "waiting-elevation", progress: null, message: "等待管理员授权" });
            });
            settle(1500, () => {
              if (driverOperation.phase !== "waiting-elevation") return;
              advanceOperation({ phase: "running", progress: 74, message: "正在安装驱动" });
            });
            settle(2200, () => {
              if (driverOperation.phase !== "running") return;
              driverCase = "installed-enabled";
              finishOperation();
              advanceOperation({ asset: null });
              pushEvent("driver", "info", "MttVDD 驱动已安装");
            });
          } else {
            settle(500, () => {
              if (driverOperation.phase !== "running") return;
              advanceOperation({ phase: "waiting-elevation", progress: null, message: "等待管理员授权" });
            });
            settle(1050, () => {
              if (driverOperation.phase !== "waiting-elevation") return;
              advanceOperation({ phase: "running", progress: 68, message: "正在安装驱动" });
            });
            settle(1750, () => {
              if (driverOperation.phase !== "running") return;
              driverCase = "installed-enabled";
              finishOperation();
              advanceOperation({ asset: null });
              pushEvent("driver", "info", "MttVDD 驱动已安装");
            });
          }
          return { ok: true };
        }
        case "driver/enable": {
          if (driverBusy()) {
            return { error: { code: "driver_busy", message: "驱动操作进行中" } };
          }
          if (phase === "online" || phase === "starting" || phase === "stopping") {
            return { error: { code: "host_online", message: "上线中不能启用驱动" } };
          }
          if (driverCase === "not-installed" || driverCase === "staged") {
            return { error: { code: "not_installed", message: "驱动未安装" } };
          }
          if (driverReady()) {
            return { error: { code: "already_enabled", message: "驱动已启用" } };
          }
          beginOperation("enable", "正在启用驱动");
          settle(520, () => {
            if (driverOperation.phase !== "running") return;
            advanceOperation({ phase: "waiting-elevation", progress: null, message: "等待管理员授权" });
          });
          settle(1100, () => {
            if (driverOperation.phase !== "waiting-elevation") return;
            advanceOperation({ phase: "running", progress: 62, message: "正在启用设备" });
          });
          settle(1700, () => {
            if (driverOperation.phase !== "running") return;
            driverCase = "installed-enabled";
            finishOperation();
            pushEvent("driver", "info", "MttVDD 驱动已启用");
          });
          return { ok: true };
        }
        case "driver/disable": {
          if (driverBusy()) {
            return { error: { code: "driver_busy", message: "驱动操作进行中" } };
          }
          if (phase === "online" || phase === "starting" || phase === "stopping") {
            return { error: { code: "host_online", message: "上线中不能禁用驱动" } };
          }
          if (driverCase === "not-installed" || driverCase === "staged") {
            return { error: { code: "not_installed", message: "驱动未安装" } };
          }
          if (!driverReady()) {
            return { error: { code: "already_disabled", message: "驱动已禁用" } };
          }
          beginOperation("disable", "正在禁用驱动");
          settle(520, () => {
            if (driverOperation.phase !== "running") return;
            advanceOperation({ phase: "waiting-elevation", progress: null, message: "等待管理员授权" });
          });
          settle(1100, () => {
            if (driverOperation.phase !== "waiting-elevation") return;
            advanceOperation({ phase: "running", progress: 58, message: "正在禁用设备" });
          });
          settle(1700, () => {
            if (driverOperation.phase !== "running") return;
            driverCase = "installed-disabled";
            finishOperation();
            pushEvent("driver", "info", "MttVDD 驱动已禁用");
          });
          return { ok: true };
        }
        case "driver/refresh": {
          if (driverBusy()) {
            return { error: { code: "driver_busy", message: "驱动操作进行中" } };
          }
          pushEvent("driver", "info", "驱动状态已刷新");
          return { ok: true };
        }
        case "driver/simulate": {
          const sim = body as { state?: DemoDriverState; package?: "cached" | "absent" } | undefined;
          if (!sim?.state || !DEMO_DRIVER_STATES.includes(sim.state)) {
            return { error: { code: "invalid_state", message: "demo 模拟状态无效" } };
          }
          driverCase = sim.state;
          packageCached =
            sim.package === "cached"
              ? true
              : sim.package === "absent"
                ? false
                : sim.state !== "not-installed";
          driverOperation = driverIdleOperation();
          pushEvent("console", "info", `demo：驱动状态 ${sim.state}`);
          return { ok: true };
        }
        case "session/disconnect": {
          if (!session.active) return { error: { code: "no_session", message: "没有会话" } };
          session = idleSession();
          pushEvent("console", "info", "会话已断开");
          return { ok: true };
        }
        default:
          return { error: { code: "unknown", message: "未知动作" } };
      }
    },
    getSettings: () => settings,
    async saveSettings(next) {
      const source = next.driverSource ?? settings.driverSource ?? "auto";
      if (!["auto", "direct", "mirror"].includes(source)) {
        return {
          error: {
            code: "invalid_driver_source",
            message: "driverSource 必须是 auto / direct / mirror",
          },
        };
      }
      const mirror =
        next.driverMirror !== undefined
          ? next.driverMirror
          : (settings.driverMirror ?? null);
      const mirrorText = mirror?.trim() ? mirror.trim() : null;
      if (mirrorText) {
        let valid = false;
        try {
          valid = ["http:", "https:"].includes(new URL(mirrorText).protocol);
        } catch {
          valid = false;
        }
        if (!valid) {
          return {
            error: {
              code: "invalid_driver_mirror",
              message: "driverMirror 必须是 http/https 前缀",
            },
          };
        }
      }
      settings = {
        ...next,
        audioTakeover: next.audioTakeover !== false,
        driverSource: source,
        driverMirror: mirrorText,
      };
      pushEvent("console", "info", "设置已保存");
      return { ok: true };
    },
    getLogs(source) {
      const lines: { ts: string; level: Level; text: string }[] = [];
      const push = (ts: string, level: Level, text: string) => lines.push({ ts, level, text });
      if (source === "sunshine") {
        push(localIso(-26_000), "info", "Info: Sunshine version: v0.23.1-poca");
        push(localIso(-26_000), "info", "Info: Package Publisher: LizardByte");
        push(localIso(-25_800), "info", "Info: Origin Web UI Allowed: pc");
        push(localIso(-25_600), "info", "Info: Encoder: nvenc");
        push(localIso(-25_400), "info", "Info: Config: C:\\Users\\user\\AppData\\Local\\PocaRemote\\AccountHost\\sunshine.conf");
        push(localIso(-25_200), "info", "Info: Adding display device: 2560x1440x165 <PG27UCDM>");
        push(localIso(-24_000), "info", "Info: CLIENT CONNECTED");
        push(localIso(-23_400), "warn", "Warning: UDP socket retry (10054)");
        push(localIso(-22_000), "info", "Info: Video encoder reconfigured : 6.2 Mbps");
      } else if (source === "agent") {
        push(localIso(-36_000), "info", "[conn] connected to wss://example.test/api/ws");
        push(localIso(-35_000), "info", "[stun] local 0.0.0.0:41237 -> public 203.0.113.24:41237 (via account.example.com:4120)");
        push(localIso(-33_000), "info", "[session] installed id=86");
        push(localIso(-31_000), "info", "[p2p] id=86 local-nat=edm-linear");
        push(localIso(-30_000), "warn", "[p2p] id=86 peer-check=relay");
        push(localIso(-28_000), "info", "[p2p] id=86 path=udp-quic-relay ready");
      } else if (source === "guard") {
        push(localIso(-11 * 60_000), "info", "READY: one dedicated detached Amyuni usbmmIdd/MttVDD target; attach/detach only. No displays changed.");
      } else {
        for (const e of events.slice(0, 30).reverse()) {
          push(e.ts, e.level, `[${e.source}] ${e.message}`);
        }
      }
      return lines;
    },
  } satisfies DemoStore;
}

/* ---------------- 服务端管理（?demo= 离线演示数据） ---------------- */

const DEMO_CAP_REGISTRY: AdminCapEntry[] = (
  [
    ["capture_desktop", "capture", "捕获整桌面"],
    ["capture_window", "capture", "按窗口捕获"],
    ["capture_audio", "capture", "采集系统音频"],
    ["virtual_display", "capture", "虚拟显示器"],
    ["input_keyboard", "input", "键盘注入"],
    ["input_mouse", "input", "鼠标注入"],
    ["input_touch", "input", "触摸注入"],
    ["input_pen", "input", "触控笔/压感注入"],
    ["input_gamepad", "input", "手柄注入"],
    ["clipboard", "data", "剪贴板同步"],
    ["file_transfer", "data", "文件传输"],
    ["terminal", "data", "远程终端"],
    ["port_forward", "data", "端口映射"],
    ["wol", "data", "Wake-on-LAN 唤醒"],
    ["launch_app", "power", "远程启动应用"],
    ["ctrl_power", "power", "宿主机电源控制（重启/锁屏）"],
    ["use_turn_relay", "resource", "使用 TURN 中继"],
    ["use_p2p_relay", "resource", "使用 P2P 直连中继"],
  ] as const
).map(([key, category, desc]) => ({
  key,
  category,
  desc,
  state: "default",
  source: "",
  effective: true,
}));

export interface DemoAdminResult {
  ok: boolean;
  error?: string;
}

export interface DemoAdminStore {
  getSession(): AdminSessionInfo;
  login(input: { name: string; password: string; remember: boolean }): DemoAdminResult;
  logout(): void;
  listUsers(): AdminUser[];
  createUser(input: { name: string; password: string; role: AdminRole; group_id: number | null }): DemoAdminResult & { id?: number };
  updateUser(
    id: number,
    patch: { role?: AdminRole; group_id?: number | null; disabled?: boolean; password?: string },
  ): DemoAdminResult;
  deleteUser(id: number): DemoAdminResult;
  listGroups(): AdminGroup[];
  createGroup(input: { name: string; parent_id: number | null }): DemoAdminResult & { id?: number };
  updateGroup(id: number, patch: { name?: string; parent_id?: number | null }): DemoAdminResult;
  deleteGroup(id: number): DemoAdminResult;
  listDevices(): AdminDevice[];
  approveDevice(id: number): DemoAdminResult;
  revokeDevice(id: number): DemoAdminResult;
  deleteDevice(id: number): DemoAdminResult;
  capabilities(kind: CapabilityKind, id: number): DemoAdminResult & { matrix?: AdminCapMatrix };
  setCapability(
    kind: CapabilityKind,
    id: number,
    capKey: string,
    allow: boolean | null,
  ): DemoAdminResult & { state?: CapabilityState };
  listAudit(limit: number): AdminAuditRow[];
  listSessions(): AdminActiveSession[];
}

/**
 * 管理页离线演示数据：与真实 daemon 管理代理同形（字段名沿用 PocaServer），
 * 用于 UI 走查；不产生任何网络请求。`?demo=idle&admin=login` 可进入登录卡查看。
 */
export function createDemoAdminStore({ loggedIn = true }: { loggedIn?: boolean } = {}): DemoAdminStore {
  const now = Math.floor(Date.now() / 1000);
  let session: AdminSessionInfo = loggedIn
    ? {
        loggedIn: true,
        name: "demo-admin",
        role: "admin",
        service: "https://account.example.com",
        expiresAt: localIso(2 * 60 * 60_000),
        remember: false,
        error: null,
        lastCheckedAt: localIso(-4000),
      }
    : {
        loggedIn: false,
        name: null,
        role: null,
        service: "https://account.example.com",
        expiresAt: null,
        remember: false,
        error: null,
        lastCheckedAt: null,
      };

  let users: AdminUser[] = [
    { id: 1, name: "demo-admin", role: "admin", group_id: null, group_name: null, disabled: false, created_at: now - 90_000 },
    { id: 2, name: "zhang.wei", role: "member", group_id: 1, group_name: "开发组", disabled: false, created_at: now - 80_000 },
    { id: 3, name: "li.na", role: "member", group_id: 2, group_name: "运维组", disabled: false, created_at: now - 70_000 },
    { id: 4, name: "wang.fang", role: "member", group_id: null, group_name: null, disabled: true, created_at: now - 60_000 },
    { id: 5, name: "chen.hao", role: "admin", group_id: 2, group_name: "运维组", disabled: false, created_at: now - 50_000 },
  ];
  let groups: AdminGroup[] = [
    { id: 1, name: "开发组", parent_id: null, user_count: 1 },
    { id: 2, name: "运维组", parent_id: null, user_count: 2 },
    { id: 3, name: "访客", parent_id: null, user_count: 0 },
  ];
  let devices: AdminDevice[] = [
    {
      id: 11,
      owner_user_id: 1,
      owner_name: "demo-admin",
      name: "DESKTOP-EXAMPLE",
      platform: "windows",
      agent_version: "0.2.3-p2p2",
      last_seen_at: now - 20,
      approved: true,
      online: true,
      created_at: now - 40_000,
    },
    {
      id: 12,
      owner_user_id: 2,
      owner_name: "zhang.wei",
      name: "LAPTOP-ZW",
      platform: "windows",
      agent_version: "0.2.3-p2p2",
      last_seen_at: now - 1800,
      approved: false,
      online: false,
      created_at: now - 3500,
    },
    {
      id: 13,
      owner_user_id: 3,
      owner_name: "li.na",
      name: "Xiaomi 14",
      platform: "android",
      agent_version: "0.2.3-p2p2",
      last_seen_at: now - 260,
      approved: true,
      online: false,
      created_at: now - 20_000,
    },
    {
      id: 14,
      owner_user_id: 4,
      owner_name: "wang.fang",
      name: "TABLET-WF",
      platform: "android",
      agent_version: "0.2.2",
      last_seen_at: 0,
      approved: false,
      online: false,
      created_at: now - 15_000,
    },
  ];
  const overrides = new Map<string, boolean>([
    ["user:2:input_touch", false],
    ["group:2:use_turn_relay", true],
    ["device:13:use_p2p_relay", false],
  ]);
  let nextUserId = 6;
  let nextGroupId = 4;
  let auditSeq = 40;
  const audit: AdminAuditRow[] = [];
  const auditActions = [
    ["login", "demo-admin"],
    ["user.create", "zhang.wei"],
    ["device.approve", "id=11"],
    ["cap.set", "user=2 input_touch"],
    ["group.create", "运维组"],
    ["device.revoke", "id=14"],
    ["user.patch", "id=4"],
    ["cap.clear", "group=1 clipboard"],
    ["session.request", "DESKTOP-EXAMPLE"],
    ["device.delete", "TABLET-WF"],
  ] as const;
  for (let i = 0; i < 26; i += 1) {
    const [action, target] = auditActions[i % auditActions.length];
    audit.push({
      id: auditSeq++,
      ts: now - (26 - i) * 137,
      actor_user_id: i % 7 === 6 ? 0 : 1,
      actor_name: i % 7 === 6 ? "" : "demo-admin",
      action,
      target,
      detail: i % 5 === 0 ? { allow: i % 2 === 0 } : null,
    });
  }
  const auditLimit = (limit: number) => audit.slice(-Math.max(1, Math.min(500, limit))).reverse();

  function pushAudit(action: string, target: string, detail: unknown = null) {
    audit.push({
      id: auditSeq++,
      ts: Math.floor(Date.now() / 1000),
      actor_user_id: 1,
      actor_name: session.name ?? "demo-admin",
      action,
      target,
      detail,
    });
  }

  function result(ok: boolean, error?: string): DemoAdminResult {
    return ok ? { ok: true } : { ok: false, error };
  }

  return {
    getSession: () => ({ ...session }),
    login({ name, password, remember }) {
      if (!name.trim()) return result(false, "管理员账号不能为空");
      if (!password) return result(false, "管理员密码不能为空");
      if (password === "wrong") return result(false, "账号或密码未被账号服务接受");
      if (name.trim() === "member") return result(false, "该账号不是管理员，无法使用服务管理");
      session = {
        loggedIn: true,
        name: name.trim(),
        role: "admin",
        service: session.service ?? "https://account.example.com",
        expiresAt: localIso(2 * 60 * 60_000),
        remember,
        error: null,
        lastCheckedAt: localIso(0),
      };
      pushAudit("login", name.trim());
      return result(true);
    },
    logout() {
      pushAudit("logout", session.name ?? "demo-admin");
      session = {
        loggedIn: false,
        name: null,
        role: null,
        service: session.service,
        expiresAt: null,
        remember: false,
        error: null,
        lastCheckedAt: null,
      };
    },
    listUsers: () =>
      users.map((user) => ({
        ...user,
        group_name: groups.find((group) => group.id === user.group_id)?.name ?? null,
      })),
    createUser({ name, password, role, group_id }) {
      if (!name.trim()) return result(false, "用户名不能为空");
      if (!password) return result(false, "密码不能为空");
      if (users.some((user) => user.name === name.trim())) return result(false, "用户名已存在，或服务端保存失败");
      const created: AdminUser = {
        id: nextUserId++,
        name: name.trim(),
        role,
        group_id,
        group_name: groups.find((group) => group.id === group_id)?.name ?? null,
        disabled: false,
        created_at: Math.floor(Date.now() / 1000),
      };
      users = [...users, created];
      pushAudit("user.create", created.name, { role, group_id });
      return { ok: true, id: created.id };
    },
    updateUser(id, patch) {
      const target = users.find((user) => user.id === id);
      if (!target) return result(false, "账号服务中不存在该用户");
      const demotesAdmin =
        target.role === "admin" &&
        ((patch.role !== undefined && patch.role !== "admin") || patch.disabled === true);
      if (demotesAdmin && users.filter((user) => user.role === "admin" && !user.disabled).length < 2) {
        return result(false, "不能降级或禁用最后一个管理员");
      }
      users = users.map((user) => (user.id === id ? { ...user, ...patch } : user));
      pushAudit("user.patch", `id=${id}`, patch.password ? { password_changed: true } : patch);
      return result(true);
    },
    deleteUser(id) {
      if (id === 1) return result(false, "不能删除当前登录的管理员账号");
      const target = users.find((user) => user.id === id);
      if (!target) return result(false, "账号服务中不存在该用户");
      users = users.filter((user) => user.id !== id);
      pushAudit("user.delete", target.name);
      return result(true);
    },
    listGroups: () =>
      groups.map((group) => ({
        ...group,
        user_count: users.filter((user) => user.group_id === group.id).length,
      })),
    createGroup({ name, parent_id }) {
      if (!name.trim()) return result(false, "名称不能为空");
      if (groups.some((group) => group.name === name.trim())) return result(false, "分组名已存在，或服务端保存失败");
      const created: AdminGroup = { id: nextGroupId++, name: name.trim(), parent_id, user_count: 0 };
      groups = [...groups, created];
      pushAudit("group.create", created.name, { id: created.id });
      return { ok: true, id: created.id };
    },
    updateGroup(id, patch) {
      const target = groups.find((group) => group.id === id);
      if (!target) return result(false, "账号服务未找到目标资源");
      groups = groups.map((group) => (group.id === id ? { ...group, ...patch } : group));
      pushAudit("group.patch", `id=${id}`, patch);
      return result(true);
    },
    deleteGroup(id) {
      if (users.some((user) => user.group_id === id)) return result(false, "分组仍有成员，服务端拒绝了该修改");
      groups = groups.filter((group) => group.id !== id);
      pushAudit("group.delete", `id=${id}`);
      return result(true);
    },
    listDevices: () => devices.map((device) => ({ ...device })),
    approveDevice(id) {
      if (!devices.some((device) => device.id === id)) return result(false, "账号服务中不存在该设备");
      devices = devices.map((device) => (device.id === id ? { ...device, approved: true } : device));
      pushAudit("device.approve", `id=${id}`);
      return result(true);
    },
    revokeDevice(id) {
      if (!devices.some((device) => device.id === id)) return result(false, "账号服务中不存在该设备");
      devices = devices.map((device) => (device.id === id ? { ...device, approved: false } : device));
      pushAudit("device.revoke", `id=${id}`);
      return result(true);
    },
    deleteDevice(id) {
      const target = devices.find((device) => device.id === id);
      if (!target) return result(false, "账号服务中不存在该设备");
      devices = devices.filter((device) => device.id !== id);
      pushAudit("device.delete", target.name ?? `id=${id}`);
      return result(true);
    },
    capabilities(kind, subjectId) {
      const exists =
        kind === "user"
          ? users.some((user) => user.id === subjectId)
          : kind === "group"
            ? groups.some((group) => group.id === subjectId)
            : devices.some((device) => device.id === subjectId);
      if (!exists) return result(false, "账号服务中不存在该对象");
      const entries = DEMO_CAP_REGISTRY.map((entry) => {
        const allow = overrides.get(`${kind}:${subjectId}:${entry.key}`);
        return {
          ...entry,
          state: (allow === undefined ? "default" : allow ? "allow" : "deny") as CapabilityState,
          source: allow === undefined ? "" : kind,
          effective: allow !== false,
        };
      });
      return { ok: true, matrix: { subject_kind: kind, subject_id: subjectId, entries } };
    },
    setCapability(kind, subjectId, capKey, allow) {
      if (!DEMO_CAP_REGISTRY.some((entry) => entry.key === capKey)) return result(false, "未知的能力键");
      const overrideKey = `${kind}:${subjectId}:${capKey}`;
      if (allow === null) {
        overrides.delete(overrideKey);
        pushAudit("cap.clear", `${kind}=${subjectId} ${capKey}`);
        return { ok: true, state: "default" };
      }
      overrides.set(overrideKey, allow);
      pushAudit("cap.set", `${kind}=${subjectId} ${capKey}`, { allow });
      return { ok: true, state: allow ? "allow" : "deny" };
    },
    listAudit: (limit: number) => auditLimit(limit).map((row) => ({ ...row })),
    listSessions: (): AdminActiveSession[] => [
      {
        id: 91,
        user_id: 2,
        user_name: "zhang.wei",
        client_device_id: 13,
        host_device_id: 11,
        scope: { capture_desktop: true, input_touch: false, use_turn_relay: true },
        expires_at: now + 420,
        created_at: now - 180,
        ended_at: null,
        end_reason: "",
      },
      {
        id: 92,
        user_id: 3,
        user_name: "li.na",
        client_device_id: 14,
        host_device_id: 12,
        scope: { capture_desktop: true, use_p2p_relay: false },
        expires_at: now + 180,
        created_at: now - 120,
        ended_at: null,
        end_reason: "",
      },
    ],
  };
}
