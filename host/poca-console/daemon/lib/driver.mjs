// 虚拟屏驱动管理：MttVDD（复用 VirtualDrivers/Virtual-Display-Driver + nefcon）。
// 只做下载 / 安装 / 启用 / 禁用；不卸载驱动、不重启、不改显示拓扑。
// 安全模型见 docs/host-console-driver.md：固定版本与 SHA-256；提权只经 UAC 弹窗；
// 安装/启用/禁用要求被控端离线；一次只允许一个驱动操作。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  HttpError,
  ensureDir,
  errorText,
  existsFileSync,
  isoNow,
  readTextSafe,
  sleep,
  writeFileAtomic,
} from './util.mjs';
import {
  DAEMON_DIR,
  DEVICE_SCRIPT,
  DRIVER_SOURCE_MODES,
  INSTALL_SCRIPT,
  MANIFEST_FILE,
  buildAssetUrls,
  deriveDriverStatus,
  extractZip,
  fileMtimeIso,
  fileSize,
  findDriverPackage,
  formatBytes,
  idleOperation,
  loadManifest,
  normalizeDriverMirror,
  parseDriverStoreCsv,
  parsePnpDeviceCsv,
  platformInfo,
  runCapture,
  sha256File,
  verifyPackageFiles,
} from './driver-core.mjs';

const KIND_LABELS = { download: '下载', install: '安装', enable: '启用', disable: '禁用' };
const ELEVATION_CANCELLED = 1223;
const ELEVATION_UNAVAILABLE = 1224;

function codedError(code, message, detail = null) {
  const error = new Error(message);
  error.code = code;
  if (detail) error.detail = detail;
  return error;
}

function tailOf(text, max = 600) {
  const value = String(text ?? '').trim();
  if (!value) return '';
  return value.length > max ? `…${value.slice(-max)}` : value;
}

/** 下载错误可读化：Node fetch 的顶层 message 只有 "fetch failed"，补上 cause 的 code/message。 */
function fetchErrorText(error) {
  const base = errorText(error);
  const cause = error?.cause;
  const detail = cause?.code || cause?.message;
  if (!detail) return base;
  const text = String(detail);
  return base.includes(text) ? base : `${base}（${text}）`;
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function encodePowerShell(script) {
  return Buffer.from(String(script), 'utf16le').toString('base64');
}

function parseSourceSpec(value) {
  if (value === null || value === undefined || value === '') return { mode: null, mirrorId: null };
  const text = String(value).trim();
  if (DRIVER_SOURCE_MODES.includes(text)) return { mode: text, mirrorId: null };
  if (text.startsWith('mirror:')) {
    const id = text.slice('mirror:'.length).trim();
    if (id) return { mode: 'mirror', mirrorId: id };
  }
  throw new HttpError(400, 'invalid_source', 'source 必须是 auto/direct/mirror 或 mirror:<镜像 id>');
}

/** 从驱动包缓存目录推导当前包/工具快照；文件缺失或哈希不符时置 null。 */
async function inspectCache(manifest, arch, cacheRoot) {
  const result = { package: null, nefcon: null, nefconExePath: null };
  if (!arch) return result;
  const asset = manifest.assets[arch];
  const packageFile = path.join(cacheRoot, manifest.release, arch, asset.name);
  const meta = await readJsonQuiet(`${packageFile}.meta.json`);
  const size = await fileSize(packageFile);
  if (size === asset.sizeBytes) {
    const sha256 = await sha256File(packageFile).catch(() => null);
    result.package = {
      arch,
      version: manifest.release,
      path: packageFile,
      sizeBytes: size,
      sha256,
      verified: sha256 === String(asset.sha256).toLowerCase(),
      downloadedAt: meta?.downloadedAt ?? fileMtimeIso(packageFile),
      source: meta?.source ?? null,
    };
  }
  const toolZip = path.join(cacheRoot, 'tool', `nefcon_v${manifest.tool.version}.zip`);
  const toolMeta = await readJsonQuiet(`${toolZip}.meta.json`);
  const toolSize = await fileSize(toolZip);
  let toolSha = null;
  let toolZipOk = false;
  if (toolSize === manifest.tool.sizeBytes) {
    toolSha = await sha256File(toolZip).catch(() => null);
    toolZipOk = toolSha === String(manifest.tool.sha256).toLowerCase();
  }
  const exeRel = manifest.tool.exe[arch]?.path;
  const nefconExePath = path.join(cacheRoot, 'tool', `nefcon-${manifest.tool.version}`, ...String(exeRel ?? '').split('/'));
  let exeOk = false;
  if (toolZipOk && exeRel && existsFileSync(nefconExePath)) {
    const exeSha = await sha256File(nefconExePath).catch(() => null);
    exeOk = exeSha === String(manifest.tool.exe[arch].sha256).toLowerCase();
  }
  result.nefcon = {
    version: manifest.tool.version,
    project: manifest.tool.project,
    cached: Boolean(toolZipOk && exeOk),
    zipVerified: toolZipOk,
    sha256: toolSha,
    source: toolMeta?.source ?? null,
  };
  if (exeOk) result.nefconExePath = nefconExePath;
  return result;
}

async function readJsonQuiet(file) {
  const text = await readTextSafe(file);
  if (!text) return null;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** 解出 nefcon 并按清单校验可执行文件。 */
async function ensureNefcon(manifest, arch, cacheRoot, { force = false } = {}) {
  const toolZip = path.join(cacheRoot, 'tool', `nefcon_v${manifest.tool.version}.zip`);
  if (!existsFileSync(toolZip)) throw codedError('package_missing', '缺少 nefcon 安装工具，请先下载');
  const exeRel = manifest.tool.exe[arch]?.path;
  if (!exeRel) throw codedError('unsupported_platform', `未知架构：${arch}`);
  const toolDir = path.join(cacheRoot, 'tool', `nefcon-${manifest.tool.version}`);
  const exePath = path.join(toolDir, ...exeRel.split('/'));
  const verifyExe = async () => {
    if (!existsFileSync(exePath)) return false;
    const sha = await sha256File(exePath).catch(() => null);
    return sha === manifest.tool.exe[arch].sha256;
  };
  if (!force && (await verifyExe())) return exePath;
  await fs.rm(toolDir, { recursive: true, force: true }).catch(() => {});
  const extracted = await extractZip(toolZip, toolDir);
  if (!extracted.ok) throw codedError('download_failed', extracted.error || '无法解压 nefcon');
  if (!(await verifyExe())) {
    await fs.rm(toolDir, { recursive: true, force: true }).catch(() => {});
    throw codedError('package_invalid', 'nefcon 可执行文件 SHA-256 与清单不符，已删除');
  }
  return exePath;
}

/**
 * 把已缓存驱动包展开到临时安装目录，校验文件哈希，并写入 request.json。
 * 返回的目录会交给提权安装脚本；安装成功后可删除。
 */
export async function stageInstallPackage({ manifest, arch, cacheRoot, stageRoot = null }) {
  const asset = manifest.assets[arch];
  const packageFile = path.join(cacheRoot, manifest.release, arch, asset.name);
  if (!existsFileSync(packageFile)) throw codedError('package_missing', '驱动包未下载，请先下载');
  const sha = await sha256File(packageFile).catch(() => null);
  if (sha !== asset.sha256) throw codedError('package_invalid', '驱动包 SHA-256 与清单不符，请重新下载');
  const nefconExe = await ensureNefcon(manifest, arch, cacheRoot);
  const root = stageRoot ?? path.join(cacheRoot, 'stage');
  await ensureDir(root);
  const stageDir = path.join(root, `install-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`);
  await ensureDir(stageDir);
  try {
    const packageRoot = path.join(stageDir, 'package');
    const extracted = await extractZip(packageFile, packageRoot);
    if (!extracted.ok) throw codedError('install_failed', extracted.error || '无法解压驱动包');
    const assetRoot = path.join(packageRoot, asset.packageDir);
    const verified = await verifyPackageFiles(manifest, arch, assetRoot);
    if (!verified.ok) {
      throw codedError('package_invalid', `驱动包内容校验失败：${verified.errors.join('；')}`);
    }
    const stagedExe = path.join(stageDir, 'nefconc.exe');
    await fs.copyFile(nefconExe, stagedExe);
    const stagedExeSha = await sha256File(stagedExe);
    if (stagedExeSha !== manifest.tool.exe[arch].sha256) {
      throw codedError('package_invalid', 'nefcon 可执行文件复制后校验失败');
    }
    await fs.copyFile(INSTALL_SCRIPT, path.join(stageDir, 'driver-install.ps1'));
    const stagedManifestFile = path.join(stageDir, 'driver-manifest.json');
    await writeFileAtomic(stagedManifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const requestFile = path.join(stageDir, 'request.json');
    const resultFile = path.join(stageDir, 'result.json');
    const logFile = path.join(stageDir, 'install.log');
    const request = {
      action: 'install',
      arch,
      stageDir,
      packageRoot: assetRoot,
      infPath: path.join(assetRoot, asset.files.inf),
      hardwareId: manifest.device.hardwareId,
      classGuid: manifest.device.classGuid,
      nefconExe: stagedExe,
      manifestFile: stagedManifestFile,
      logFile,
    };
    await writeFileAtomic(requestFile, `${JSON.stringify(request, null, 2)}\n`);
    return { stageDir, requestFile, resultFile, logFile, assetRoot, nefconExe: stagedExe };
  } catch (error) {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export class DriverManager {
  constructor({ runtime, dryRun = false, manifest = null }) {
    this.runtime = runtime;
    this.dryRun = Boolean(dryRun);
    this.manifest = manifest ?? loadManifest();
    this.platform = platformInfo();
    this.arch = this.platform.packageArch;
    this.cacheRoot = path.join(runtime.paths.dataDir, 'driver');
    this.cache = { package: null, nefcon: null, nefconExePath: null };
    this.detected = { driverPackage: null, devices: [], error: null };
    this.operation = idleOperation();
    this.running = null;
    this.refreshAt = 0;
    this.inflight = null;
    this.dry = { state: 'installed-enabled', package: 'cached', nefcon: 'cached' };
    this.lastProbe = { ready: null, detail: null };
  }

  async init() {
    if (this.dryRun) {
      this.applyDryDetection();
      return;
    }
    if (!this.platform.supported) {
      this.detected.error = `当前平台不支持（${this.platform.os}/${this.platform.arch}），仅支持 Windows x64/ARM64`;
      return;
    }
    await this.loadCache().catch(() => {});
    await this.cleanupStaleStages().catch(() => {});
    await this.refresh(true).catch(() => {});
  }

  /** 清理超过 24 小时的暂存目录（安装/提权失败可能留下 stage）。 */
  async cleanupStaleStages() {
    const root = path.join(this.cacheRoot, 'stage');
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const target = path.join(root, entry.name);
      const stat = await fs.stat(target).catch(() => null);
      if (stat && stat.mtimeMs < cutoff) {
        await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async shutdown() {
    if (this.running) {
      try {
        await Promise.race([this.running, sleep(3000)]);
      } catch {
        /* ignore */
      }
    }
  }

  isBusy() {
    return Boolean(this.running);
  }

  assertNotBusy() {
    if (this.running) throw new HttpError(409, 'driver_busy', '虚拟屏驱动操作进行中，请等待当前操作结束');
  }

  assertSupported() {
    if (this.dryRun) return;
    if (!this.platform.supported) {
      throw new HttpError(
        400,
        'unsupported_platform',
        `当前平台不支持（${this.platform.os}/${this.platform.arch}），仅支持 Windows x64/ARM64`,
      );
    }
  }

  assertHostOffline() {
    const phase = this.runtime.controller?.phase;
    if (phase && phase !== 'idle' && phase !== 'error') {
      throw new HttpError(409, 'host_online', `被控端处于 ${phase}，请先下线再改动虚拟屏驱动`);
    }
  }

  /** 检测本身失败时不能凭未知状态安装/启用/禁用（避免重复安装或误改设备）。 */
  assertDetectionKnown() {
    if (this.dryRun) return;
    if (this.detected.error) {
      throw new HttpError(409, 'driver_state_unknown', `无法确认虚拟屏驱动状态：${this.detected.error}`);
    }
  }

  statusOf() {
    return deriveDriverStatus(this.manifest, this.detected.driverPackage, this.detected.devices);
  }

  /** 采集本机驱动包与显示器设备（10s 级缓存；操作后可 force）。 */
  async refresh(force = false) {
    if (this.dryRun) {
      this.applyDryDetection();
      return this.statusOf();
    }
    if (!this.platform.supported) return this.statusOf();
    const now = Date.now();
    const cacheMs = this.manifest.timeouts?.detectCacheMs ?? 5000;
    if (!force && now - this.refreshAt < cacheMs) return this.statusOf();
    if (this.inflight) return this.inflight;
    this.refreshAt = now;
    this.inflight = (async () => {
      const guid = this.manifest.device.classGuid;
      const [drivers, devices] = await Promise.all([
        runCapture('pnputil', ['/enum-drivers', '/format', 'csv'], { timeout: 20000 }),
        runCapture('pnputil', ['/enum-devices', '/class', guid, '/format', 'csv'], { timeout: 20000 }),
      ]);
      const errors = [];
      let driverPackage = null;
      let deviceRows = [];
      if (drivers.code !== 0) {
        errors.push(`枚举驱动库失败：${errorText(drivers.stderr) || `退出码 ${drivers.code}`}`);
      } else {
        driverPackage = findDriverPackage(parseDriverStoreCsv(drivers.stdout));
      }
      if (devices.code !== 0) {
        errors.push(`枚举显示器设备失败：${errorText(devices.stderr) || `退出码 ${devices.code}`}`);
      } else {
        deviceRows = parsePnpDeviceCsv(devices.stdout);
      }
      if (driverPackage) {
        // 已安装驱动包的签名校验开销大（DriverStore 递归），不在 10s 级探测里做；
        // 下载/安装前的包校验由 SHA-256 + Authenticode 在暂存阶段完成。
      }
      this.detected = { driverPackage, devices: deviceRows, error: errors.length ? errors.join('；') : null };
      return this.statusOf();
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  async loadCache() {
    this.cache = await inspectCache(this.manifest, this.arch, this.cacheRoot);
    return this.cache;
  }

  applyDryDetection() {
    const basePackage = {
      publishedName: 'oem269.inf',
      originalName: 'mttvdd.inf',
      providerName: this.manifest.device.provider,
      className: this.manifest.device.className,
      driverVersion: this.manifest.device.infDriverVer,
      signerName: 'SignPath Foundation',
      signature: { ok: true, status: 'Valid', subject: this.manifest.assets[this.arch ?? 'x64'].signer.subject, thumbprint: this.manifest.assets[this.arch ?? 'x64'].signer.thumbprint },
    };
    const device = {
      instanceId: 'ROOT\\DISPLAY\\0001',
      description: this.manifest.device.description,
      className: this.manifest.device.className,
      classGuid: this.manifest.device.classGuid,
      manufacturer: this.manifest.device.provider,
      status: 'Started',
      problemCode: null,
      driverName: 'oem269.inf',
    };
    const other = {
      instanceId: 'ROOT\\DISPLAY\\0000',
      description: 'GameViewer Virtual Display Adapter',
      className: this.manifest.device.className,
      classGuid: this.manifest.device.classGuid,
      manufacturer: 'GameViewer',
      status: 'Started',
      problemCode: null,
      driverName: 'oem248.inf',
    };
    let driverPackage = null;
    let devices = [];
    const packageCached = this.dry.package === 'cached';
    switch (this.dry.state) {
      case 'not-installed':
        driverPackage = null;
        devices = [other];
        break;
      case 'staged':
        driverPackage = basePackage;
        devices = [other];
        break;
      case 'installed-disabled':
        driverPackage = { ...basePackage };
        devices = [{ ...device, status: 'Disabled', problemCode: '22' }, other];
        break;
      case 'installed-enabled':
        driverPackage = { ...basePackage };
        devices = [device, other];
        break;
      case 'update-available':
        driverPackage = { ...basePackage, driverVersion: '12/24/2023 10.20.3.1' };
        devices = [device, other];
        break;
      default:
        driverPackage = null;
        devices = [];
    }
    this.detected = { driverPackage, devices, error: null };
    this.cache = {
      package: packageCached
        ? {
            arch: this.arch ?? 'x64',
            version: this.manifest.release,
            path: path.join(this.cacheRoot, this.manifest.release, this.arch ?? 'x64', this.manifest.assets[this.arch ?? 'x64'].name),
            sizeBytes: this.manifest.assets[this.arch ?? 'x64'].sizeBytes,
            sha256: this.manifest.assets[this.arch ?? 'x64'].sha256,
            verified: true,
            downloadedAt: isoNow(),
            source: 'dry-run',
          }
        : null,
      nefcon: {
        version: this.manifest.tool.version,
        project: this.manifest.tool.project,
        cached: this.dry.nefcon === 'cached',
        zipVerified: this.dry.nefcon === 'cached',
        sha256: this.manifest.tool.sha256,
        source: 'dry-run',
      },
      nefconExePath: null,
    };
  }

  /** 组装 state.driver（probe 参数用于合并 guard 探测结果；dry-run 自带模拟 ready）。 */
  snapshot(probe = null) {
    const status = this.statusOf();
    let ready;
    let readyDetail;
    if (this.dryRun) {
      ready = status.state === 'installed-enabled';
      readyDetail = ready
        ? 'READY: 虚拟屏驱动已启用（dry-run 模拟）'
        : 'UNAVAILABLE: 虚拟屏驱动未启用（dry-run 模拟）';
    } else if (probe && probe.ready !== undefined && probe.ready !== null) {
      ready = Boolean(probe.ready);
      readyDetail = probe.detail ?? null;
      this.lastProbe = { ready, detail: readyDetail };
    } else {
      ready = this.lastProbe.ready;
      readyDetail = this.lastProbe.detail;
    }
    const customMirror = this.runtime.settings?.driverMirror ?? null;
    let effectiveMirror = null;
    if (customMirror) {
      try {
        effectiveMirror = new URL(customMirror).host || customMirror;
      } catch {
        effectiveMirror = customMirror;
      }
    } else if (this.manifest.mirrors?.length) {
      effectiveMirror = this.manifest.mirrors[0].name ?? this.manifest.mirrors[0].id ?? null;
    }
    const source = {
      mode: DRIVER_SOURCE_MODES.includes(this.runtime.settings?.driverSource)
        ? this.runtime.settings.driverSource
        : 'auto',
      customMirror,
      effectiveMirror,
    };
    return {
      id: this.manifest.id,
      name: this.manifest.name,
      project: this.manifest.project,
      projectUrl: this.manifest.projectUrl,
      license: this.manifest.license,
      version: this.manifest.release,
      publishedAt: this.manifest.publishedAt ?? null,
      platform: this.dryRun ? { ...this.platform, supported: true, packageArch: this.arch ?? 'x64' } : this.platform,
      installed: status.installed,
      installedVersion: status.installedVersion,
      updateAvailable: status.updateAvailable,
      state: status.state,
      device: status.device,
      ready,
      readyDetail,
      package: this.cache.package ? { ...this.cache.package } : null,
      nefcon: this.cache.nefcon ? { ...this.cache.nefcon } : null,
      source,
      mirrors: (this.manifest.mirrors ?? []).map((mirror) => ({ id: mirror.id, name: mirror.name, url: mirror.template })),
      otherVirtualAdapters: status.otherVirtualAdapters,
      detail: this.detected.error ?? null,
      operation: { ...this.operation, error: this.operation.error ? { ...this.operation.error } : null },
    };
  }

  /** 供 /api/driver 直接读取（采集一次探针缓存后组装）。 */
  snapshotWithProbe() {
    return this.snapshot();
  }

  beginOperation(kind, runner) {
    this.assertNotBusy();
    const label = KIND_LABELS[kind] ?? kind;
    this.operation = {
      kind,
      phase: 'running',
      progress: 0,
      message: `开始${label}`,
      asset: null,
      startedAt: isoNow(),
      finishedAt: null,
      error: null,
    };
    this.runtime.events?.add({ source: 'console', level: 'info', message: `虚拟屏驱动：开始${label}` });
    const promise = (async () => {
      try {
        await runner(this.operation);
        if (this.operation.phase === 'running' || this.operation.phase === 'waiting-elevation') {
          this.operation.phase = 'succeeded';
          this.operation.progress = 100;
          this.operation.message = this.operation.message || `${label}完成`;
        }
        this.runtime.events?.add({
          source: 'console',
          level: 'info',
          message: `虚拟屏驱动：${label}完成${this.operation.message ? `（${this.operation.message}）` : ''}`,
        });
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'operation_failed';
        const phase = code === 'elevation_cancelled' ? 'cancelled' : 'failed';
        this.operation.phase = phase;
        this.operation.error = {
          code,
          message: errorText(error) || `${label}失败`,
          ...(error?.detail ? { detail: String(error.detail).slice(0, 4000) } : {}),
        };
        this.operation.message = this.operation.error.message;
        this.runtime.events?.add({
          source: 'console',
          level: 'error',
          message: `虚拟屏驱动：${label}${phase === 'cancelled' ? '已取消' : '失败'}：${this.operation.error.message}`,
        });
      } finally {
        this.operation.finishedAt = isoNow();
        if (this.operation.phase === 'failed' || this.operation.phase === 'cancelled') {
          this.operation.progress = null;
        }
        // 先释放 busy 标记：operation 已进入终态，下一次动作用户/前端可立即发起；
        // 状态刷新与探针通知放到后面异步完成，避免「刚成功立刻点下一个按钮」被误判 driver_busy。
        this.running = null;
        await this.refresh(true).catch(() => {});
        this.runtime.collector?.notifyDriverChanged?.();
      }
    })();
    this.running = promise;
    return promise;
  }

  /** POST /api/driver/download */
  async download({ force = false, source = null } = {}) {
    this.assertNotBusy();
    this.assertSupported();
    const spec = parseSourceSpec(source);
    if (spec.mirrorId && !(this.manifest.mirrors ?? []).some((mirror) => mirror.id === spec.mirrorId)) {
      throw new HttpError(400, 'invalid_source', `未知镜像：${spec.mirrorId}`);
    }
    if (!force && this.cache.package?.verified && this.cache.nefcon?.cached) {
      await this.refresh(true).catch(() => {});
      return { ok: true, cached: true, driver: this.snapshot() };
    }
    this.beginOperation('download', async (op) => {
      if (this.dryRun) {
        await this.simulateDownloadProgress(op, Boolean(force));
        this.dry.package = 'cached';
        this.dry.nefcon = 'cached';
        this.applyDryDetection();
        op.asset = null;
        op.message = '下载完成，已校验 SHA-256（dry-run 模拟）';
        return;
      }
      await this.runDownload(op, { force: Boolean(force), spec });
    });
    return { ok: true, cached: false, operation: { ...this.operation } };
  }

  /** POST /api/driver/install */
  async install({ download = true } = {}) {
    this.assertNotBusy();
    this.assertSupported();
    this.assertHostOffline();
    this.assertDetectionKnown();
    const status = this.statusOf();
    if (status.device) {
      throw new HttpError(
        409,
        'already_installed',
        `虚拟显示器已存在（${status.device.instanceId ?? '未知实例'}）；控制台不提供重复安装或卸载`,
      );
    }
    const packageReady = Boolean(this.cache.package?.verified);
    const toolReady = Boolean(this.cache.nefcon?.cached);
    if (!download && !(packageReady && toolReady)) {
      throw new HttpError(409, 'package_missing', '驱动包或安装工具未下载，请先下载');
    }
    this.beginOperation('install', async (op) => {
      if (this.dryRun) {
        if (download && !(this.dry.package === 'cached' && this.dry.nefcon === 'cached')) {
          op.message = '准备下载驱动包（dry-run 模拟）';
          await this.simulateDownloadProgress(op, false);
          this.dry.package = 'cached';
          this.dry.nefcon = 'cached';
          this.applyDryDetection();
        }
        op.asset = null;
        op.phase = 'waiting-elevation';
        op.progress = null;
        op.message = '等待管理员授权（dry-run 模拟）';
        await sleep(900);
        op.phase = 'running';
        op.message = '正在安装驱动（dry-run 模拟）';
        await sleep(550);
        this.dry.state = 'installed-enabled';
        this.dry.package = 'cached';
        this.applyDryDetection();
        op.message = '安装完成（dry-run 模拟）';
        return;
      }
      if (download && !(packageReady && toolReady)) {
        await this.runDownload(op, { force: false, spec: { mode: null, mirrorId: null } });
      }
      if (!this.cache.package?.verified || !this.cache.nefcon?.cached) {
        throw codedError('package_missing', '驱动包或安装工具未就绪，请先下载');
      }
      await this.runInstall(op);
    });
    return { ok: true, operation: { ...this.operation } };
  }

  /** POST /api/driver/enable */
  async enable() {
    return this.changeDeviceState('enable');
  }

  /** POST /api/driver/disable */
  async disable() {
    return this.changeDeviceState('disable');
  }

  async changeDeviceState(action) {
    this.assertNotBusy();
    this.assertSupported();
    this.assertHostOffline();
    this.assertDetectionKnown();
    const status = this.statusOf();
    if (!status.device) {
      throw new HttpError(409, 'not_installed', '未安装虚拟屏驱动，无法启用/禁用');
    }
    const wantEnabled = action === 'enable';
    if (status.device.enabled === wantEnabled) {
      const code = wantEnabled ? 'already_enabled' : 'already_disabled';
      throw new HttpError(409, code, wantEnabled ? '虚拟屏驱动已是启用状态' : '虚拟屏驱动已是禁用状态');
    }
    this.beginOperation(action, async (op) => {
      if (this.dryRun) {
        op.phase = 'waiting-elevation';
        op.progress = null;
        op.message = `等待管理员授权（${wantEnabled ? '启用' : '禁用'}，dry-run 模拟）`;
        await sleep(900);
        op.phase = 'running';
        op.message = `正在${wantEnabled ? '启用' : '禁用'}（dry-run 模拟）`;
        await sleep(500);
        this.dry.state = wantEnabled ? 'installed-enabled' : 'installed-disabled';
        this.applyDryDetection();
        op.message = wantEnabled ? '虚拟屏驱动已启用（dry-run 模拟）' : '虚拟屏驱动已禁用（dry-run 模拟）';
        await sleep(300);
        return;
      }
      await this.runDeviceChange(op, action, status.device.instanceId);
    });
    return { ok: true, operation: { ...this.operation } };
  }

  /** POST /api/driver/refresh */
  async refreshNow() {
    this.assertNotBusy();
    this.assertSupported();
    if (this.dryRun) {
      this.applyDryDetection();
      return { ok: true, driver: this.snapshot() };
    }
    await this.refresh(true);
    await this.loadCache().catch(() => {});
    return { ok: true, driver: this.snapshot() };
  }

  /** POST /api/driver/simulate（仅 dry-run，供 UI 验收遍历状态） */
  async simulate(body = {}) {
    if (!this.dryRun) throw new HttpError(404, 'not_available', '仅 dry-run 模式支持状态模拟');
    this.assertNotBusy();
    const state = String(body.state ?? '');
    const allowed = ['not-installed', 'staged', 'installed-disabled', 'installed-enabled', 'update-available'];
    if (!allowed.includes(state)) {
      throw new HttpError(400, 'invalid_state', `state 必须是 ${allowed.join(' / ')}`);
    }
    const packageMode = body.package === undefined ? (state === 'not-installed' ? 'absent' : 'cached') : String(body.package);
    if (!['cached', 'absent'].includes(packageMode)) {
      throw new HttpError(400, 'invalid_package', 'package 必须是 cached / absent');
    }
    this.dry.state = state;
    this.dry.package = packageMode;
    this.dry.nefcon = packageMode;
    this.operation = idleOperation();
    this.applyDryDetection();
    this.runtime.collector?.notifyDriverChanged?.();
    return { ok: true, driver: this.snapshot() };
  }

  // ---------- 下载 ----------

  sourcePolicy(spec) {
    const settings = this.runtime.settings ?? {};
    const mode = spec?.mode ?? (DRIVER_SOURCE_MODES.includes(settings.driverSource) ? settings.driverSource : 'auto');
    let mirrorId = spec?.mirrorId ?? null;
    let customMirror = settings.driverMirror ?? null;
    if (mirrorId) customMirror = null;
    return { mode, mirrorId, customMirror };
  }

  assetUrls(url, spec) {
    const policy = this.sourcePolicy(spec);
    if (policy.mirrorId) {
      const mirror = (this.manifest.mirrors ?? []).find((item) => item.id === policy.mirrorId);
      if (!mirror) throw new HttpError(400, 'invalid_source', `未知镜像：${policy.mirrorId}`);
      return [{ url: String(mirror.template).replace('{url}', String(url)), source: `mirror:${mirror.id}` }];
    }
    return buildAssetUrls(this.manifest, url, {
      mode: policy.mode,
      customMirror: policy.customMirror,
    });
  }

  async runDownload(op, { force = false, spec = null } = {}) {
    if (this.dryRun) {
      await this.simulateDownloadProgress(op, force);
      this.dry.package = 'cached';
      this.dry.nefcon = 'cached';
      this.applyDryDetection();
      return;
    }
    const arch = this.arch;
    const asset = this.manifest.assets[arch];
    const tool = this.manifest.tool;
    const packageDir = path.join(this.cacheRoot, this.manifest.release, arch);
    const toolDir = path.join(this.cacheRoot, 'tool');
    await ensureDir(packageDir);
    await ensureDir(toolDir);
    const packageFile = path.join(packageDir, asset.name);
    const toolFile = path.join(toolDir, `nefcon_v${tool.version}.zip`);
    const plan = [];
    if (force || (await this.currentFileSha(packageFile)) !== asset.sha256) {
      plan.push({
        key: 'driver',
        label: '驱动包',
        url: asset.url,
        dest: packageFile,
        sizeBytes: asset.sizeBytes,
        sha256: asset.sha256,
        version: this.manifest.release,
      });
    }
    if (force || (await this.currentFileSha(toolFile)) !== tool.sha256) {
      plan.push({
        key: 'nefcon',
        label: '安装工具',
        url: tool.url,
        dest: toolFile,
        sizeBytes: tool.sizeBytes,
        sha256: tool.sha256,
        version: tool.version,
      });
    }
    const totalBytes = plan.reduce((sum, item) => sum + item.sizeBytes, 0);
    let completedBytes = 0;
    if (plan.length === 0) {
      op.message = '驱动包已缓存';
      op.progress = 100;
    }
    for (const item of plan) {
      op.asset = item.key;
      const fetched = await this.fetchAsset(item, spec, (bytes) => {
        const done = completedBytes + bytes;
        const percent = totalBytes > 0 ? Math.floor((done / totalBytes) * 100) : 0;
        op.progress = Math.max(0, Math.min(99, percent));
        op.message = `下载${item.label} ${formatBytes(bytes)} / ${formatBytes(item.sizeBytes)}`;
      });
      completedBytes += item.sizeBytes;
      op.progress = totalBytes > 0 ? Math.min(99, Math.floor((completedBytes / totalBytes) * 100)) : 99;
      op.message = `${item.label}已下载（${fetched.source === 'direct' ? '直连' : fetched.source.replace('mirror:', '镜像 ')}）`;
      await writeFileAtomic(
        `${item.dest}.meta.json`,
        `${JSON.stringify(
          {
            source: fetched.source,
            url: fetched.url,
            sha256: item.sha256,
            sizeBytes: item.sizeBytes,
            version: item.version,
            downloadedAt: isoNow(),
          },
          null,
          2,
        )}\n`,
      );
    }
    op.asset = 'nefcon';
    op.message = '校验安装工具';
    await ensureNefcon(this.manifest, arch, this.cacheRoot, { force: plan.some((item) => item.key === 'nefcon') });
    await this.loadCache();
    op.progress = 100;
    op.message = plan.length ? '下载完成，已校验 SHA-256' : '驱动包已缓存，跳过下载';
  }

  async currentFileSha(file) {
    const size = await fileSize(file);
    if (!size) return null;
    return sha256File(file).catch(() => null);
  }

  /** dry-run：模拟一次带中间进度的下载（约 1.6s），供 UI 验收进度条。 */
  async simulateDownloadProgress(op, force) {
    if (!force && this.dry.package === 'cached' && this.dry.nefcon === 'cached') {
      op.progress = 100;
      op.message = '驱动包已缓存（dry-run 模拟）';
      return;
    }
    op.asset = 'driver';
    const steps = 16;
    for (let i = 1; i <= steps; i += 1) {
      await sleep(90);
      op.progress = Math.min(92, Math.round((i / steps) * 92));
      op.message = `下载驱动包 ${Math.min(100, Math.round((i / steps) * 100))}%（dry-run 模拟）`;
    }
    op.asset = 'nefcon';
    op.message = '下载安装工具（dry-run 模拟）';
    await sleep(140);
    op.progress = 100;
    op.message = '下载完成，已校验 SHA-256（dry-run 模拟）';
  }

  async fetchAsset(item, spec, onProgress) {
    const urls = this.assetUrls(item.url, spec);
    if (urls.length === 0) throw codedError('download_failed', '没有可用下载地址');
    const errors = [];
    for (const candidate of urls) {
      const sourceLabel = candidate.source === 'direct' ? '直连' : candidate.source.replace('mirror:', '镜像 ');
      const fetched = await this.downloadToFile(candidate, item, onProgress).catch((error) => {
        errors.push(`${sourceLabel}：${fetchErrorText(error)}`);
        return null;
      });
      if (fetched) return fetched;
    }
    throw codedError(
      'download_failed',
      `下载失败（已尝试 ${urls.length} 个源）：${errors.slice(-3).join('；')}`,
      errors.join('\n').slice(0, 4000),
    );
  }

  async downloadToFile(candidate, item, onProgress) {
    const temp = `${item.dest}.part-${crypto.randomBytes(4).toString('hex')}`;
    const timeoutMs = this.manifest.timeouts?.downloadMs ?? 120000;
    let handle = null;
    try {
      const response = await fetch(candidate.url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'user-agent': `poca-console/${this.runtime.version ?? '0.1.0'}`,
          accept: 'application/octet-stream',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (!response.body) throw new Error('响应没有内容');
      // 镜像可能返回超大文件：到盘前按清单大小设硬上限，避免写满磁盘。
      const hardLimit = Math.max(item.sizeBytes + 1024 * 1024, item.sizeBytes * 2);
      handle = await fs.open(temp, 'w');
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      for await (const chunk of response.body) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > hardLimit) throw new Error(`响应超出预期大小（>${hardLimit} B）`);
        hash.update(buffer);
        await handle.write(buffer);
        onProgress?.(bytes);
      }
      await handle.close();
      handle = null;
      const sha256 = hash.digest('hex');
      if (bytes !== item.sizeBytes) throw new Error(`大小不符（${bytes} / ${item.sizeBytes}）`);
      if (sha256 !== item.sha256) throw new Error('SHA-256 不符');
      await fs.rename(temp, item.dest);
      return { source: candidate.source, url: candidate.url, sizeBytes: bytes, sha256 };
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  // ---------- 安装 / 启用 / 禁用 ----------

  async runInstall(op) {
    op.progress = null;
    op.message = '准备安装包';
    const stage = await stageInstallPackage({
      manifest: this.manifest,
      arch: this.arch,
      cacheRoot: this.cacheRoot,
    });
    try {
      op.message = '等待管理员授权';
      op.phase = 'waiting-elevation';
      const elevation = await this.runElevated(
        path.join(stage.stageDir, 'driver-install.ps1'),
        ['-StageDir', stage.stageDir, '-ResultFile', stage.resultFile],
        this.manifest.timeouts?.installMs ?? 240000,
      );
      const result = await this.readResult(stage.resultFile);
      const logTail = tailOf(result?.logTail ?? '', 1200);
      if (!result) {
        throw codedError(
          this.mapElevationError(elevation),
          `安装程序未返回结果（退出码 ${elevation.code}）${elevation.timedOut ? '：等待超时（提权进程可能仍在后台完成，请稍后刷新确认）' : ''}${
            elevation.logText ? `：${elevation.logText}` : logTail ? `：${logTail}` : ''
          }`,
          elevation.logText ?? logTail ?? null,
        );
      }
      if (result.status !== 'ok') {
        throw codedError(
          result.error?.code ?? 'install_failed',
          `安装失败：${result.error?.message ?? result.message ?? '未知错误'}${logTail ? `（${logTail}）` : ''}`,
          result.error?.detail ?? logTail,
        );
      }
      op.phase = 'running';
      op.message = '等待 Windows 枚举虚拟显示器';
      const installed = await this.waitForDetection(
        (status) => Boolean(status.device),
        this.manifest.timeouts?.deviceMs ?? 60000,
      );
      if (!installed.device) {
        throw codedError(
          'install_failed',
          `驱动安装完成但未检测到虚拟显示器${logTail ? `：${logTail}` : ''}`,
          result.logTail ?? null,
        );
      }
      op.message = installed.device.enabled
        ? `安装完成（${result.certImported ? '已导入驱动签名证书 · ' : ''}${installed.device.instanceId ?? '已启用'}）`
        : '安装完成，虚拟显示器当前为禁用状态';
    } catch (error) {
      // 失败时把安装日志并入错误详情，日志会另行归档，暂存目录不长期保留。
      if (error && typeof error === 'object' && !error.detail) {
        const logText = tailOf((await readTextSafe(stage.logFile)) ?? '', 3000);
        if (logText) error.detail = logText;
      }
      throw error;
    } finally {
      await this.archiveStageLog(stage.stageDir, 'install');
      await fs.rm(stage.stageDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async runDeviceChange(op, action, instanceId) {
    if (!instanceId) throw codedError('device_change_failed', '未找到虚拟显示器实例 ID');
    const root = path.join(this.cacheRoot, 'stage');
    await ensureDir(root);
    const stageDir = path.join(root, `device-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`);
    await ensureDir(stageDir);
    try {
      await fs.copyFile(DEVICE_SCRIPT, path.join(stageDir, 'driver-device.ps1'));
      const resultFile = path.join(stageDir, 'result.json');
      const logFile = path.join(stageDir, 'device.log');
      await writeFileAtomic(
        path.join(stageDir, 'request.json'),
        `${JSON.stringify(
          {
            action,
            instanceId,
            classGuid: this.manifest.device.classGuid,
            logFile,
          },
          null,
          2,
        )}\n`,
      );
      op.message = action === 'enable' ? '等待管理员授权（启用）' : '等待管理员授权（禁用）';
      op.phase = 'waiting-elevation';
      const elevation = await this.runElevated(
        path.join(stageDir, 'driver-device.ps1'),
        ['-StageDir', stageDir, '-ResultFile', resultFile],
        this.manifest.timeouts?.deviceMs ?? 60000,
      );
      const result = await this.readResult(resultFile);
      const logTail = tailOf(result?.logTail ?? '', 1000);
      if (!result) {
        throw codedError(
          this.mapElevationError(elevation),
          `${action === 'enable' ? '启用' : '禁用'}程序未返回结果（退出码 ${elevation.code}）${elevation.timedOut ? '：等待超时（提权进程可能仍在后台完成，请稍后刷新确认）' : ''}${
            elevation.logText ? `：${elevation.logText}` : logTail ? `：${logTail}` : ''
          }`,
          elevation.logText ?? logTail ?? null,
        );
      }
      if (result.status !== 'ok') {
        throw codedError(
          result.error?.code ?? 'device_change_failed',
          `${action === 'enable' ? '启用' : '禁用'}失败：${result.error?.message ?? result.message ?? '未知错误'}${logTail ? `（${logTail}）` : ''}`,
          result.error?.detail ?? logTail,
        );
      }
      op.phase = 'running';
      op.message = '等待设备状态回读';
      const expectedEnabled = action === 'enable';
      const changed = await this.waitForDetection(
        (status) => Boolean(status.device) && status.device.enabled === expectedEnabled,
        this.manifest.timeouts?.deviceMs ?? 60000,
      );
      if (!changed.device || changed.device.enabled !== expectedEnabled) {
        throw codedError(
          'device_change_failed',
          `${action === 'enable' ? '启用' : '禁用'}命令已执行，但设备状态未变为预期${logTail ? `：${logTail}` : ''}`,
          result.logTail ?? null,
        );
      }
      op.message = action === 'enable' ? '虚拟屏驱动已启用' : '虚拟屏驱动已禁用';
    } finally {
      await this.archiveStageLog(stageDir, action);
      await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async waitForDetection(predicate, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await this.refresh(true).catch(() => {});
      const status = this.statusOf();
      if (predicate(status)) return status;
      await sleep(700);
    }
    return this.statusOf();
  }

  async readResult(file) {
    const text = await readTextSafe(file);
    if (!text) return null;
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      return null;
    }
  }

  async archiveStageLog(stageDir, kind) {
    const logFile = path.join(stageDir, `${kind === 'install' ? 'install' : 'device'}.log`);
    const text = await readTextSafe(logFile);
    if (!text) return;
    const dir = path.join(this.cacheRoot, 'logs');
    await ensureDir(dir);
    const stamp = isoNow()?.replace(/[:+]/g, '').replace(/\s/g, '') ?? String(Date.now());
    await fs.writeFile(path.join(dir, `${kind}-${stamp}.log`), text, 'utf8').catch(() => {});
  }

  mapElevationError(elevation) {
    if (elevation?.timedOut) return 'elevation_timeout';
    const code = elevation?.code;
    const stderr = String(elevation?.stderr ?? '');
    if (code === ELEVATION_CANCELLED || /取消|cancel/i.test(stderr)) return 'elevation_cancelled';
    if (code === ELEVATION_UNAVAILABLE || /拒绝访问|access is denied|requires elevation|管理员/i.test(stderr)) {
      return 'elevation_unavailable';
    }
    return 'install_failed';
  }

  /**
   * 通过 UAC 启动一次提权 PowerShell。返回 {code, timedOut, stderr}。
   * 启动器在主进程（非提权）里运行，只负责 Start-Process -Verb RunAs -Wait 并回传退出码。
   */
  async runElevated(scriptPath, args, timeoutMs) {
    const psExe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // 参数名必须保持不加引号（PowerShell 只有未加引号的 -Name 才是参数令牌），只给值加引号。
    const argLine = (args ?? [])
      .map((arg) => (/^-[A-Za-z][A-Za-z0-9]*$/.test(String(arg)) ? String(arg) : psQuote(arg)))
      .join(' ');
    const elevLog = path.join(this.cacheRoot, 'logs', `elevation-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.log`);
    await ensureDir(path.dirname(elevLog)).catch(() => {});
    const childScript = [
      "$ErrorActionPreference = 'Stop'",
      `function LogC([string]$m) { try { Add-Content -LiteralPath ${psQuote(elevLog)} -Value ((Get-Date -Format o) + ' child ' + $m) -Encoding UTF8 } catch { } }`,
      `LogC ${psQuote(`start; script=${scriptPath}`)}`,
      'try {',
      `  & ${psQuote(scriptPath)} ${argLine}`,
      "  LogC ('script returned ' + $LASTEXITCODE)",
      '  exit $LASTEXITCODE',
      '} catch {',
      "  LogC ('child failed: ' + $_.Exception.Message + ' hr=' + $_.Exception.HResult)",
      '  exit 31',
      '}',
    ].join('\n');
    const encodedChild = encodePowerShell(childScript);
    const launcher = [
      "$ErrorActionPreference = 'Stop'",
      "function LogE([string]$m) { try { Add-Content -LiteralPath $env:POCA_ELEV_LOG -Value ((Get-Date -Format o) + ' ' + $m) -Encoding UTF8 } catch { } }",
      `LogE ${psQuote(`launcher start; script=${scriptPath}; encodedLength=${encodedChild.length}`)}`,
      'try {',
      `  $p = Start-Process -FilePath ${psQuote(psExe)} -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',${psQuote(encodedChild)}) -Verb RunAs -WindowStyle Hidden -Wait -PassThru`,
      "  LogE ('elevated process returned exit=' + $p.ExitCode + ' pid=' + $p.Id)",
      '  exit $p.ExitCode',
      '} catch {',
      '  $message = [string]$_.Exception.Message',
      "  LogE ('elevation start failed: ' + $message + ' hr=' + $_.Exception.HResult)",
      '  [Console]::Error.Write($message)',
      "  if ($message -match '取消|cancel') { exit 1223 }",
      '  exit 1224',
      '}',
    ].join('\n');
    const encodedLauncher = encodePowerShell(launcher);
    const result = await runCapture(
      psExe,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedLauncher],
      { timeout: timeoutMs, cwd: DAEMON_DIR, env: { ...process.env, POCA_ELEV_LOG: elevLog } },
    );
    const elevLogText = (await readTextSafe(elevLog)) ?? '';
    return {
      code: result.code,
      timedOut: Boolean(result.timedOut),
      stderr: result.stderr,
      stdout: result.stdout,
      logFile: existsFileSync(elevLog) ? elevLog : null,
      logText: tailOf(elevLogText, 1500),
    };
  }
}

export const _internal = {
  ELEVATION_CANCELLED,
  ELEVATION_UNAVAILABLE,
  parseSourceSpec,
  inspectCache,
  ensureNefcon,
  KIND_LABELS,
};
