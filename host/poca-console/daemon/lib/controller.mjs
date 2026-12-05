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

const CERT_WAIT_MS = 30000;
const EARLY_EXIT_WAIT_MS = 1500;
const GRACE_KILL_MS = 5000;
const FORCE_KILL_WAIT_MS = 2000;
const FAILED_START_CLEANUP_GRACE_MS = 3000;

const LABELS = { sunshine: 'Sunshine', agent: '账号代理' };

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
  constructor(runtime) {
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
    };
  }

  /** kind 到实际组件字段的映射：sunshine 用 this.sun。 */
  componentFor(kind) {
    return kind === 'sunshine' ? this.sun : this[kind];
  }

  componentAlive(component) {
    return Boolean(component.child && !component.finished && !component.exited && component.child.exitCode === null);
  }

  pidOf(component) {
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
      this.validateEnvironment();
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

      this.spawnSunshine(displayMode);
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
      child = spawn(path.join(binDir, 'sunshine.exe'), [paths.sunshineConf], {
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
    }
  }

  async killComponent(kind, graceMs) {
    const component = this.componentFor(kind);
    const label = LABELS[kind];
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
    }
  }
}
