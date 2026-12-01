// 虚拟屏驱动（MttVDD）管理的纯逻辑与系统外壳。
// 设计依据：docs/host-console-driver.md（复用成熟项目 + 固定哈希 + 多镜像）。
// 本文件不持有运行状态；DriverManager（driver.mjs）负责操作编排与快照。
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { IS_WINDOWS, errorText, isoAt, sleep } from './util.mjs';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DAEMON_DIR = path.resolve(LIB_DIR, '..');
export const MANIFEST_FILE = path.join(DAEMON_DIR, 'driver-manifest.json');
export const INSTALL_SCRIPT = path.join(DAEMON_DIR, 'scripts', 'driver-install.ps1');
export const DEVICE_SCRIPT = path.join(DAEMON_DIR, 'scripts', 'driver-device.ps1');

export const DRIVER_SOURCE_MODES = ['auto', 'direct', 'mirror'];
export const DRIVER_STATES = ['unknown', 'not-installed', 'staged', 'installed-disabled', 'installed-enabled'];
export const OPERATION_PHASES = ['idle', 'running', 'waiting-elevation', 'succeeded', 'failed', 'cancelled'];

/** 当前进程对应的驱动包架构键；不支持时返回 null。 */
export function detectArch(arch = process.arch) {
  if (arch === 'x64') return 'x64';
  if (arch === 'arm64') return 'arm64';
  return null;
}

export function platformInfo(platform = process.platform, arch = process.arch) {
  const key = detectArch(arch);
  return {
    os: platform,
    arch,
    packageArch: key,
    supported: platform === 'win32' && key !== null,
  };
}

/** 读取并校验 driver-manifest.json（同步，daemon 启动期一次）。 */
export function loadManifest(file = MANIFEST_FILE) {
  let raw;
  try {
    raw = fsSync.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`读取驱动清单失败：${errorText(error)}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new Error('驱动清单不是合法 JSON');
  }
  validateManifest(manifest);
  return manifest;
}

function isHex64(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value);
}

/** 证书指纹：SHA-1（40）或 SHA-256（64）十六进制。 */
function isFingerprint(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$/.test(value);
}

function requireHttpsUrl(value, label) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    throw new Error(`驱动清单 ${label} 不是合法 URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`驱动清单 ${label} 必须是 https`);
  return url.toString();
}

/** 驱动清单自检：字段与固定哈希完整才允许进入下载/安装流程。 */
export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') throw new Error('驱动清单为空');
  if (typeof manifest.id !== 'string' || !manifest.id) throw new Error('驱动清单缺少 id');
  if (typeof manifest.release !== 'string' || !manifest.release) throw new Error('驱动清单缺少 release');
  const device = manifest.device;
  if (!device || typeof device.hardwareId !== 'string' || !/^Root\\[A-Za-z0-9_]+$/.test(device.hardwareId)) {
    throw new Error('驱动清单 device.hardwareId 不合法（只允许 Root\\<名>）');
  }
  if (typeof device.classGuid !== 'string' || !/^\{[0-9a-fA-F-]{36}\}$/.test(device.classGuid)) {
    throw new Error('驱动清单 device.classGuid 不合法');
  }
  for (const arch of ['x64', 'arm64']) {
    const asset = manifest.assets?.[arch];
    if (!asset) throw new Error(`驱动清单缺少 ${arch} 驱动包`);
    requireHttpsUrl(asset.url, `assets.${arch}.url`);
    if (!Number.isInteger(asset.sizeBytes) || asset.sizeBytes <= 0) throw new Error(`assets.${arch}.sizeBytes 不合法`);
    if (!isHex64(asset.sha256)) throw new Error(`assets.${arch}.sha256 不合法`);
    if (typeof asset.packageDir !== 'string' || !asset.packageDir) throw new Error(`assets.${arch}.packageDir 不合法`);
    for (const name of [asset.files?.inf, asset.files?.dll, asset.files?.cat]) {
      if (typeof name !== 'string' || !name) throw new Error(`assets.${arch}.files 不完整`);
      if (!isHex64(asset.files?.hashes?.[name])) throw new Error(`assets.${arch}.files.hashes 缺少 ${name}`);
    }
    if (!isFingerprint(asset.signer?.thumbprint)) throw new Error(`assets.${arch}.signer.thumbprint 不合法`);
  }
  const tool = manifest.tool;
  if (!tool) throw new Error('驱动清单缺少 tool');
  requireHttpsUrl(tool.url, 'tool.url');
  if (!Number.isInteger(tool.sizeBytes) || tool.sizeBytes <= 0) throw new Error('tool.sizeBytes 不合法');
  if (!isHex64(tool.sha256)) throw new Error('tool.sha256 不合法');
  for (const arch of ['x64', 'arm64']) {
    const exe = tool.exe?.[arch];
    if (!exe || typeof exe.path !== 'string' || !isHex64(exe.sha256)) {
      throw new Error(`驱动清单 tool.exe.${arch} 不完整`);
    }
  }
  if (!Array.isArray(manifest.mirrors) || manifest.mirrors.length === 0) throw new Error('驱动清单缺少 mirrors');
  for (const mirror of manifest.mirrors) {
    if (typeof mirror.id !== 'string' || !mirror.id) throw new Error('mirror 缺少 id');
    if (typeof mirror.template !== 'string' || !mirror.template.includes('{url}')) {
      throw new Error(`mirror ${mirror.id} 的 template 必须包含 {url}`);
    }
    const probe = mirror.template.replace('{url}', 'https://github.com/x/y');
    requireHttpsUrl(probe, `mirrors.${mirror.id}.template`);
  }
  return manifest;
}

/** 自定义镜像前缀：http(s)、无账号/查询/片段；规范化为以 / 结尾的前缀。 */
export function normalizeDriverMirror(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new Error('自定义镜像必须是字符串');
  const text = value.trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('自定义镜像不是合法 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('自定义镜像必须使用 http/https');
  if (url.username || url.password) throw new Error('自定义镜像不能包含账号信息');
  if (url.search || url.hash) throw new Error('自定义镜像不能包含 query/hash');
  const suffix = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  return `${url.origin}${suffix}/`;
}

/**
 * 生成某个资产的候选下载地址（按尝试顺序）。
 * - auto：直连 → 自定义镜像 → 内置镜像
 * - direct：只直连
 * - mirror：自定义镜像 → 内置镜像 → 直连兜底
 */
export function buildAssetUrls(manifest, assetUrl, { mode = 'auto', customMirror = null } = {}) {
  const direct = { url: String(assetUrl), source: 'direct' };
  const custom =
    customMirror && normalizeDriverMirror(customMirror)
      ? { url: `${normalizeDriverMirror(customMirror)}${assetUrl}`, source: 'mirror:custom' }
      : null;
  const builtin = (manifest.mirrors ?? []).map((mirror) => ({
    url: String(mirror.template).replace('{url}', String(assetUrl)),
    source: `mirror:${mirror.id}`,
  }));
  let ordered;
  if (mode === 'direct') ordered = [direct];
  else if (mode === 'mirror') ordered = [custom, ...builtin, direct];
  else ordered = [direct, custom, ...builtin];
  const seen = new Set();
  return ordered.filter((entry) => {
    if (!entry || !entry.url || seen.has(entry.url)) return false;
    seen.add(entry.url);
    return true;
  });
}

/** 解析 pnputil 的 CSV 输出（表头 + 引号字段）。 */
export function parseCsvText(text) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]);
  const rows = [];
  for (const line of lines.slice(1)) {
    const values = parseCsvLine(line);
    if (values.length < 2) continue;
    const row = {};
    for (let i = 0; i < header.length; i += 1) row[header[i]] = values[i] ?? '';
    rows.push(row);
  }
  return rows;
}

/** 单行 CSV（支持双引号转义），与 util.parseCsvLine 相同语义但此处独立以避免循环依赖。 */
export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  const text = String(line ?? '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function field(row, name) {
  if (!row || typeof row !== 'object') return '';
  if (Object.hasOwn(row, name)) return row[name];
  const key = Object.keys(row).find((item) => item.toLowerCase() === String(name).toLowerCase());
  return key ? row[key] : '';
}

/** pnputil /enum-drivers /format csv → 驱动包行。 */
export function parseDriverStoreCsv(text) {
  return parseCsvText(text).map((row) => ({
    publishedName: String(field(row, 'DriverName') ?? '').trim(),
    originalName: String(field(row, 'OriginalName') ?? '').trim(),
    providerName: String(field(row, 'ProviderName') ?? '').trim(),
    className: String(field(row, 'ClassName') ?? '').trim(),
    driverVersion: String(field(row, 'DriverVersion') ?? '').trim(),
    signerName: String(field(row, 'SignerName') ?? '').trim(),
  }));
}

/** pnputil /enum-devices /format csv → 设备行。 */
export function parsePnpDeviceCsv(text) {
  return parseCsvText(text).map((row) => ({
    instanceId: String(field(row, 'InstanceId') ?? '').trim(),
    description: String(field(row, 'DeviceDescription') ?? '').trim(),
    className: String(field(row, 'ClassName') ?? '').trim(),
    classGuid: String(field(row, 'ClassGuid') ?? '').trim(),
    manufacturer: String(field(row, 'ManufacturerName') ?? '').trim(),
    status: String(field(row, 'Status') ?? '').trim(),
    problemCode: String(field(row, 'ProblemCode') ?? '').trim() || null,
    driverName: String(field(row, 'DriverName') ?? '').trim(),
  }));
}

/** 在本机驱动库里找 MttVDD 驱动包（按 INF 原始文件名）。 */
export function findDriverPackage(driverRows) {
  return (driverRows ?? []).find((row) => row.originalName.toLowerCase() === 'mttvdd.inf') ?? null;
}

/** 设备状态语义：只有 Started 视为已启用；Disabled / ProblemCode 22 归为已禁用。 */
export function deviceStatusOf(device) {
  if (!device) return { status: 'unknown', enabled: false };
  const status = String(device.status ?? '').toLowerCase();
  const problem = Number(device.problemCode);
  if (status === 'started' && !problem) return { status: 'started', enabled: true };
  if (status === 'disabled' || problem === 22) return { status: 'disabled', enabled: false };
  if (problem) return { status: 'problem', enabled: false };
  if (status === 'stopped') return { status: 'stopped', enabled: false };
  return { status: 'unknown', enabled: false };
}

/** 统一驱动版本字符串用于比较（DriverVer 在 pnputil CSV 里是 "12/24/2024 11.30.4.434"）。 */
export function normalizeDriverVersion(value) {
  return String(value ?? '')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const VIRTUAL_ADAPTER_PATTERN = /virtual|idd|vdd|indirect/i;

/**
 * 由驱动包行 + 显示器设备行推导安装状态。
 * 设备优先：有 MttVDD 设备即已安装；只有驱动包没有设备时是 staged。
 */
export function deriveDriverStatus(manifest, driverPackage, displayDevices) {
  const expectedGuid = String(manifest?.device?.classGuid ?? '').toLowerCase();
  const packageName = driverPackage?.publishedName?.toLowerCase() ?? null;
  const ours = (displayDevices ?? []).filter((device) => {
    if (packageName && String(device.driverName).toLowerCase() === packageName) return true;
    // 驱动包已更换/未知时按厂商与描述兜底识别（只认 MttVDD 的硬件 ID 特征）。
    const provider = String(device.manufacturer ?? '').toLowerCase();
    const description = String(device.description ?? '').toLowerCase();
    return provider === 'mikethetech' || (description.includes('virtual display driver') && expectedGuid);
  });
  const device = ours[0] ?? null;
  const status = deviceStatusOf(device);
  const installed = Boolean(driverPackage || device);
  const state = device
    ? status.enabled
      ? 'installed-enabled'
      : 'installed-disabled'
    : installed
      ? 'staged'
      : 'not-installed';
  const installedVersion = driverPackage?.driverVersion ?? null;
  const updateAvailable =
    Boolean(driverPackage && manifest?.device?.infDriverVer) &&
    normalizeDriverVersion(installedVersion) !== normalizeDriverVersion(manifest.device.infDriverVer);
  const otherVirtualAdapters = expectedGuid
    ? (displayDevices ?? [])
        .filter((item) => !ours.includes(item))
        .filter((item) => {
          const text = `${item.description} ${item.manufacturer}`;
          return VIRTUAL_ADAPTER_PATTERN.test(text);
        })
        .map((item) => ({
          instanceId: item.instanceId || null,
          description: item.description || null,
          provider: item.manufacturer || null,
          status: deviceStatusOf(item).status,
        }))
    : [];
  return {
    installed,
    installedVersion,
    updateAvailable,
    state,
    device: device
      ? {
          instanceId: device.instanceId || null,
          description: device.description || null,
          provider: device.manufacturer || null,
          status: status.status,
          problemCode: device.problemCode ? Number(device.problemCode) : null,
          enabled: status.enabled,
        }
      : null,
    otherVirtualAdapters,
  };
}

export function formatBytes(value) {
  if (value === null || value === undefined || value === '') return '—';
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileMtimeIso(file) {
  try {
    return isoAt(fsSync.statSync(file).mtime);
  } catch {
    return null;
  }
}

export async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const handle = await fs.open(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close().catch(() => {});
  }
  return hash.digest('hex');
}

export async function fileSize(file) {
  try {
    const st = await fs.stat(file);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

/**
 * 执行命令并把 stdout/stderr 重定向到临时文件（不依赖管道）。
 * 返回值永不 reject：{code, signal, stdout, stderr, timedOut, error}。
 * 使用文件而不是管道：Windows 受限环境可能禁止匿名管道，同时天然规避 maxBuffer 截断。
 */
export async function runCapture(file, args = [], { timeout = 15000, cwd, env } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'poca-console-run-')).catch(() => null);
  const outFile = dir ? path.join(dir, 'stdout.txt') : null;
  const errFile = dir ? path.join(dir, 'stderr.txt') : null;
  let outFd = null;
  let errFd = null;
  let child = null;
  try {
    if (!outFile || !errFile) throw new Error('无法创建临时目录');
    outFd = fsSync.openSync(outFile, 'w');
    errFd = fsSync.openSync(errFile, 'w');
    child = spawn(file, args, {
      cwd,
      env: env ?? process.env,
      windowsHide: true,
      stdio: ['ignore', outFd, errFd],
    });
  } catch (error) {
    for (const fd of [outFd, errFd]) {
      if (fd !== null) {
        try {
          fsSync.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
    if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    return { code: -1, signal: null, stdout: '', stderr: '', timedOut: false, error };
  }
  // 父进程句柄在 spawn 后即可关闭，子进程已继承。
  for (const fd of [outFd, errFd]) {
    try {
      fsSync.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
  let timedOut = false;
  let settled = false;
  const done = new Promise((resolve) => {
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
    }, Math.max(100, timeout));
    child.once('error', (error) => finish({ code: -1, signal: null, error }));
    child.once('close', (code, signal) => finish({ code: code ?? -1, signal: signal ?? null, error: null }));
  });
  const result = await done;
  const [stdout, stderr] = await Promise.all([fs.readFile(outFile, 'utf8').catch(() => ''), fs.readFile(errFile, 'utf8').catch(() => '')]);
  if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  return { ...result, stdout, stderr, timedOut };
}

/** 解压 zip：优先系统 tar（bsdtar 支持 zip），失败回退 PowerShell Expand-Archive。 */
export async function extractZip(zipPath, destDir) {
  await fs.mkdir(destDir, { recursive: true });
  const tar = await runCapture('tar', ['-xf', zipPath, '-C', destDir], { timeout: 60000 });
  if (tar.code === 0) return { ok: true, tool: 'tar' };
  const tarError = errorText(tar.stderr) || `tar 退出码 ${tar.code}`;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  Expand-Archive -LiteralPath $env:POCA_ZIP -DestinationPath $env:POCA_DEST -Force',
    '  exit 0',
    '} catch {',
    "  [Console]::Error.Write($_.Exception.Message)",
    '  exit 1',
    '}',
  ].join('\n');
  const ps = await runCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    timeout: 90000,
    env: { ...process.env, POCA_ZIP: zipPath, POCA_DEST: destDir },
  });
  if (ps.code === 0) return { ok: true, tool: 'expand-archive' };
  return {
    ok: false,
    tool: null,
    error: `无法解压驱动包：${tarError}${ps.code === 0 ? '' : `；Expand-Archive：${errorText(ps.stderr) || `退出码 ${ps.code}`}`}`,
  };
}

/** 校验解压出来的驱动包文件哈希。 */
export async function verifyPackageFiles(manifest, arch, packageRoot) {
  const asset = manifest.assets?.[arch];
  if (!asset) return { ok: false, files: [], errors: [`清单缺少 ${arch} 驱动包`] };
  const files = [];
  const errors = [];
  for (const [name, expected] of Object.entries(asset.files.hashes)) {
    const file = path.join(packageRoot, name);
    const actual = await sha256File(file).catch(() => null);
    files.push({ name, expected, actual });
    if (!actual) errors.push(`缺少 ${name}`);
    else if (actual.toLowerCase() !== String(expected).toLowerCase()) errors.push(`${name} SHA-256 不符`);
  }
  return { ok: errors.length === 0, files, errors };
}

/** 产物路径是否位于某个根目录内（防目录穿越）。 */
export function isInside(root, target) {
  const rootResolved = path.resolve(root);
  const targetResolved = path.resolve(target);
  return targetResolved === rootResolved || targetResolved.startsWith(`${rootResolved}${path.sep}`);
}

/** 无操作占位快照。 */
export function idleOperation() {
  return {
    kind: null,
    phase: 'idle',
    progress: null,
    message: null,
    asset: null,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
}

export { IS_WINDOWS, sleep };
