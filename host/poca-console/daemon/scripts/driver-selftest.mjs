#!/usr/bin/env node
// 虚拟屏驱动安装自检（非提权、不改系统）：
//   1. 校验缓存中的驱动包与 nefcon（缺失时可用 --download 拉取）；
//   2. 暂存安装目录并运行 driver-install.ps1 -CheckOnly：核对 SHA-256 与 Authenticode 签名者；
//   3. 若本机存在 MttVDD 设备，运行 driver-device.ps1 -CheckOnly 只读回读设备状态。
// 用法：node scripts/driver-selftest.mjs [--data-dir <控制台数据目录>] [--download] [--keep]
// 退出码：0 通过；1 自检失败；2 缓存缺失且未指定 --download。
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DriverManager, stageInstallPackage } from '../lib/driver.mjs';
import { DEVICE_SCRIPT, runCapture } from '../lib/driver-core.mjs';

const DAEMON_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = { download: false, keep: false, dataDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--download') args.download = true;
    else if (arg === '--keep') args.keep = true;
    else if (arg === '--data-dir') {
      args.dataDir = argv[i + 1] ?? null;
      i += 1;
    }
  }
  return args;
}

function defaultDataDir() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'PocaRemote', 'Console');
}

function log(message) {
  process.stdout.write(`${message}\n`);
}

function fail(message, code = 1) {
  process.stderr.write(`FAIL  ${message}\n`);
  process.exitCode = code;
}

async function readJson(file) {
  const text = await fsp.readFile(file, 'utf8').catch(() => null);
  if (!text) return null;
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dataDir = path.resolve(args.dataDir || defaultDataDir());
  const runtime = {
    version: 'selftest',
    paths: { dataDir },
    settings: { driverSource: 'auto', driverMirror: null },
    events: { add() {} },
    controller: { phase: 'idle' },
    dryRun: false,
  };
  const manager = new DriverManager({ runtime });
  if (!manager.arch) {
    fail(`当前平台不支持（${manager.platform.os}/${manager.platform.arch}），仅支持 Windows x64/ARM64`);
    return;
  }
  await manager.loadCache();
  const status = await manager.refresh(true).catch(() => manager.statusOf());
  log(`本机驱动状态：${status.state}；安装版本：${status.installedVersion ?? '—'}；${status.device ? `设备 ${status.device.instanceId}` : '无设备'}`);
  log(`驱动包缓存：${manager.cache.package?.verified ? `已校验（${manager.cache.package.sizeBytes} B）` : '缺失或未通过校验'}；nefcon：${manager.cache.nefcon?.cached ? '已校验' : '缺失'}`);

  if (!manager.cache.package?.verified || !manager.cache.nefcon?.cached) {
    if (!args.download) {
      fail(`缓存缺失：请先在控制台下载，或加 --download 拉取（数据目录 ${dataDir}）`, 2);
      return;
    }
    log('缓存缺失，开始下载（直连 GitHub + 镜像回退）……');
    const op = { kind: 'download', phase: 'running', progress: 0, message: '', asset: null, startedAt: null, finishedAt: null, error: null };
    await manager.runDownload(op, { force: false, spec: { mode: null, mirrorId: null } });
    await manager.loadCache();
    if (!manager.cache.package?.verified || !manager.cache.nefcon?.cached) {
      fail('下载后缓存仍未通过校验');
      return;
    }
    log('下载与校验完成。');
  }

  log('暂存安装包并运行非提权安装自检（driver-install.ps1 -CheckOnly）……');
  const stage = await stageInstallPackage({
    manifest: manager.manifest,
    arch: manager.arch,
    cacheRoot: manager.cacheRoot,
  });
  try {
    const installCheck = await runCapture(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        path.join(stage.stageDir, 'driver-install.ps1'),
        '-StageDir',
        stage.stageDir,
        '-ResultFile',
        stage.resultFile,
        '-CheckOnly',
      ],
      { timeout: 120000 },
    );
    const result = await readJson(stage.resultFile);
    if (installCheck.code !== 0 || !result || result.status !== 'checked') {
      fail(
        `安装包自检失败（退出码 ${installCheck.code}）：${result?.error?.message ?? (installCheck.stderr || '').trim() ?? '无结果'}`,
      );
      if (!args.keep) await fsp.rm(stage.stageDir, { recursive: true, force: true }).catch(() => {});
      return;
    }
    log(
      `  OK 驱动包 SHA-256 与签名（${result.driverSignature} / ${result.catalogSignature}）` +
        `；证书信任状态：${result.driverSignature === 'Valid' ? '已受信任' : '安装时将导入 TrustedPublisher'}`,
    );

    if (status.device?.instanceId) {
      log('只读回读本机虚拟显示器状态（driver-device.ps1 -CheckOnly）……');
      const stageDir = path.join(manager.cacheRoot, 'stage', `selftest-${Date.now().toString(36)}`);
      await fsp.mkdir(stageDir, { recursive: true });
      try {
        await fsp.copyFile(DEVICE_SCRIPT, path.join(stageDir, 'driver-device.ps1'));
        const resultFile = path.join(stageDir, 'result.json');
        await fsp.writeFile(
          path.join(stageDir, 'request.json'),
          `${JSON.stringify(
            {
              action: 'enable',
              instanceId: status.device.instanceId,
              classGuid: manager.manifest.device.classGuid,
              logFile: path.join(stageDir, 'device.log'),
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
        const deviceCheck = await runCapture(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            path.join(stageDir, 'driver-device.ps1'),
            '-StageDir',
            stageDir,
            '-ResultFile',
            resultFile,
            '-CheckOnly',
          ],
          { timeout: 60000 },
        );
        const deviceResult = await readJson(resultFile);
        if (deviceCheck.code !== 0 || !deviceResult || deviceResult.status !== 'checked') {
          fail(`设备只读回读失败：${deviceResult?.error?.message ?? (deviceCheck.stderr || '').trim() ?? '无结果'}`);
        } else {
          log(`  OK 设备 ${deviceResult.instanceId} 状态 ${deviceResult.deviceStatus}（enabled=${deviceResult.enabled}）`);
        }
      } finally {
        await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => {});
      }
    } else {
      log('  本机暂无 MttVDD 设备，跳过设备回读（安装后会出现在 ROOT\\DISPLAY 下）。');
    }
  } finally {
    if (!args.keep) await fsp.rm(stage.stageDir, { recursive: true, force: true }).catch(() => {});
    else log(`保留暂存目录：${stage.stageDir}`);
  }

  if (!process.exitCode) {
    log('PASS  虚拟屏驱动安装自检通过（未请求管理员、未修改系统）');
  }
}

main()
  .catch((error) => {
    fail(`自检异常：${error?.stack ?? error}`);
  })
  .finally(() => {
    setTimeout(() => process.exit(process.exitCode ?? 0), 50);
  });

export const _internal = { parseArgs, DAEMON_DIR };
