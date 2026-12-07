// 真实被控端控制：Sunshine / pocahost-agent 的拉起与停止。
// 关键约束（来自 docs/host-console-api.md 与 start-account-host.ps1）：
// - 令牌经 powershell.exe DPAPI 解密，只存在于内存与子进程环境变量 POCA_DEVICE_TOKEN；
// - 先拉 sunshine 并等 stream-cert.pem（<=30s），再拉 agent，参数带 --launcher-pid <daemon pid>；
// - 只管理本 daemon 拉起的进程；外部同名进程只读展示，绝不 kill；
// - stop 先 agent 后 sunshine：taskkill /PID（不带 /F）等 5s，未退再 /F。
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import {
  HttpError,
  IS_WINDOWS,
  PS_SECURITY_PRELUDE,
  describeCommandFailure,
  errorText,
  existsFileSync,
  readTextSafe,
  runCommand,
  sleep,
} from './util.mjs';
import { collectProcessInfo } from './probes.mjs';
import { parseSunshineConf } from './parsers.mjs';
import { ensureSunshinePenTouch, writeAudioTakeoverPolicy } from './bootstrap.mjs';
import { normalizeServerUrl } from './settings.mjs';
import { findHostService } from './host-service.mjs';

const CERT_WAIT_MS = 30000;
const EARLY_EXIT_WAIT_MS = 1500;
const GRACE_KILL_MS = 5000;
const FORCE_KILL_WAIT_MS = 2000;
const FAILED_START_CLEANUP_GRACE_MS = 3000;
// 服务模式：状态轮询间隔 / 可用性探测超时 / 启停请求超时。
const SERVICE_POLL_MS = 1000;
const SERVICE_STOP_POLL_MS = 200;
const SERVICE_AVAILABILITY_TIMEOUT_MS = 1500;
// 服务端 stop-sunshine 内部最多等 5s(WM_CLOSE)+2s(Terminate)，请求超时要比它长。
const SERVICE_REQUEST_TIMEOUT_MS = 12000;
const SERVICE_STATUS_FAILURE_LIMIT = 3;

const LABELS = { sunshine: 'Sunshine', agent: '账号代理' };

/** 受保护安装目录（服务模式下 Sunshine 也从这里启动）；默认 %ProgramFiles%\PocaRemote。 */
export function protectedInstallDir() {
  const base = process.env.ProgramFiles || process.env.ProgramW6432 || 'C:\\Program Files';
  return path.join(base, 'PocaRemote');
}

/** 复刻 start-account-host.ps1 的 WSS 地址构造：https://host[/base] → wss://host[/base]/api/ws。 */
export function buildAgentWsUrl(serverUrl) {
  const url = new URL(String(serverUrl));
  if (url.protocol !== 'https:') throw new Error('服务端地址必须是 https');
  url.protocol = 'wss:';
  const basePath = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  url.pathname = `${basePath}/api/ws`;
  url.search = '';
  url.hash = '';
  url.username = '';
  url.password = '';
  return url.toString();
}

/** 只接受三种显示模式；allowPrivacy 是旧字段的兼容映射。 */
export function normalizeDisplayMode(displayMode, allowPrivacy = false) {
  if (displayMode == null || displayMode === '') {
    return allowPrivacy ? 'privacy' : 'physical';
  }
  if (!['physical', 'virtual', 'privacy'].includes(displayMode)) {
    throw new HttpError(400, 'invalid_mode', `未知显示模式：${displayMode}`);
  }
  return displayMode;
}

export class HostController {
  /**
   * @param {object} runtime daemon 运行时（paths/settings/events/collector/driver）
   * @param {object} [options]
   * @param {object} [options.serviceClient] 注入的受保护服务客户端（测试/fake；缺省自动探测）
   * @param {Function} [options.serviceClientFactory] 注入的客户端工厂（默认 lib/host-service.mjs findHostService）
   * @param {Function} [options.spawnProcess] 注入的 legacy 子进程 spawn（测试用；默认 node:child_process.spawn）
   */
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.phase = 'idle';
    this.lastError = null;
    this.intentionalStop = false;
    this.startPromise = null;
    this.stopPromise = null;
    this.sun = this.newComponent();
    this.agent = this.newComponent();
    // 物理/虚拟/隐私在 Sunshine 启动时决定（POCA_DISPLAY_TOOLS），在线切换需要重启。
    this.displayMode = 'physical';

    // 服务模式（P1）：有受保护服务且可用时由服务以 SYSTEM 启动 Sunshine；否则保持旧 spawn。
    this.serviceClient = options.serviceClient ?? null;
    this.serviceClientFactory = options.serviceClientFactory ?? findHostService;
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.serviceClientResolved = false;
    this.serviceMode = false;
    this.serviceDetail = null;
    this.serviceStatusFailures = 0;
    this.servicePollTimer = null;
    this.servicePollBusy = false;
    this.legacyFallback = false;
  }

  newComponent() {
    return {
      child: null,
      pid: null,
      state: 'stopped',
      exited: false,
      finished: false,
      exitCode: null,
      detail: null,
      // 服务模式字段：child 为 null，存活状态以受保护服务的 status 为准。
      serviceMode: false,
      serviceRunning: false,
      servicePhase: null,
      serviceStartedAt: null,
      serviceExitCode: null,
    };
  }

  /** kind 到实际组件字段的映射：sunshine 用 this.sun。 */
  componentFor(kind) {
    return kind === 'sunshine' ? this.sun : this[kind];
  }

  componentAlive(component) {
    if (component.serviceMode) return Boolean(component.serviceRunning);
    return Boolean(component.child && !component.finished && !component.exited && component.child.exitCode === null);
  }

  pidOf(component) {
    if (component.serviceMode) return component.serviceRunning ? component.pid : null;
    return this.componentAlive(component) ? component.pid : null;
  }

  snapshot() {
    return {
      phase: this.phase,
      lastError: this.lastError,
      managedPids: { sunshine: this.pidOf(this.sun), agent: this.pidOf(this.agent) },
      componentStates: { sunshine: this.sun.state, agent: this.agent.state },
      componentDetails: { sunshine: this.sun.detail, agent: this.agent.detail },
      displayMode: this.displayMode,
      serviceMode: Boolean(this.serviceMode),
      serviceDetail: this.serviceDetail,
      legacyFallback: Boolean(this.legacyFallback),
    };
  }

  async start({ displayMode, allowPrivacy = false } = {}) {
    if (this.phase !== 'idle' && this.phase !== 'error') {
      throw new HttpError(409, 'host_busy', `当前状态为 ${this.phase}，不能重复上线`);
    }
    if (this.startPromise) throw new HttpError(409, 'host_busy', '上线流程正在进行');
    // 反向竞态：驱动操作进行中若拉起 Sunshine，提权后的驱动变更会作用在在线会话上。
    if (this.runtime.driver?.isBusy?.()) {
      throw new HttpError(409, 'driver_busy', '虚拟屏驱动操作进行中，请等待操作结束后再上线');
    }
    // 未显式指定模式时沿用离线时选定的「下次上线」模式；allowPrivacy 是旧字段兼容。
    const mode =
      displayMode == null
        ? allowPrivacy
          ? 'privacy'
          : this.displayMode
        : normalizeDisplayMode(displayMode, allowPrivacy);
    this.displayMode = mode;
    this.startPromise = this.doStart(mode);
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async doStart(displayMode) {
    const { runtime } = this;
    const { paths } = runtime;
    this.phase = 'starting';
    this.lastError = null;
    this.intentionalStop = false;
    runtime.events.add({ source: 'console', level: 'info', message: '收到上线请求' });

    try {
      if (!IS_WINDOWS) throw new Error('仅支持 Windows');
      // 先探测受保护服务（P1）。服务不可用/未安装时完全保持旧模式行为。
      this.serviceMode = await this.detectServiceMode();
      if (this.serviceMode) {
        this.validateEnvironmentForService();
        await this.adoptExistingServiceSunshine();
      } else {
        this.validateEnvironment();
      }
      await this.assertNoExternalHostProcesses();
      const token = await this.decryptDeviceToken();
      const serverUrl = this.resolveServerUrl();
      const wsUrl = buildAgentWsUrl(serverUrl);
      const confText = await readTextSafe(paths.sunshineConf);
      const conf = parseSunshineConf(confText);
      const certPath = conf.cert || paths.streamCert;
      const streamPort = conf.port ?? runtime.settings.port ?? 47989;

      // T4 的 Windows 原生触摸依赖 native_pen_touch = true：老配置在拉起前补齐缺失行。
      try {
        const touch = await ensureSunshinePenTouch(paths);
        if (touch.changed) {
          runtime.events.add({
            source: 'console',
            level: 'info',
            message: '已为 sunshine.conf 补充 native_pen_touch = true（Windows 原生触摸）',
          });
        }
      } catch (error) {
        throw new Error(`无法更新 sunshine.conf 的 native_pen_touch：${errorText(error)}`);
      }

      // 音频接管策略要在每次串流开始时能被 Sunshine 读到；写不进去就宁可不上线，
      // 否则用户以为“保留本机声音”已经生效，实际默认播放设备仍会被切走。
      try {
        await writeAudioTakeoverPolicy(paths.audioPolicyFile, runtime.settings.audioTakeover !== false);
      } catch (error) {
        throw new Error(`无法写入音频接管策略：${errorText(error)}`);
      }

      await this.startSunshine(displayMode);
      runtime.events.add({ source: 'console', level: 'info', message: 'Sunshine 已拉起，等待 stream-cert.pem' });
      await this.waitForCert(certPath);

      this.spawnAgent({ token, wsUrl, certPath, streamPort });
      runtime.events.add({
        source: 'console',
        level: 'info',
        message: `账号代理已拉起（--stream-port ${streamPort}，--launcher-pid ${process.pid}）`,
      });

      await sleep(EARLY_EXIT_WAIT_MS);
      if (this.agent.exited) {
        throw new Error(`账号代理启动后退出（exit=${this.agent.exitCode ?? '未知'}）${this.agent.detail ? `：${this.agent.detail}` : ''}`);
      }
      if (this.sun.exited) {
        throw new Error(`Sunshine 启动后退出（exit=${this.sun.exitCode ?? '未知'}）${this.sun.detail ? `：${this.sun.detail}` : ''}`);
      }

      this.sun.state = 'running';
      this.agent.state = 'running';
      this.phase = 'online';
      runtime.events.add({ source: 'console', level: 'info', message: '上线完成，等待主控连接' });
      // 后台刷新服务可达性，不阻塞动作响应。
      runtime.collector?.checkService().catch(() => {});
      return { ok: true, phase: 'online' };
    } catch (error) {
      await this.cleanupAfterFailedStart();
      this.phase = 'error';
      this.lastError = errorText(error);
      runtime.events.add({ source: 'console', level: 'error', message: `上线失败：${this.lastError}` });
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, 'start_failed', `上线失败：${this.lastError}`);
    }
  }

  validateEnvironment() {
    const { paths, settings } = this.runtime;
    const binDir = settings.binDir;
    if (!binDir || !existsFileSync(path.join(binDir, 'sunshine.exe'))) {
      throw new Error(`binDir 下缺少 sunshine.exe（${binDir ?? '未配置'}）`);
    }
    if (!existsFileSync(path.join(binDir, 'pocahost-agent.exe'))) {
      throw new Error(`binDir 下缺少 pocahost-agent.exe（${binDir}）`);
    }
    if (!existsFileSync(path.join(binDir, 'assets', 'apps.json'))) {
      throw new Error(`binDir 下缺少 Sunshine 运行资产 assets\\apps.json（${binDir}）`);
    }
    if (!existsFileSync(paths.deviceFile)) {
      throw new Error(`状态目录未找到已注册设备凭据：${paths.deviceFile}`);
    }
    if (!existsFileSync(paths.sunshineConf)) {
      throw new Error(`状态目录未找到 sunshine.conf：${paths.sunshineConf}`);
    }
  }

  /** 服务模式校验：Sunshine 来自受保护目录，用户目录只需要账号代理、设备凭据与配置。 */
  validateEnvironmentForService() {
    const { paths, settings } = this.runtime;
    const binDir = settings.binDir;
    const installDir = this.serviceClient?.config?.installDir || protectedInstallDir();
    if (!binDir || !existsFileSync(path.join(binDir, 'pocahost-agent.exe'))) {
      throw new Error(`binDir 下缺少 pocahost-agent.exe（${binDir ?? '未配置'}）`);
    }
    if (!existsFileSync(paths.deviceFile)) {
      throw new Error(`状态目录未找到已注册设备凭据：${paths.deviceFile}`);
    }
    if (!existsFileSync(paths.sunshineConf)) {
      throw new Error(`状态目录未找到 sunshine.conf：${paths.sunshineConf}`);
    }
    if (!existsFileSync(path.join(installDir, 'sunshine.exe'))) {
      throw new Error(`受保护安装目录缺少 sunshine.exe（${installDir}），服务可能未正确安装`);
    }
  }

  /** 解析一次受保护服务客户端；测试可注入 serviceClient 跳过探测。 */
  async resolveServiceClient() {
    if (this.serviceClientResolved) return this.serviceClient;
    this.serviceClientResolved = true;
    if (this.serviceClient) return this.serviceClient;
    if (process.env.POCA_CONSOLE_DISABLE_SERVICE === '1') {
      this.serviceDetail = '服务模式已被 POCA_CONSOLE_DISABLE_SERVICE=1 禁用（旧模式）';
      this.runtime.events.add({ source: 'console', level: 'info', message: this.serviceDetail });
      return null;
    }
    try {
      const found = await this.serviceClientFactory();
      if (found?.ok && found.client) {
        this.serviceClient = found.client;
        return this.serviceClient;
      }
      const code = found?.error?.code ?? 'service_unavailable';
      this.serviceDetail =
        code === 'service_config_missing'
          ? '未安装受保护服务（P1 可选）；Sunshine 由本控制台以当前用户权限拉起'
          : `受保护服务配置不可用：${found?.error?.message ?? '未知原因'}`;
      this.runtime.events.add({ source: 'console', level: 'info', message: `${this.serviceDetail}（旧模式）` });
      return null;
    } catch (error) {
      this.serviceDetail = `探测受保护服务失败：${errorText(error)}`;
      this.runtime.events.add({ source: 'console', level: 'warn', message: `${this.serviceDetail}；使用旧模式` });
      return null;
    }
  }

  /**
   * 探测服务是否可用。失败/未安装/请求失败都只是让 serviceMode=false，继续旧模式，
   * 绝不把异常抛给上线流程。
   */
  async detectServiceMode() {
    const client = await this.resolveServiceClient();
    if (!client) {
      this.serviceMode = false;
      return false;
    }
    try {
      const available =
        typeof client.isAvailable === 'function'
          ? await client.isAvailable({ timeoutMs: SERVICE_AVAILABILITY_TIMEOUT_MS })
          : Boolean((await client.status?.({ timeoutMs: SERVICE_AVAILABILITY_TIMEOUT_MS }))?.ok);
      this.serviceMode = available === true;
      if (available) {
        this.serviceDetail = this.serviceDetail ?? '受保护服务可用：Sunshine 将以 SYSTEM 在控制台会话运行';
      } else {
        this.serviceDetail = '检测到服务配置，但受保护服务不可达（将回退旧模式）';
      }
      return this.serviceMode;
    } catch (error) {
      this.serviceMode = false;
      this.serviceDetail = `受保护服务探测失败（将回退旧模式）：${errorText(error)}`;
      return false;
    }
  }

  /** 接管服务里已在运行的 Sunshine（daemon 重启/失败重试时不重复拉起）。 */
  async adoptExistingServiceSunshine() {
    if (!this.serviceClient || typeof this.serviceClient.status !== 'function') return;
    try {
      const status = await this.serviceClient.status();
      const sunshine = status?.ok ? status.sunshine : null;
      if (sunshine?.running && sunshine.pid) {
        this.adoptServiceSunshine(sunshine);
        this.startServiceStatusPolling();
        this.runtime.events.add({
          source: 'console',
          level: 'info',
          message: `受保护服务已有 Sunshine 在运行（PID ${sunshine.pid}），接管现有进程`,
        });
      }
    } catch {
      /* 探测失败按“没有现成进程”处理，后续 start-sunshine 会给出明确错误 */
    }
  }

  async assertNoExternalHostProcesses() {
    const procs = await collectProcessInfo();
    const managed = this.snapshot().managedPids;
    const managedSet = new Set(Object.values(managed).filter(Boolean));
    const external = [];
    for (const name of ['sunshine.exe', 'pocahost-agent.exe']) {
      for (const item of procs.byName?.[name] ?? []) {
        if (!managedSet.has(item.pid)) external.push(`${name}(PID ${item.pid})`);
      }
    }
    if (external.length) {
      throw new HttpError(
        409,
        'external_process',
        `检测到外部被控进程 ${external.join('、')}；控制台不接管外部进程，请先手动关闭后重试`,
      );
    }
  }

  resolveServerUrl() {
    const { settings } = this.runtime;
    const raw = settings.serverUrl ?? this.runtime.collector?.currentServiceUrl?.() ?? null;
    if (!raw) throw new Error('未配置服务端地址（settings.serverUrl 为空且设备未登记）');
    try {
      return normalizeServerUrl(raw);
    } catch (error) {
      throw new Error(`服务端地址无效：${errorText(error)}`);
    }
  }

  /** 经 powershell.exe DPAPI 解密 device.json 的 protected_token；令牌只在内存与子进程 env 中。 */
  async decryptDeviceToken() {
    const { paths } = this.runtime;
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'try {',
      ...PS_SECURITY_PRELUDE,
      '  $json = Get-Content -Raw -LiteralPath $env:POCA_DEVICE_FILE | ConvertFrom-Json',
      '  $secure = ConvertTo-SecureString $json.protected_token',
      "  [Console]::Out.Write((New-Object System.Net.NetworkCredential('', $secure)).Password)",
      '} catch {',
      "  [Console]::Error.Write('dpapi 解密失败：' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)",
      '  exit 1',
      '}',
    ].join('\n');
    const result = await runCommand(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 15000, env: { ...process.env, POCA_DEVICE_FILE: paths.deviceFile } },
    );
    if (result.code !== 0 || !result.stdout) {
      // 旧实现只抛一句「请确认 device.json 属于当前 Windows 用户」，把 powershell 的退出码与
      // stderr 都丢掉；实测中「控制台用管理员身份启动」同样会走到这里，旧文案会把人带偏。
      throw new Error(`DPAPI 解密设备令牌失败：${describeCommandFailure(result)}`);
    }
    const token = result.stdout.trim();
    if (!token) throw new Error('DPAPI 解密结果为空');
    return token;
  }

  /** 按当前模式启动 Sunshine：服务模式失败时回退到旧 spawn 模式并记录原因。 */
  async startSunshine(displayMode) {
    if (this.serviceMode && this.serviceClient) {
      const result = await this.startSunshineViaService(displayMode);
      if (result.ok) return;
      // 请求超时/响应异常时服务可能已经启动了 Sunshine；先查一次 status，避免直接回退
      // 再 spawn 出第二个 Sunshine（端口冲突/双进程）。
      try {
        const status = await this.serviceClient.status();
        const sunshine = status?.ok ? status.sunshine : null;
        if (sunshine?.running && sunshine.pid) {
          this.adoptServiceSunshine(sunshine);
          this.startServiceStatusPolling();
          return;
        }
      } catch {
        /* 状态查询也失败时按通用回退处理 */
      }
      const code = result.error?.code ?? 'service_error';
      const message = result.error?.message ?? '未知错误';
      this.legacyFallback = true;
      this.serviceMode = false;
      this.serviceDetail = `受保护服务启动 Sunshine 失败（${code}），本会话回退旧模式`;
      this.stopServiceStatusPolling();
      this.sun = this.newComponent();
      this.runtime.events.add({
        source: 'console',
        level: 'warn',
        message: `受保护服务启动 Sunshine 失败（${code}）：${message}；回退旧模式直接拉起 sunshine.exe（受保护游戏需手动提权）`,
      });
    }
    this.spawnSunshine(displayMode);
  }

  /** 服务模式启动参数：exe/cwd 在受保护目录，config/env 指向当前用户的会话状态。 */
  buildServiceStartPayload(displayMode) {
    const { paths } = this.runtime;
    const installDir = this.serviceClient?.config?.installDir || protectedInstallDir();
    const env = {
      POCAREMOTE_ACCOUNT_HOST: '1',
      POCAREMOTE_SESSION_FILE: paths.grantFile,
      POCAREMOTE_AUDIO_POLICY: paths.audioPolicyFile,
      // P3：受保护服务启动的 Sunshine 才允许切到 Winlogon GDI 采集/输入桌面同步。
      // 服务侧还会强制补上该变量，这里显式发送便于日志和协议自查。
      POCA_SERVICE_MODE: '1',
    };
    if (displayMode === 'virtual' || displayMode === 'privacy') {
      env.POCA_DISPLAY_TOOLS = displayMode;
    }
    return {
      exe: path.join(installDir, 'sunshine.exe'),
      config: paths.sunshineConf,
      cwd: installDir,
      env,
      displayMode,
    };
  }

  async startSunshineViaService(displayMode) {
    const client = this.serviceClient;
    let result;
    try {
      result = await client.startSunshine(this.buildServiceStartPayload(displayMode), {
        timeoutMs: SERVICE_REQUEST_TIMEOUT_MS,
      });
    } catch (error) {
      return { ok: false, error: { code: 'service_request_failed', message: errorText(error) } };
    }
    if (result?.ok) {
      this.adoptServiceSunshine({
        pid: result.pid,
        running: true,
        phase: 'starting',
        startedAt: result.sunshine?.startedAt ?? null,
        exitCode: null,
      });
      this.startServiceStatusPolling();
      this.runtime.events.add({
        source: 'console',
        level: 'info',
        message: `受保护服务已启动 Sunshine（PID ${result.pid ?? '未知'}，SYSTEM + 控制台会话）`,
      });
      return { ok: true };
    }
    // 服务正忙（例如另一个启动/停止进行中）：尝试直接接管它报告的进程。
    if (result?.error?.code === 'sunshine_busy') {
      try {
        const status = await client.status();
        const sunshine = status?.ok ? status.sunshine : null;
        if (sunshine?.running && sunshine.pid) {
          this.adoptServiceSunshine(sunshine);
          this.startServiceStatusPolling();
          return { ok: true };
        }
      } catch {
        /* 走通用失败回退 */
      }
    }
    return {
      ok: false,
      error: result?.error ?? { code: 'service_error', message: '受保护服务返回异常响应' },
    };
  }

  adoptServiceSunshine(sunshine) {
    this.sun = this.newComponent();
    this.sun.serviceMode = true;
    this.sun.pid = Number.isInteger(sunshine?.pid) && sunshine.pid > 0 ? sunshine.pid : null;
    this.sun.serviceRunning = Boolean(sunshine?.running);
    this.sun.servicePhase = sunshine?.phase ?? null;
    this.sun.serviceStartedAt = sunshine?.startedAt ?? null;
    this.sun.serviceExitCode = Number.isInteger(sunshine?.exitCode) ? sunshine.exitCode : null;
    this.sun.state = this.sun.serviceRunning ? 'starting' : sunshine?.phase === 'error' ? 'error' : 'stopped';
    this.sun.detail = 'Sunshine 由受保护服务 PocaHostSvc 以 SYSTEM 托管（控制台会话）';
  }

  startServiceStatusPolling() {
    if (this.servicePollTimer) return;
    this.servicePollTimer = setInterval(() => {
      this.pollServiceStatus().catch(() => {});
    }, SERVICE_POLL_MS);
    this.servicePollTimer.unref?.();
  }

  stopServiceStatusPolling() {
    if (this.servicePollTimer) clearInterval(this.servicePollTimer);
    this.servicePollTimer = null;
  }

  async pollServiceStatus() {
    if (!this.serviceClient || this.servicePollBusy) return;
    this.servicePollBusy = true;
    try {
      const result = await this.serviceClient.status();
      this.applyServiceStatus(result);
    } finally {
      this.servicePollBusy = false;
    }
  }

  /** 把服务 status 合并进 this.sun；Sunshine 意外退出时把 phase 置为 error。 */
  applyServiceStatus(result) {
    if (!result?.ok) {
      this.serviceStatusFailures += 1;
      if (this.serviceStatusFailures >= SERVICE_STATUS_FAILURE_LIMIT && this.sun.serviceMode && this.sun.serviceRunning) {
        this.sun.detail = `无法查询受保护服务状态（${result?.error?.code ?? 'error'}），沿用最后一次状态`;
      }
      return;
    }
    this.serviceStatusFailures = 0;
    const sunshine = result.sunshine ?? {};
    const running = Boolean(sunshine.running);
    if (Number.isInteger(sunshine.exitCode)) this.sun.serviceExitCode = sunshine.exitCode;
    this.sun.servicePhase = sunshine.phase ?? this.sun.servicePhase;
    this.sun.serviceStartedAt = sunshine.startedAt ?? this.sun.serviceStartedAt;
    this.sun.serviceRunning = running;
    if (running) {
      this.sun.pid = Number.isInteger(sunshine.pid) && sunshine.pid > 0 ? sunshine.pid : this.sun.pid;
      if (this.sun.state !== 'stopping') this.sun.state = 'running';
      return;
    }
    this.sun.pid = null;
    if (this.sun.state === 'stopping') {
      this.sun.state = 'stopped';
      return;
    }
    if (this.sun.state === 'running' || this.sun.state === 'starting') {
      this.sun.finished = true;
      this.sun.exited = true;
      this.sun.exitCode = this.sun.serviceExitCode;
      this.sun.state = sunshine.phase === 'error' ? 'error' : 'stopped';
      this.sun.detail = sunshine.detail || `Sunshine 已退出（exit=${this.sun.serviceExitCode ?? '未知'}）`;
      if (this.phase === 'online') {
        this.phase = 'error';
        this.lastError = this.sun.detail;
        this.stopServiceStatusPolling();
        this.runtime.events.add({
          source: 'console',
          level: 'error',
          message: `Sunshine 意外退出：${this.sun.detail}`,
        });
      }
    }
  }

  spawnSunshine(displayMode) {
    const { paths, settings } = this.runtime;
    const binDir = settings.binDir;
    const env = {
      ...process.env,
      POCAREMOTE_ACCOUNT_HOST: '1',
      POCAREMOTE_SESSION_FILE: paths.grantFile,
      // Sunshine 在每次新串流开始时读取该策略文件；控制台保存设置后无需重启 Sunshine。
      POCAREMOTE_AUDIO_POLICY: paths.audioPolicyFile,
    };
    // 策略只由控制台维护：清掉父进程可能残留的环境值，避免旧启动脚本覆盖界面设置。
    delete env.POCAREMOTE_AUDIO_TAKEOVER;
    // 显式覆盖父进程可能残留的 POCA_DISPLAY_TOOLS：物理模式必须不带该变量。
    delete env.POCA_DISPLAY_TOOLS;
    if (displayMode === 'virtual' || displayMode === 'privacy') {
      env.POCA_DISPLAY_TOOLS = displayMode;
    }
    this.sun = this.newComponent();
    this.sun.state = 'starting';
    let child;
    try {
      child = this.spawnProcess(path.join(binDir, 'sunshine.exe'), [paths.sunshineConf], {
        cwd: binDir,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
        env,
      });
    } catch (error) {
      throw new Error(`无法启动 Sunshine：${errorText(error)}`);
    }
    this.sun.child = child;
    this.sun.pid = child.pid ?? null;
    this.trackChild('sunshine', child);
  }

  spawnAgent({ token, wsUrl, certPath, streamPort }) {
    const { paths, settings } = this.runtime;
    const binDir = settings.binDir;
    this.agent = this.newComponent();
    this.agent.state = 'starting';
    // agent 的 Go log 写 stderr；追加到状态目录 agent.log，供控制台 tail 与 [session]/[p2p] 解析。
    let out = 'ignore';
    try {
      out = fs.openSync(paths.agentLog, 'a');
    } catch {
      out = 'ignore';
    }
    let child;
    try {
      child = spawn(
        path.join(binDir, 'pocahost-agent.exe'),
        [
          '--server',
          wsUrl,
          '--state',
          paths.stateDir,
          '--stream-cert',
          certPath,
          '--stream-port',
          String(streamPort),
          '--launcher-pid',
          String(process.pid),
        ],
        {
          cwd: binDir,
          windowsHide: true,
          stdio: ['ignore', 'ignore', out === 'ignore' ? 'ignore' : out],
          env: { ...process.env, POCA_DEVICE_TOKEN: token },
        },
      );
    } catch (error) {
      throw new Error(`无法启动账号代理：${errorText(error)}`);
    } finally {
      if (typeof out === 'number') {
        try {
          fs.closeSync(out);
        } catch {
          /* child 已继承句柄 */
        }
      }
    }
    this.agent.child = child;
    this.agent.pid = child.pid ?? null;
    this.trackChild('agent', child);
  }

  trackChild(kind, child) {
    const component = this.componentFor(kind);
    const label = LABELS[kind];
    const finish = (code, signal, error) => {
      if (component.finished) return;
      component.finished = true;
      component.exited = true;
      component.exitCode = Number.isInteger(code) ? code : null;
      if (error) {
        component.detail = `${label} 启动失败：${errorText(error)}`;
        component.state = 'error';
      } else {
        component.detail = component.detail ?? `${label} 已退出（exit=${code ?? signal ?? '未知'}）`;
      }
      if (this.phase === 'stopping' || this.intentionalStop) {
        component.state = 'stopped';
        return;
      }
      if (this.phase === 'starting') {
        component.state = 'error';
        return;
      }
      component.state = 'error';
      this.phase = 'error';
      this.lastError = component.detail;
      this.runtime.events.add({ source: 'console', level: 'error', message: `${label} 意外退出：${component.detail}` });
    };
    child.once('error', (error) => finish(null, null, error));
    child.once('exit', (code, signal) => finish(code, signal, null));
  }

  async waitForCert(certPath) {
    if (this.sun.serviceMode) return this.waitForCertViaService(certPath);
    const deadline = Date.now() + CERT_WAIT_MS;
    while (Date.now() < deadline) {
      if (existsFileSync(certPath)) return;
      if (this.sun.finished || this.sun.exited) {
        throw new Error(`Sunshine 在 stream-cert.pem 就绪前退出（exit=${this.sun.exitCode ?? '未知'}）`);
      }
      await sleep(250);
    }
    throw new Error(`等待 stream-cert.pem 超时（${CERT_WAIT_MS / 1000}s）：${certPath}`);
  }

  /** 服务模式等待证书：直接查服务 status，进程退出立即失败，不依赖 1s 轮询缓存。 */
  async waitForCertViaService(certPath) {
    const deadline = Date.now() + CERT_WAIT_MS;
    let failures = 0;
    while (Date.now() < deadline) {
      if (existsFileSync(certPath)) return;
      let result;
      try {
        result = await this.serviceClient.status();
      } catch (error) {
        result = { ok: false, error: { code: 'service_request_failed', message: errorText(error) } };
      }
      if (!result?.ok) {
        failures += 1;
        if (failures >= SERVICE_STATUS_FAILURE_LIMIT) {
          throw new Error(`无法查询受保护服务状态：${result?.error?.message ?? '未知错误'}`);
        }
      } else {
        failures = 0;
        const sunshine = result.sunshine ?? {};
        if (!sunshine.running) {
          throw new Error(
            `Sunshine 在 stream-cert.pem 就绪前退出（exit=${Number.isInteger(sunshine.exitCode) ? sunshine.exitCode : '未知'}）`,
          );
        }
      }
      await sleep(250);
    }
    throw new Error(`等待 stream-cert.pem 超时（${CERT_WAIT_MS / 1000}s）：${certPath}`);
  }

  /**
   * 显示模式：离线时只记录下次上线要用的模式；在线时按新模式重启 Sunshine
   * （虚拟屏/隐私屏由 Sunshine 启动参数决定，无法热插拔），重启期间会短暂断流。
   */
  async setDisplayMode(mode) {
    const next = normalizeDisplayMode(mode);
    const busy = this.phase === 'starting' || this.phase === 'stopping';
    if (busy) throw new HttpError(409, 'host_busy', `当前状态为 ${this.phase}，不能切换显示模式`);
    if (this.phase !== 'online' || next === this.displayMode) {
      this.displayMode = next;
      this.runtime.events.add({ source: 'console', level: 'info', message: `显示模式设为 ${next}（下次上线生效）` });
      return { ok: true, mode: next, applied: this.phase !== 'online' };
    }
    this.runtime.events.add({ source: 'console', level: 'info', message: `切换显示模式为 ${next}，重启 Sunshine` });
    await this.stop();
    const result = await this.start({ displayMode: next });
    return { ok: true, mode: next, applied: true, phase: result.phase };
  }

  async stop() {
    if (this.phase === 'idle') return { ok: true, phase: 'idle' };
    if (this.phase === 'starting') throw new HttpError(409, 'host_busy', '上线进行中，暂不能下线');
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = this.doStop();
    try {
      return await this.stopPromise;
    } finally {
      this.stopPromise = null;
    }
  }

  async doStop() {
    const { runtime } = this;
    this.phase = 'stopping';
    this.intentionalStop = true;
    runtime.events.add({ source: 'console', level: 'info', message: '收到下线请求' });
    try {
      await this.killComponent('agent', GRACE_KILL_MS);
      await this.killComponent('sunshine', GRACE_KILL_MS);
      this.agent.state = 'stopped';
      this.sun.state = 'stopped';
      this.phase = 'idle';
      this.lastError = null;
      runtime.events.add({ source: 'console', level: 'info', message: '已下线' });
      return { ok: true, phase: 'idle' };
    } catch (error) {
      // 停止失败必须脱离 stopping，否则后续动作都会被 host_busy 卡住。
      this.phase = 'error';
      this.lastError = errorText(error);
      runtime.events.add({ source: 'console', level: 'error', message: `下线失败：${this.lastError}` });
      throw new HttpError(500, 'stop_failed', `下线失败：${this.lastError}`);
    } finally {
      this.intentionalStop = false;
      this.stopServiceStatusPolling();
    }
  }

  async killComponent(kind, graceMs) {
    const component = this.componentFor(kind);
    const label = LABELS[kind];
    if (kind === 'sunshine' && component.serviceMode) {
      return this.stopServiceSunshine(component, graceMs);
    }
    const pid = component.pid;
    if (!pid || !this.componentAlive(component)) {
      component.state = 'stopped';
      return true;
    }
    component.state = 'stopping';
    // 1) 不带 /F：先请求正常退出（等价于关闭窗口消息）
    await runCommand('taskkill', ['/PID', String(pid)], { timeout: 5000 });
    if (await this.waitChildExit(component, graceMs)) {
      component.state = 'stopped';
      return true;
    }
    this.runtime.events.add({
      source: 'console',
      level: 'warn',
      message: `${label} 未在 ${Math.round(graceMs / 1000)}s 内退出，改用强制终止`,
    });
    // 2) 仍未退出才 /F
    await runCommand('taskkill', ['/F', '/PID', String(pid)], { timeout: 5000 });
    const forced = await this.waitChildExit(component, FORCE_KILL_WAIT_MS);
    if (forced) {
      component.state = 'stopped';
      return true;
    }
    component.state = 'error';
    component.detail = `${label} 进程无法终止（PID ${pid}）`;
    this.runtime.events.add({ source: 'console', level: 'error', message: component.detail });
    return false;
  }

  /** 服务模式停止 Sunshine：请求服务停止并轮询 status 直到不在运行。 */
  async stopServiceSunshine(component, graceMs) {
    component.state = 'stopping';
    if (!this.serviceClient) {
      component.state = 'stopped';
      component.serviceRunning = false;
      return true;
    }
    let result;
    try {
      result = await this.serviceClient.stopSunshine({ timeoutMs: SERVICE_REQUEST_TIMEOUT_MS });
    } catch (error) {
      result = { ok: false, error: { code: 'service_request_failed', message: errorText(error) } };
    }
    if (!result?.ok) {
      // 请求失败时仍再看一眼真实状态：可能已经停止，也可能服务只是短暂不可达。
      if (await this.waitServiceStopped(graceMs)) {
        component.state = 'stopped';
        component.serviceRunning = false;
        component.pid = null;
        this.stopServiceStatusPolling();
        return true;
      }
      component.state = 'error';
      component.detail = `停止受保护服务中的 Sunshine 失败：${result?.error?.message ?? '未知错误'}`;
      this.runtime.events.add({ source: 'console', level: 'error', message: component.detail });
      return false;
    }
    const stopped = await this.waitServiceStopped(graceMs + FORCE_KILL_WAIT_MS);
    if (stopped) {
      component.state = 'stopped';
      component.serviceRunning = false;
      component.pid = null;
      component.exitCode = component.serviceExitCode;
      this.stopServiceStatusPolling();
      return true;
    }
    component.state = 'error';
    component.detail = '受保护服务未在超时内停止 Sunshine';
    this.runtime.events.add({ source: 'console', level: 'error', message: component.detail });
    return false;
  }

  async waitServiceStopped(ms) {
    if (!this.serviceClient) return true;
    const deadline = Date.now() + Math.max(100, ms);
    while (Date.now() < deadline) {
      let result;
      try {
        result = await this.serviceClient.status();
      } catch {
        result = { ok: false };
      }
      if (result?.ok) {
        if (!result.sunshine?.running) return true;
        this.applyServiceStatus(result);
      }
      await sleep(SERVICE_STOP_POLL_MS);
    }
    return false;
  }

  waitChildExit(component, ms) {
    if (!component.child || component.finished || component.exited) return Promise.resolve(true);
    if (component.child.exitCode !== null) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        component.child?.removeListener('exit', onExit);
        resolve(value);
      };
      const onExit = () => finish(true);
      const timer = setTimeout(() => finish(false), Math.max(100, ms));
      component.child.once('exit', onExit);
    });
  }

  async cleanupAfterFailedStart() {
    this.intentionalStop = true;
    try {
      await this.killComponent('agent', FAILED_START_CLEANUP_GRACE_MS);
      await this.killComponent('sunshine', FAILED_START_CLEANUP_GRACE_MS);
    } catch {
      /* 清理失败不覆盖启动错误 */
    } finally {
      this.agent.state = 'stopped';
      this.sun.state = 'stopped';
      this.intentionalStop = false;
      this.stopServiceStatusPolling();
    }
  }

  /** daemon 退出时的清理：只处理本实例拉起的进程。 */
  async shutdown() {
    this.intentionalStop = true;
    try {
      await this.killComponent('agent', FAILED_START_CLEANUP_GRACE_MS);
      await this.killComponent('sunshine', FAILED_START_CLEANUP_GRACE_MS);
    } catch {
      /* 尽力而为 */
    } finally {
      this.phase = 'idle';
      this.intentionalStop = false;
      this.stopServiceStatusPolling();
    }
  }

  /** daemon 关闭时清理定时器（main.mjs 在 shutdown 之后调用；可重复调用）。 */
  close() {
    this.stopServiceStatusPolling();
  }
}
