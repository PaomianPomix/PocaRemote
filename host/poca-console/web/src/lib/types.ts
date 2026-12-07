// 控制台状态类型 —— 与 docs/host-console-api.md 契约一一对应。

export type Phase = "idle" | "starting" | "online" | "stopping" | "error";

export type ComponentState =
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "error"
  | "ready"
  | "not-ready"
  | "unknown";

export type DisplayMode = "physical" | "virtual" | "privacy";

export type SessionPath = "lan" | "p2p-direct" | "relay" | null;

export type Level = "info" | "warn" | "error";

export interface ServiceInfo {
  url: string;
  reachable: boolean;
  latencyMs: number | null;
  version: string | null;
  checkedAt: string | null;
}

export interface EnrolledInfo {
  deviceId: string;
  name: string;
  service: string;
}

export interface HostInfo {
  name: string;
  phase: Phase;
  online: boolean;
  service: ServiceInfo;
  enrolled: EnrolledInfo | null;
  port: number;
}

export interface ComponentInfo {
  id: "sunshine" | "agent" | "guard" | string;
  label: string;
  state: ComponentState;
  version: string | null;
  pid: number | null;
  port: number | null;
  detail: string | null;
  /** true = 由本控制台拉起；false = 外部已在运行，只读展示。 */
  managed?: boolean;
}

export interface MonitorInfo {
  id: string;
  name: string;
  width: number | null;
  height: number | null;
  hz: number | null;
  primary: boolean;
  virtual: boolean;
}

export interface DisplayInfo {
  mode: DisplayMode;
  guardReady: boolean;
  monitors: MonitorInfo[];
}

/* ---------- 虚拟屏驱动（state.driver） ---------- */

export type DriverState =
  | "not-installed"
  | "staged"
  | "installed-enabled"
  | "installed-disabled"
  | "unknown";

export type DriverSourceMode = "auto" | "direct" | "mirror";

export type DriverOperationKind = "download" | "install" | "enable" | "disable";

export type DriverOperationAsset = "driver" | "nefcon";

export type DriverOperationPhase =
  | "idle"
  | "running"
  | "waiting-elevation"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface DriverDevice {
  instanceId: string | null;
  description: string | null;
  provider: string | null;
  status: string | null;
  problemCode: number | null;
  enabled: boolean | null;
}

/** 本机其他虚拟显示适配器（如 GameViewer），只读提示。 */
export interface DriverOtherAdapter {
  instanceId: string | null;
  description: string | null;
  provider: string | null;
  status: string | null;
}

export interface DriverPlatform {
  os: string | null;
  arch: string | null;
  packageArch: string | null;
  supported: boolean;
}

export interface DriverPackage {
  arch: string | null;
  version: string | null;
  path: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  verified: boolean;
  downloadedAt: string | null;
  source: string | null;
}

export interface DriverNefcon {
  version: string | null;
  project?: string | null;
  cached: boolean;
  zipVerified?: boolean;
  sha256: string | null;
  source: string | null;
}

export interface DriverMirror {
  id: string;
  name: string;
  url: string;
}

export interface DriverSourceInfo {
  mode: DriverSourceMode;
  customMirror: string | null;
  /** daemon 计算出的实际镜像名（如 gh-proxy.com）；旧 daemon 可能没有。 */
  effectiveMirror?: string | null;
}

export interface DriverOperationError {
  code: string;
  message: string;
  detail?: string | null;
}

export interface DriverOperation {
  kind: DriverOperationKind | null;
  phase: DriverOperationPhase;
  /** 0..100 的整数；不可用/未知（idle、失败、取消、等待提权）为 null。 */
  progress: number | null;
  message: string | null;
  /** 仅在下载阶段有效：driver / nefcon。 */
  asset: DriverOperationAsset | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: DriverOperationError | null;
}

export interface DriverInfo {
  id: string;
  name: string;
  project: string;
  projectUrl?: string | null;
  license: string;
  version: string | null;
  publishedAt?: string | null;
  platform?: DriverPlatform | null;
  installed: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
  state: DriverState;
  device: DriverDevice | null;
  ready: boolean | null;
  readyDetail: string | null;
  package: DriverPackage | null;
  nefcon: DriverNefcon | null;
  source: DriverSourceInfo;
  mirrors: DriverMirror[];
  otherVirtualAdapters: DriverOtherAdapter[];
  operation: DriverOperation | null;
  detail?: string | null;
}

export interface LanAddress {
  iface: string;
  ip: string;
  prefix?: number;
}

export interface NatInfo {
  class: string | null;
  checkedAt: string | null;
  source: string | null;
}

export interface NetworkInfo {
  lan: LanAddress[];
  publicIp: string | null;
  nat: NatInfo | null;
  listening: { tcp: number[]; udp: number[] };
  ports: { tcp: number[]; udp: number[] };
  /** 目标端口之外的监听计数（daemon 只统计数量，不枚举）。 */
  otherListening?: { tcp: number; udp: number };
}

export interface Metrics {
  bitrateKbps: number | null;
  rttMs: number | null;
  fps: number | null;
}

export interface HistoryPoint {
  t: string;
  bitrateKbps: number | null;
  rttMs: number | null;
}

export interface SessionInfo {
  active: boolean;
  id: number | null;
  client: string | null;
  path: SessionPath;
  since: string | null;
  expiresAt: string | null;
  metrics: Metrics;
  metricsHistory: HistoryPoint[];
}

export interface ConsoleEvent {
  ts: string;
  level: Level;
  source: string;
  message: string;
}

/* ---------- 安全桌面（UAC/锁屏）检测（state.secureDesktop） ---------- */

/** 探针结论：default = 正常桌面；winlogon / access-denied = 安全桌面；unknown = 无法判定；unavailable = 探针不可用。 */
export type SecureDesktopReason =
  | "default"
  | "winlogon"
  | "access-denied"
  | "unknown"
  | "unavailable";

/** 被控端当前输入桌面快照。仅用于本机控制台提示；客户端通知/暂停需协议改动（未实现）。 */
export interface SecureDesktopInfo {
  /** true = 当前输入桌面不是 Default（UAC / 锁屏安全桌面）。 */
  active: boolean;
  /** 探针读到的桌面名（Default / Winlogon）；access-denied、探针不可用或未检测时为 null。 */
  desktop: string | null;
  reason: SecureDesktopReason;
  /** 当前 active 状态的开始时间（ISO）；从未切换为 null。 */
  since: string | null;
  /** 最近一次有效样本时间（ISO）或探针降级时间。 */
  checkedAt: string | null;
  /** Win32 错误码（access-denied = 5）；正常为 0，探针不可用为 null。 */
  error: number | null;
}

export interface ConsoleState {
  updatedAt: string;
  console: {
    version: string;
    startedAt: string;
    pid?: number;
    dryRun?: boolean;
    /** P1：true = 受保护服务模式（Sunshine 由 PocaHostSvc 以 SYSTEM 托管）；旧 daemon 可能缺省。 */
    serviceMode?: boolean;
    /** P1：服务模式不可用/回退原因，供设置页展示；可能为 null。 */
    serviceDetail?: string | null;
  };
  host: HostInfo;
  components: ComponentInfo[];
  display: DisplayInfo;
  network: NetworkInfo;
  session: SessionInfo;
  /** 安全桌面（UAC/锁屏）检测快照；旧 daemon 可能没有该字段，前端必须按缺省降级。 */
  secureDesktop?: SecureDesktopInfo | null;
  /** 非敏感的管理员会话摘要（旧 daemon 可能缺省）。 */
  admin?: ConsoleAdminSummary | null;
  events: ConsoleEvent[];
  /** 旧 daemon 可能没有该字段；前端必须按缺省降级。 */
  driver?: DriverInfo | null;
}

/* ---------- 服务端管理（管理员视角） ---------- */

/** /api/state 里的管理会话摘要：只有是否登录与名称/角色。 */
export interface ConsoleAdminSummary {
  loggedIn: boolean;
  name: string | null;
  role: string | null;
}

/** 完整管理员会话摘要（/api/admin/session）；任何字段都不含令牌。 */
export interface AdminSessionInfo {
  loggedIn: boolean;
  name: string | null;
  role: "admin" | "member" | null;
  service: string | null;
  expiresAt: string | null;
  remember: boolean;
  error: string | null;
  lastCheckedAt: string | null;
}

export type AdminRole = "admin" | "member";

export interface AdminUser {
  id: number;
  name: string;
  role: AdminRole;
  group_id: number | null;
  group_name: string | null;
  disabled: boolean;
  created_at: number | null;
}

export interface AdminGroup {
  id: number;
  name: string;
  parent_id: number | null;
  user_count: number;
}

export interface AdminDevice {
  id: number;
  owner_user_id: number | null;
  owner_name: string | null;
  name: string | null;
  platform: string | null;
  agent_version: string | null;
  last_seen_at: number | null;
  approved: boolean;
  online: boolean;
  created_at: number | null;
}

export type CapabilityKind = "user" | "group" | "device";
export type CapabilityState = "default" | "allow" | "deny";

export interface AdminCapEntry {
  key: string;
  category: string;
  desc: string;
  state: CapabilityState;
  /** 覆盖来源层：user / group / device；默认（无覆盖）为空串。 */
  source: string;
  effective: boolean;
}

export interface AdminCapMatrix {
  subject_kind: CapabilityKind;
  subject_id: number;
  entries: AdminCapEntry[];
}

export interface AdminAuditRow {
  id: number;
  ts: number | null;
  actor_user_id: number | null;
  actor_name: string | null;
  action: string | null;
  target: string | null;
  detail: unknown;
}

export interface AdminActiveSession {
  id: number;
  user_id: number | null;
  user_name: string | null;
  client_device_id: number | null;
  host_device_id: number | null;
  scope: Record<string, boolean> | null;
  expires_at: number | null;
  created_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
}

export interface ConsoleSettings {
  serverUrl: string;
  deviceName: string;
  /** 注册表里是否已有开机自启项（daemon 实测值，只读）。 */
  autoStartActive?: boolean;
  port: number;
  binDir: string;
  consolePort: number;
  autoStart: boolean;
  /** daemon 启动（含开机自启拉起）后是否自动上线；下次启动控制台生效。 */
  autoOnline?: boolean;
  /** 串流时是否把系统默认播放设备切到虚拟声卡（关闭 = 保留本机扬声器）。 */
  audioTakeover?: boolean;
  /** 驱动下载源；旧 daemon 缺省按 auto。 */
  driverSource?: DriverSourceMode;
  /** 自定义镜像前缀（http/https）；未配置为 null。 */
  driverMirror?: string | null;
}

export interface LogEntry {
  ts: string;
  level: Level;
  text: string;
}

export interface LogSource {
  id: "sunshine" | "agent" | "guard" | "console";
  label: string;
}

export type ActionName =
  | "host/start"
  | "host/stop"
  | "guard/probe"
  | "service/check"
  | "session/disconnect"
  | "display/mode"
  | "driver/download"
  | "driver/install"
  | "driver/enable"
  | "driver/disable"
  | "driver/refresh"
  | "driver/simulate";

export type ConnectionSource = "live" | "demo" | "offline";

export interface EnrollResult {
  ok?: boolean;
  virtual?: boolean;
  device?: { id: string; service: string; name: string };
  error?: { code: string; message: string };
}

export interface ActionResult {
  ok?: boolean;
  error?: { code: string; message: string };
}
