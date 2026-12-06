// 路径解析、console.json 设置读写与 PUT 校验。
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HttpError,
  IS_WINDOWS,
  ensureDir,
  errorText,
  existsFileSync,
  readTextSafe,
  runCommand,
  writeFileAtomic,
} from './util.mjs';
import { parseDeviceIdentity, parseSunshineConf } from './parsers.mjs';
import { DRIVER_SOURCE_MODES, normalizeDriverMirror } from './driver-core.mjs';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DAEMON_DIR = path.resolve(LIB_DIR, '..');
export const CONSOLE_ROOT = path.resolve(DAEMON_DIR, '..'); // host/poca-console
export const REPO_ROOT = path.resolve(CONSOLE_ROOT, '..', '..');

export const DAEMON_VERSION = '0.1.0';
export const DEFAULT_CONSOLE_PORT = 47800;
export const DEFAULT_SUNSHINE_PORT = 47989;
export const DEV_ORIGIN = 'http://127.0.0.1:5173';
export const DEFAULT_BIN_DIR_NAME = 'PocaRemote-Windows-Host-326';

export const MAX_BODY_BYTES = 1024 * 1024;
export const EVENTS_MAX_BYTES = 1024 * 1024;

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

export function defaultStateDir() {
  return path.join(localAppData(), 'PocaRemote', 'AccountHost');
}

export function defaultDataDir() {
  return path.join(localAppData(), 'PocaRemote', 'Console');
}

export function defaultDistDir() {
  return path.join(CONSOLE_ROOT, 'web', 'dist');
}

/** 默认二进制目录：环境变量优先，其次仓库 dist 下的发行目录，最后是安装包根目录。
 *
 * 安装包把 sunshine.exe 放在 poca-console 的同级目录（poca-console 位于安装根下一级），
 * 因此 CONSOLE_ROOT/.. 命中时无需用户手动选择 binDir。
 */
export function defaultBinDirCandidates() {
  return [
    process.env.POCA_CONSOLE_BIN_DIR,
    process.env.POCA_REMOTE_BIN_DIR,
    path.join(REPO_ROOT, 'dist', 'm1', DEFAULT_BIN_DIR_NAME),
    path.join(CONSOLE_ROOT, '..'),
    path.join(DAEMON_DIR, '..', 'bin'),
  ].filter((value) => typeof value === 'string' && value.length > 0);
}

export function resolveDefaultBinDir() {
  for (const candidate of defaultBinDirCandidates()) {
    const dir = path.resolve(candidate);
    if (existsFileSync(path.join(dir, 'sunshine.exe'))) return dir;
  }
  return path.resolve(defaultBinDirCandidates()[0] ?? path.join(REPO_ROOT, 'dist', 'm1', DEFAULT_BIN_DIR_NAME));
}

/** 所有运行期路径。测试可用 --state-dir/--data-dir/--dist 覆盖，默认值符合契约。 */
export function makePaths({ stateDir, dataDir, distDir, binDir } = {}) {
  const state = path.resolve(stateDir || defaultStateDir());
  const data = path.resolve(dataDir || defaultDataDir());
  return {
    stateDir: state,
    dataDir: data,
    consoleFile: path.join(data, 'console.json'),
    eventsFile: path.join(data, 'events.jsonl'),
    // 「记住登录」的管理员令牌（DPAPI 保护后存盘）；默认不存在 = 仅内存会话。
    adminSessionFile: path.join(data, 'admin-session.json'),
    deviceFile: path.join(state, 'device.json'),
    sunshineConf: path.join(state, 'sunshine.conf'),
    streamCert: path.join(state, 'stream-cert.pem'),
    streamKey: path.join(state, 'stream-key.pem'),
    grantFile: path.join(state, 'poca-session.json'),
    // Sunshine reads this policy at the start of each new stream (POCAREMOTE_AUDIO_POLICY).
    audioPolicyFile: path.join(state, 'host-audio'),
    sunshineLog: path.join(state, 'sunshine.log'),
    agentLog: path.join(state, 'agent.log'),
    guardLog: path.join(state, 'guard.log'),
    monitorsScript: path.join(DAEMON_DIR, 'scripts', 'monitors.ps1'),
    distDir: path.resolve(distDir || defaultDistDir()),
    binDirHint: binDir ? path.resolve(binDir) : null,
  };
}

/** 校验并规范化服务地址：必须 https、无 userinfo/query/hash。返回去掉尾部斜杠的字符串。 */
export function normalizeServerUrl(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_server_url', 'serverUrl 必须是字符串');
  const text = value.trim();
  if (!text) throw new HttpError(400, 'invalid_server_url', 'serverUrl 不能为空');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, 'invalid_server_url', 'serverUrl 不是合法 URL');
  }
  if (url.protocol !== 'https:') throw new HttpError(400, 'invalid_server_url', 'serverUrl 必须使用 https');
  if (url.username || url.password) throw new HttpError(400, 'invalid_server_url', 'serverUrl 不能包含账号信息');
  if (url.search || url.hash) throw new HttpError(400, 'invalid_server_url', 'serverUrl 不能包含 query/hash');
  if (!url.hostname) throw new HttpError(400, 'invalid_server_url', 'serverUrl 缺少主机名');
  const suffix = url.pathname && url.pathname !== '/' ? url.pathname.replace(/\/+$/, '') : '';
  return `${url.origin}${suffix}`;
}

function validatePort(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1030 || number > 65514) {
    throw new HttpError(400, 'invalid_port', 'port 必须是 1030..65514 的整数');
  }
  return number;
}

function validateConsolePort(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1024 || number > 65535) {
    throw new HttpError(400, 'invalid_console_port', 'consolePort 必须是 1024..65535 的整数');
  }
  return number;
}

function validateDeviceName(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_device_name', 'deviceName 必须是字符串');
  const text = value.trim();
  if (!text || text.length > 64) throw new HttpError(400, 'invalid_device_name', 'deviceName 长度需在 1..64');
  return text;
}

function validateBinDir(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) {
    throw new HttpError(400, 'invalid_bin_dir', 'binDir 必须是绝对路径');
  }
  const dir = path.resolve(value);
  if (!existsFileSync(path.join(dir, 'sunshine.exe'))) {
    throw new HttpError(400, 'invalid_bin_dir', 'binDir 下未找到 sunshine.exe');
  }
  return dir;
}

/** 读取 device.json（只取 service/id）与 sunshine.conf，用于默认设置。 */
export async function loadEnrollment(paths) {
  const [deviceText, confText] = await Promise.all([
    readTextSafe(paths.deviceFile),
    readTextSafe(paths.sunshineConf),
  ]);
  return {
    identity: parseDeviceIdentity(deviceText),
    conf: parseSunshineConf(confText),
    confText,
  };
}

export async function defaultSettings(paths, binDirOverride = null) {
  const { identity, conf } = await loadEnrollment(paths);
  return {
    serverUrl: identity.service ?? null,
    deviceName: os.hostname(),
    port: conf.port ?? DEFAULT_SUNSHINE_PORT,
    binDir: binDirOverride ? path.resolve(binDirOverride) : resolveDefaultBinDir(),
    consolePort: DEFAULT_CONSOLE_PORT,
    autoStart: false,
    // 开机自启把控制台拉起来后是否自动上线；默认关闭，由设置页显式开启。
    autoOnline: false,
    // 默认沿用上游行为：串流时把系统默认播放设备切到虚拟声卡。
    audioTakeover: true,
    driverSource: 'auto',
    driverMirror: null,
  };
}

function sanitizeLoadedSettings(raw, defaults) {
  const merged = { ...defaults };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return merged;

  if (typeof raw.serverUrl === 'string') {
    try {
      merged.serverUrl = normalizeServerUrl(raw.serverUrl);
    } catch {
      /* 保留默认值 */
    }
  }
  if (typeof raw.deviceName === 'string' && raw.deviceName.trim() && raw.deviceName.trim().length <= 64) {
    merged.deviceName = raw.deviceName.trim();
  }
  if (Number.isInteger(raw.port) && raw.port >= 1030 && raw.port <= 65514) merged.port = raw.port;
  if (typeof raw.binDir === 'string' && path.isAbsolute(raw.binDir)) merged.binDir = path.resolve(raw.binDir);
  if (Number.isInteger(raw.consolePort) && raw.consolePort >= 1024 && raw.consolePort <= 65535) {
    merged.consolePort = raw.consolePort;
  }
  if (typeof raw.autoStart === 'boolean') merged.autoStart = raw.autoStart;
  if (typeof raw.autoOnline === 'boolean') merged.autoOnline = raw.autoOnline;
  if (typeof raw.audioTakeover === 'boolean') merged.audioTakeover = raw.audioTakeover;
  if (DRIVER_SOURCE_MODES.includes(raw.driverSource)) merged.driverSource = raw.driverSource;
  if (typeof raw.driverMirror === 'string' && raw.driverMirror.trim()) {
    try {
      merged.driverMirror = normalizeDriverMirror(raw.driverMirror);
    } catch {
      /* 保留默认值 null */
    }
  }
  return merged;
}

/** 读取 console.json（可缺失/损坏）并叠加在默认值上。 */
export async function loadSettings(paths, { binDirOverride = null } = {}) {
  const defaults = await defaultSettings(paths, binDirOverride);
  const text = await readTextSafe(paths.consoleFile);
  if (!text) return defaults;
  try {
    return sanitizeLoadedSettings(JSON.parse(text), defaults);
  } catch {
    return defaults;
  }
}

export async function saveSettings(paths, settings) {
  await ensureDir(paths.dataDir);
  const body = `${JSON.stringify(settingsForApi(settings), null, 2)}\n`;
  await writeFileAtomic(paths.consoleFile, body);
  await restrictFileAcl(paths.consoleFile);
}

/**
 * 最佳努力把 console.json 限制为当前用户可读写（Windows 下用 icacls 关继承）。
 * 失败不影响保存（例如非 Windows 或受限环境）。
 */
async function restrictFileAcl(file) {
  if (!IS_WINDOWS) return;
  const user = process.env.USERNAME ? `${process.env.USERDOMAIN ?? os.hostname()}\\${process.env.USERNAME}` : null;
  if (!user) return;
  try {
    const result = await runCommand('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], { timeout: 3000 });
    if (result.code !== 0) {
      // 授予失败时恢复继承，避免把文件 ACL 改坏导致读不到。
      await runCommand('icacls', [file, '/reset'], { timeout: 3000 });
    }
  } catch {
    /* 最佳努力 */
  }
}

/** GET /api/settings 与 PUT 响应使用的字段（契约字段，顺序固定）。 */
export function settingsForApi(settings) {
  return {
    serverUrl: settings.serverUrl ?? null,
    deviceName: settings.deviceName ?? null,
    port: settings.port ?? DEFAULT_SUNSHINE_PORT,
    binDir: settings.binDir ?? null,
    consolePort: settings.consolePort ?? DEFAULT_CONSOLE_PORT,
    autoStart: Boolean(settings.autoStart),
    autoOnline: Boolean(settings.autoOnline),
    audioTakeover: settings.audioTakeover !== false,
    driverSource: DRIVER_SOURCE_MODES.includes(settings.driverSource) ? settings.driverSource : 'auto',
    driverMirror: settings.driverMirror ?? null,
  };
}

/**
 * PUT /api/settings：只校验并合并请求中出现的字段。
 * 返回新设置对象；非法字段抛 HttpError(400, 'invalid_*')。
 */
export function applySettingsPatch(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new HttpError(400, 'bad_request', '请求体必须是 JSON 对象');
  }
  const next = { ...current };
  if (Object.hasOwn(patch, 'serverUrl')) next.serverUrl = normalizeServerUrl(patch.serverUrl);
  if (Object.hasOwn(patch, 'deviceName')) next.deviceName = validateDeviceName(patch.deviceName);
  if (Object.hasOwn(patch, 'port')) next.port = validatePort(patch.port);
  if (Object.hasOwn(patch, 'binDir')) next.binDir = validateBinDir(patch.binDir);
  if (Object.hasOwn(patch, 'consolePort')) next.consolePort = validateConsolePort(patch.consolePort);
  if (Object.hasOwn(patch, 'autoStart')) {
    if (typeof patch.autoStart !== 'boolean') {
      throw new HttpError(400, 'invalid_auto_start', 'autoStart 必须是布尔值');
    }
    next.autoStart = patch.autoStart;
  }
  if (Object.hasOwn(patch, 'autoOnline')) {
    if (typeof patch.autoOnline !== 'boolean') {
      throw new HttpError(400, 'invalid_auto_online', 'autoOnline 必须是布尔值');
    }
    next.autoOnline = patch.autoOnline;
  }
  if (Object.hasOwn(patch, 'audioTakeover')) {
    if (typeof patch.audioTakeover !== 'boolean') {
      throw new HttpError(400, 'invalid_audio_takeover', 'audioTakeover 必须是布尔值');
    }
    next.audioTakeover = patch.audioTakeover;
  }
  if (Object.hasOwn(patch, 'driverSource')) {
    if (!DRIVER_SOURCE_MODES.includes(patch.driverSource)) {
      throw new HttpError(400, 'invalid_driver_source', 'driverSource 必须是 auto / direct / mirror');
    }
    next.driverSource = patch.driverSource;
  }
  if (Object.hasOwn(patch, 'driverMirror')) {
    try {
      next.driverMirror = normalizeDriverMirror(patch.driverMirror);
    } catch (error) {
      throw new HttpError(400, 'invalid_driver_mirror', errorText(error) || 'driverMirror 不合法');
    }
  }
  return next;
}

/** 动作接口允许的 Origin 集合（当前控制台端口 + --dev 的 Vite 地址）。 */
export function allowedOrigins(consolePort, devMode) {
  const origins = new Set([
    `http://127.0.0.1:${consolePort}`,
    `http://localhost:${consolePort}`,
  ]);
  if (devMode) {
    origins.add(DEV_ORIGIN);
    origins.add('http://localhost:5173');
  }
  return origins;
}
