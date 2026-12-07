#!/usr/bin/env node
// 虚拟屏驱动管理纯逻辑自测：清单/镜像/解析/状态推导/设置校验/解压与暂存。
// 不联网、不请求管理员、不改系统；使用临时目录与合成的驱动包夹具。
// 用法：node scripts/check-driver.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAEMON_DIR,
  MANIFEST_FILE,
  buildAssetUrls,
  deriveDriverStatus,
  deviceStatusOf,
  extractZip,
  findDriverPackage,
  formatBytes,
  idleOperation,
  loadManifest,
  normalizeDriverMirror,
  normalizeDriverVersion,
  parseCsvLine,
  parseCsvText,
  parseDriverStoreCsv,
  parsePnpDeviceCsv,
  runCapture,
  sha256File,
  validateManifest,
  verifyPackageFiles,
} from '../lib/driver-core.mjs';
import { stageInstallPackage } from '../lib/driver.mjs';
import { applySettingsPatch } from '../lib/settings.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const results = [];
let tempRoot = null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function check(name, fn) {
  try {
    await fn();
    results.push({ ok: true, name });
    process.stdout.write(`PASS  ${name}\n`);
  } catch (error) {
    results.push({ ok: false, name, error });
    process.stdout.write(`FAIL  ${name}\n      ${error?.message ?? error}\n`);
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function fixtureManifest(overrides = {}) {
  return {
    id: 'fixture',
    name: 'Fixture Driver',
    release: '1.2.3',
    device: {
      hardwareId: 'Root\\FixtureVdd',
      classGuid: '{4d36e968-e325-11ce-bfc1-08002be10318}',
      infDriverVer: '12/24/2024,11.30.4.434',
    },
    assets: {
      x64: {
        name: 'fixture.zip',
        sizeBytes: 0,
        sha256: '0'.repeat(64),
        url: 'https://example.invalid/fixture.zip',
        packageDir: 'Fixture',
        files: { inf: 'fixture.inf', dll: 'fixture.dll', cat: 'fixture.cat', hashes: {} },
        signer: { subject: 'CN=Fixture', thumbprint: 'A'.repeat(40) },
      },
      arm64: {
        name: 'fixture-arm64.zip',
        sizeBytes: 0,
        sha256: '1'.repeat(64),
        url: 'https://example.invalid/fixture-arm64.zip',
        packageDir: 'Fixture',
        files: { inf: 'fixture.inf', dll: 'fixture.dll', cat: 'fixture.cat', hashes: {} },
        signer: { subject: 'CN=Fixture', thumbprint: 'A'.repeat(40) },
      },
    },
    tool: {
      name: 'nefcon',
      version: '1.14.0',
      url: 'https://example.invalid/nefcon.zip',
      sizeBytes: 0,
      sha256: '2'.repeat(64),
      exe: {
        x64: { path: 'x64/nefconc.exe', sha256: '3'.repeat(64) },
        arm64: { path: 'ARM64/nefconc.exe', sha256: '4'.repeat(64) },
      },
      signer: { subject: 'CN=Fixture Tool', thumbprint: 'B'.repeat(40) },
    },
    mirrors: [
      { id: 'mirror-a', name: 'mirror-a', template: 'https://mirror-a.invalid/{url}' },
      { id: 'mirror-b', name: 'mirror-b', template: 'https://mirror-b.invalid/{url}' },
    ],
    ...overrides,
  };
}

const STORE_CSV = [
  'DriverName,OriginalName,ProviderName,ClassName,ClassGuid,ClassVersion,ExtensionId,DriverVersion,SignerName,CatalogAttributes,WhcpVersion',
  '"oem248.inf","gamevieweridddriver.inf","GameViewer","Display","{4d36e968-e325-11ce-bfc1-08002be10318}","2.0","","09/21/2024 1.0.0.1","Microsoft Windows Hardware Compatibility Publisher","Legacy","Unknown"',
  '"oem269.inf","mttvdd.inf","MikeTheTech","Display","{4d36e968-e325-11ce-bfc1-08002be10318}","2.0","","12/24/2024 11.30.4.434","SignPath Foundation","Legacy","Unknown"',
].join('\r\n');

const DEVICE_CSV = [
  'InstanceId,DeviceDescription,ClassName,ClassGuid,ManufacturerName,Status,ProblemCode,ProblemStatus,DriverName,ExtensionDriverNames',
  '"ROOT\\DISPLAY\\0000","GameViewer Virtual Display Adapter","Display","{4d36e968-e325-11ce-bfc1-08002be10318}","GameViewer","Started","","","oem248.inf",""',
  '"ROOT\\DISPLAY\\0001","Virtual Display Driver","Display","{4d36e968-e325-11ce-bfc1-08002be10318}","MikeTheTech","Started","","","oem269.inf",""',
  '"PCI\\VEN_8086&DEV_46A6&SUBSYS_277D1043&REV_0C\\3&11583659&0&10","Intel(R) Iris(R) Xe Graphics","Display","{4d36e968-e325-11ce-bfc1-08002be10318}","Intel Corporation","Started","","","oem66.inf",""',
].join('\r\n');

function disabledDevicesCsv() {
  return DEVICE_CSV.replace('"MikeTheTech","Started"', '"MikeTheTech","Disabled"').replace(
    '"MikeTheTech","Started","",""',
    '"MikeTheTech","Disabled","22","CM_PROB_DISABLED"',
  );
}

async function makeTempRoot() {
  return path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'poca-driver-check-')), 'root');
}

async function createFakePackage(tempDir) {
  // 用 tar 生成驱动包与工具包（不依赖网络与真实驱动二进制）。
  const pkgSrc = path.join(tempDir, 'pkg-src', 'Fixture');
  await fsp.mkdir(pkgSrc, { recursive: true });
  const contents = {
    'fixture.inf': '[Version]\r\nSignature="$Windows NT$"\r\n',
    'fixture.dll': 'fake-driver-binary',
    'fixture.cat': 'fake-catalog',
  };
  for (const [name, text] of Object.entries(contents)) {
    await fsp.writeFile(path.join(pkgSrc, name), text, 'utf8');
  }
  const toolSrc = path.join(tempDir, 'tool-src', 'x64');
  await fsp.mkdir(toolSrc, { recursive: true });
  const toolExe = 'fake-nefconc';
  await fsp.writeFile(path.join(toolSrc, 'nefconc.exe'), toolExe, 'utf8');
  const zipPath = path.join(tempDir, 'asset', 'fixture.zip');
  const toolZip = path.join(tempDir, 'asset', 'nefcon.zip');
  await fsp.mkdir(path.dirname(zipPath), { recursive: true });
  const pkgZip = await runCapture('tar', ['-a', '-cf', zipPath, '-C', path.join(tempDir, 'pkg-src'), 'Fixture'], {
    timeout: 30000,
  });
  if (pkgZip.code !== 0) return null;
  const toolResult = await runCapture('tar', ['-a', '-cf', toolZip, '-C', path.join(tempDir, 'tool-src'), 'x64'], {
    timeout: 30000,
  });
  if (toolResult.code !== 0) return null;
  const manifest = fixtureManifest();
  manifest.assets.x64.name = path.basename(zipPath);
  manifest.assets.x64.sizeBytes = fs.statSync(zipPath).size;
  manifest.assets.x64.sha256 = await sha256File(zipPath);
  manifest.assets.x64.url = 'https://example.invalid/fixture.zip';
  manifest.assets.x64.files.hashes = {
    'fixture.inf': sha256(contents['fixture.inf']),
    'fixture.dll': sha256(contents['fixture.dll']),
    'fixture.cat': sha256(contents['fixture.cat']),
  };
  manifest.assets.arm64 = { ...manifest.assets.arm64, sizeBytes: manifest.assets.x64.sizeBytes };
  manifest.tool.name = 'nefcon';
  manifest.tool.url = 'https://example.invalid/nefcon.zip';
  manifest.tool.sizeBytes = fs.statSync(toolZip).size;
  manifest.tool.sha256 = await sha256File(toolZip);
  manifest.tool.exe.x64.sha256 = sha256(toolExe);
  return { manifest, zipPath, toolZip };
}

async function main() {
  tempRoot = await makeTempRoot();
  await fsp.mkdir(tempRoot, { recursive: true });

  await check('driver-manifest.json 可加载且版本/哈希与发布资产一致', () => {
    const manifest = loadManifest(MANIFEST_FILE);
    assert.equal(manifest.release, '25.7.23');
    assert.equal(manifest.license, 'MIT');
    assert.equal(manifest.assets.x64.sizeBytes, 132118);
    assert.equal(manifest.assets.x64.sha256, 'e24210692b442b39af763536330ce78b423f19342b7a7792c26de3944e418b3a');
    assert.equal(manifest.assets.arm64.sha256, 'dcd487161469c726bab60f174a7e7f70ee02afd437cad0d5c0e6755953de5a25');
    assert.equal(manifest.tool.sha256, 'a15557da24a9efca203158de3b43b0eaf982db231f0194031f1ed428bc13e669');
    assert.equal(manifest.device.hardwareId, 'Root\\MttVDD');
    assert.equal(manifest.mirrors.length >= 3, true);
  });

  await check('清单校验拒绝缺失/非法固定哈希', () => {
    const broken = fixtureManifest();
    broken.assets.x64.sizeBytes = 1;
    broken.assets.x64.sha256 = 'xyz';
    assert.throws(() => validateManifest(broken), /sha256/);
    const broken2 = fixtureManifest();
    broken2.assets.x64.url = 'http://insecure.invalid/x.zip';
    assert.throws(() => validateManifest(broken2), /https/);
    const broken3 = fixtureManifest();
    broken3.device.hardwareId = 'PCI\\EVIL';
    assert.throws(() => validateManifest(broken3), /hardwareId/);
  });

  await check('自定义镜像前缀规范化与非法值拒绝', () => {
    assert.equal(normalizeDriverMirror('https://ghproxy.net'), 'https://ghproxy.net/');
    assert.equal(normalizeDriverMirror('https://ghproxy.net/'), 'https://ghproxy.net/');
    assert.equal(normalizeDriverMirror('http://mirror.local/gh'), 'http://mirror.local/gh/');
    assert.equal(normalizeDriverMirror(null), null);
    assert.throws(() => normalizeDriverMirror('ftp://mirror.local/'), /http/);
    assert.throws(() => normalizeDriverMirror('https://user:pass@mirror.local/'), /账号/);
    assert.throws(() => normalizeDriverMirror('https://mirror.local/?url='), /query/);
  });

  await check('下载源顺序：auto=直连优先，mirror=镜像优先，direct=仅直连', () => {
    const manifest = loadManifest(MANIFEST_FILE);
    const url = manifest.assets.x64.url;
    const auto = buildAssetUrls(manifest, url, { mode: 'auto' });
    assert.equal(auto[0].source, 'direct');
    assert.equal(auto.length, 1 + manifest.mirrors.length);
    const direct = buildAssetUrls(manifest, url, { mode: 'direct' });
    assert.deepEqual(direct.map((item) => item.source), ['direct']);
    const mirror = buildAssetUrls(manifest, url, { mode: 'mirror' });
    assert.equal(mirror[0].source, `mirror:${manifest.mirrors[0].id}`);
    assert.equal(mirror[mirror.length - 1].source, 'direct');
    const custom = buildAssetUrls(manifest, url, { mode: 'mirror', customMirror: 'https://custom.invalid/' });
    assert.equal(custom[0].source, 'mirror:custom');
    assert.equal(custom[0].url, `https://custom.invalid/${url}`);
    assert.equal(new Set(custom.map((item) => item.url)).size, custom.length);
  });

  await check('pnputil CSV 解析：驱动库与显示器设备', () => {
    const rows = parseDriverStoreCsv(STORE_CSV);
    assert.equal(rows.length, 2);
    const mtt = findDriverPackage(rows);
    assert.equal(mtt.publishedName, 'oem269.inf');
    assert.equal(mtt.providerName, 'MikeTheTech');
    assert.equal(mtt.driverVersion, '12/24/2024 11.30.4.434');
    const devices = parsePnpDeviceCsv(DEVICE_CSV);
    assert.equal(devices.length, 3);
    assert.equal(devices[1].instanceId, 'ROOT\\DISPLAY\\0001');
    assert.equal(devices[1].manufacturer, 'MikeTheTech');
    assert.equal(devices[1].driverName, 'oem269.inf');
    assert.deepEqual(parseCsvLine('"a,b","c""d"'), ['a,b', 'c"d']);
    assert.equal(parseCsvText('').length, 0);
  });

  await check('设备状态语义：Started / Disabled(22) / Problem / Missing', () => {
    assert.deepEqual(deviceStatusOf({ status: 'Started', problemCode: null }), { status: 'started', enabled: true });
    assert.deepEqual(deviceStatusOf({ status: 'Disabled', problemCode: '22' }), { status: 'disabled', enabled: false });
    assert.deepEqual(deviceStatusOf({ status: 'Started', problemCode: '31' }).enabled, false);
    assert.deepEqual(deviceStatusOf(null), { status: 'unknown', enabled: false });
  });

  await check('安装状态推导：未安装 / staged / 已启用 / 已禁用 / 可更新', () => {
    const manifest = loadManifest(MANIFEST_FILE);
    const storeRows = parseDriverStoreCsv(STORE_CSV);
    const driverPackage = findDriverPackage(storeRows);
    const devices = parsePnpDeviceCsv(DEVICE_CSV);
    assert.equal(deriveDriverStatus(manifest, null, []).state, 'not-installed');
    const staged = deriveDriverStatus(manifest, driverPackage, []);
    assert.equal(staged.state, 'staged');
    assert.equal(staged.installed, true);
    const enabled = deriveDriverStatus(manifest, driverPackage, devices);
    assert.equal(enabled.state, 'installed-enabled');
    assert.equal(enabled.device.instanceId, 'ROOT\\DISPLAY\\0001');
    assert.equal(enabled.device.enabled, true);
    assert.equal(enabled.updateAvailable, false);
    assert.equal(enabled.otherVirtualAdapters.length, 1);
    assert.equal(enabled.otherVirtualAdapters[0].provider, 'GameViewer');
    const disabled = deriveDriverStatus(manifest, driverPackage, parsePnpDeviceCsv(disabledDevicesCsv()));
    assert.equal(disabled.state, 'installed-disabled');
    assert.equal(disabled.device.enabled, false);
    const outdated = { ...driverPackage, driverVersion: '12/24/2023 10.20.3.1' };
    assert.equal(deriveDriverStatus(manifest, outdated, devices).updateAvailable, true);
    assert.equal(normalizeDriverVersion('12/24/2024,11.30.4.434'), '12/24/2024 11.30.4.434');
  });

  await check('设置补丁：driverSource / driverMirror 校验', () => {
    const base = { driverSource: 'auto', driverMirror: null };
    assert.equal(applySettingsPatch(base, { driverSource: 'mirror' }).driverSource, 'mirror');
    assert.equal(applySettingsPatch(base, { driverMirror: 'https://gh-proxy.com' }).driverMirror, 'https://gh-proxy.com/');
    assert.equal(applySettingsPatch(base, { driverMirror: null }).driverMirror, null);
    assert.throws(
      () => applySettingsPatch(base, { driverSource: 'torrent' }),
      (error) => error.code === 'invalid_driver_source' && error.status === 400,
    );
    assert.throws(
      () => applySettingsPatch(base, { driverMirror: 'ftp://mirror/' }),
      (error) => error.code === 'invalid_driver_mirror' && error.status === 400,
    );
  });

  await check('formatBytes / idleOperation 契约字段', () => {
    assert.equal(formatBytes(132118), '129.0 KB');
    assert.equal(formatBytes(2085480), '2.0 MB');
    assert.equal(formatBytes(null), '—');
    const idle = idleOperation();
    assert.equal(idle.phase, 'idle');
    assert.equal(idle.progress, null);
    assert.equal(idle.error, null);
  });

  await check('runCapture 通过文件重定向捕获 stdout（不依赖管道）', async () => {
    const result = await runCapture(process.execPath, ['-e', "process.stdout.write('captured-output')"], { timeout: 20000 });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, 'captured-output');
  });

  await check('sha256File 与已知哈希一致', async () => {
    const file = path.join(tempRoot, 'hash-fixture.txt');
    await fsp.writeFile(file, 'poca-driver-check', 'utf8');
    assert.equal(await sha256File(file), sha256('poca-driver-check'));
  });

  await check('verifyPackageFiles 拒绝被篡改的驱动文件', async () => {
    const dir = path.join(tempRoot, 'verify-fixture');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'a.inf'), 'inf', 'utf8');
    await fsp.writeFile(path.join(dir, 'a.dll'), 'dll', 'utf8');
    await fsp.writeFile(path.join(dir, 'a.cat'), 'cat', 'utf8');
    const manifest = fixtureManifest();
    manifest.assets.x64.files = {
      inf: 'a.inf',
      dll: 'a.dll',
      cat: 'a.cat',
      hashes: { 'a.inf': sha256('inf'), 'a.dll': sha256('dll'), 'a.cat': sha256('cat') },
    };
    assert.equal((await verifyPackageFiles(manifest, 'x64', dir)).ok, true);
    await fsp.writeFile(path.join(dir, 'a.dll'), 'tampered', 'utf8');
    const tampered = await verifyPackageFiles(manifest, 'x64', dir);
    assert.equal(tampered.ok, false);
    assert.match(tampered.errors.join('；'), /a\.dll/);
  });

  await check('extractZip + stageInstallPackage：解包、校验并生成提权请求', async () => {
    const fixture = await createFakePackage(tempRoot);
    if (!fixture) {
      process.stdout.write('      （当前环境 tar 无法创建 zip，跳过解包断言）\n');
      return;
    }
    const extractDir = path.join(tempRoot, 'extracted');
    const extracted = await extractZip(fixture.zipPath, extractDir);
    assert.equal(extracted.ok, true, extracted.error);
    assert.equal(fs.existsSync(path.join(extractDir, 'Fixture', 'fixture.inf')), true);
    const cacheRoot = path.join(tempRoot, 'cache');
    const cacheDir = path.join(cacheRoot, fixture.manifest.release, 'x64');
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.copyFile(fixture.zipPath, path.join(cacheDir, fixture.manifest.assets.x64.name));
    const toolDir = path.join(cacheRoot, 'tool');
    await fsp.mkdir(toolDir, { recursive: true });
    await fsp.copyFile(fixture.toolZip, path.join(toolDir, `nefcon_v${fixture.manifest.tool.version}.zip`));
    const stage = await stageInstallPackage({
      manifest: fixture.manifest,
      arch: 'x64',
      cacheRoot,
      stageRoot: path.join(tempRoot, 'stage'),
    });
    assert.equal(fs.existsSync(stage.requestFile), true);
    assert.equal(fs.existsSync(path.join(stage.stageDir, 'driver-manifest.json')), true);
    assert.equal(fs.existsSync(path.join(stage.stageDir, 'driver-install.ps1')), true);
    assert.equal(fs.existsSync(path.join(stage.stageDir, 'nefconc.exe')), true);
    const request = JSON.parse(fs.readFileSync(stage.requestFile, 'utf8'));
    assert.equal(request.arch, 'x64');
    assert.equal(request.hardwareId, 'Root\\FixtureVdd');
    assert.equal(request.classGuid, fixture.manifest.device.classGuid);
    const tamperedZip = path.join(cacheDir, fixture.manifest.assets.x64.name);
    await fsp.appendFile(tamperedZip, 'tamper', 'utf8');
    await assert.rejects(
      stageInstallPackage({ manifest: fixture.manifest, arch: 'x64', cacheRoot, stageRoot: path.join(tempRoot, 'stage2') }),
      (error) => error.code === 'package_invalid',
    );
    await fsp.rm(stage.stageDir, { recursive: true, force: true });
  });

  await check('daemon scripts 存在且为 ASCII（允许 UTF-8 BOM）', () => {
    for (const name of ['driver-install.ps1', 'driver-device.ps1']) {
      const file = path.join(DAEMON_DIR, 'scripts', name);
      const buffer = fs.readFileSync(file);
      // Windows PowerShell 5.1 用 UTF-8 BOM 判断编码：有 BOM 时正文仍应保持纯 ASCII，
      // 这样在任意 ANSI 代码页下都不会被误读；BOM 本身（EF BB BF）不算正文内容。
      const hasBom = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
      const body = hasBom ? buffer.subarray(3) : buffer;
      assert.equal(body.some((byte) => byte > 0x7f), false, `${name} 含非 ASCII 字符`);
      const text = buffer.toString('utf8');
      assert.match(text, /-CheckOnly/);
    }
  });

  process.stdout.write(`\n${results.filter((item) => item.ok).length}/${results.length} 通过\n`);
  const failed = results.filter((item) => !item.ok);
  if (failed.length) process.exitCode = 1;
  await sleep(10);
}

main()
  .catch((error) => {
    process.stderr.write(`\n自测启动失败：${error?.stack ?? error}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (tempRoot) {
      const parent = path.dirname(tempRoot);
      await fsp.rm(parent, { recursive: true, force: true }).catch(() => {});
    }
    await sleep(20);
    process.exit(process.exitCode ?? 0);
  });
