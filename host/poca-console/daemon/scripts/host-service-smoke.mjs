#!/usr/bin/env node
// P1 服务模式冒烟：在“服务未安装”的真实 daemon 上验证旧 spawn 回退路径。
//
// 约束（与任务验收一致）：
// - 不安装/不启动受保护服务，不触发 UAC/提权，不写 HKCU，不碰正在运行的控制台 47800；
// - 全部使用临时端口/临时状态目录/临时“安装目录”；
// - 通过 PATH 注入一个只含 tasklist 的 shim 目录，避免把本机真实 sunshine.exe 当作外部进程；
// - fake sunshine.exe 用系统自带的 whoami.exe 复制（启动后立刻退出），所以 daemon 会在等证书时
//   判定 Sunshine 提前退出 —— 这正好证明它确实走了旧 spawn 路径。
//
// 用法：node host/poca-console/daemon/scripts/host-service-smoke.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SMOKE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_DIR = path.resolve(SMOKE_DIR, '..');
const MAIN_FILE = path.join(DAEMON_DIR, 'main.mjs');
const POWERSHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const SYSTEM_WHOAMI = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe');
const SYSTEM32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
const FAKE_TOKEN = 'SMOKE-P1-TOKEN-MUST-NOT-LEAK';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RESULT = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function note(text) {
  process.stdout.write(`${text}\n`);
}

function check(name, fn) {
  try {
    fn();
    RESULT.push({ ok: true, name });
    note(`PASS  ${name}`);
  } catch (error) {
    RESULT.push({ ok: false, name, error });
    note(`FAIL  ${name}\n      ${error?.message ?? error}`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function request(port, method, pathname, { body, timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {};
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers, timeout }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* 非 JSON */
        }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitForHealth(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await request(port, 'GET', '/api/healthz');
      if (response.status === 200) return response.json;
      lastError = new Error(`healthz HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`daemon 未就绪：${lastError?.message ?? '超时'}`);
}

function startDaemon(args, env) {
  const child = spawn(process.execPath, [MAIN_FILE, ...args], {
    cwd: DAEMON_DIR,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  child.output = '';
  child.stdout.on('data', (chunk) => {
    child.output += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    child.output += chunk.toString('utf8');
  });
  return child;
}

async function stopDaemon(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** 用当前 Windows 用户的 DPAPI 保护设备令牌（与 daemon 的 decryptDeviceToken 对应）。 */
function dpapiProtect(token) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "try {",
    '  $secure = ConvertTo-SecureString -String $env:POCA_SMOKE_PLAIN -AsPlainText -Force',
    '  [Console]::Out.Write((ConvertFrom-SecureString -SecureString $secure))',
    '} catch {',
    "  [Console]::Error.Write('dpapi: ' + $_.Exception.Message)",
    '  exit 1',
    '}',
  ].join('\n');
  const childEnv = { ...process.env, POCA_SMOKE_PLAIN: token };
  // 从 PowerShell 7 启动本脚本时会继承 PS7 的模块路径，Windows PowerShell 5.1 会因此加载
  // 错误的 Microsoft.PowerShell.Security 副本（util.mjs 的 runCommand 也做了同样清理）。
  delete childEnv.PSModulePath;
  delete childEnv.PSHOME;
  const result = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: childEnv,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
  if (result.status !== 0 || !String(result.stdout ?? '').trim()) {
    throw new Error(`DPAPI 保护设备令牌失败：${result.stderr || result.error || `exit=${result.status}`}`);
  }
  return String(result.stdout).trim();
}

function readRegistryRun() {
  const result = spawnSync('reg', ['query', RUN_KEY, '/v', 'PocaConsole'], { encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? String(result.stdout).trim() : '';
}

function listening47800() {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "(Get-NetTCPConnection -LocalPort 47800 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)",
    ],
    { encoding: 'utf8', timeout: 15000, windowsHide: true },
  );
  return String(result.stdout ?? '').trim();
}

function programDataServiceConfig() {
  const base = process.env.ProgramData || 'C:\\ProgramData';
  return path.join(base, 'PocaRemote', 'service.json');
}

async function main() {
  process.stdout.write('PocaRemote P1 服务模式冒烟（服务未安装 -> 旧 spawn 回退）\n');
  if (process.platform !== 'win32') {
    process.stdout.write('跳过：仅 Windows\n');
    return 0;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-p1-smoke-'));
  const state = path.join(root, 'state');
  const data = path.join(root, 'data');
  const bin = path.join(root, 'bin');
  const shim = path.join(root, 'shim');
  for (const dir of [state, data, bin, path.join(bin, 'assets'), shim]) fs.mkdirSync(dir, { recursive: true });

  // fake bin：名字必须是 sunshine.exe / pocahost-agent.exe；用 whoami.exe 复制，启动即退出。
  fs.copyFileSync(SYSTEM_WHOAMI, path.join(bin, 'sunshine.exe'));
  fs.copyFileSync(SYSTEM_WHOAMI, path.join(bin, 'pocahost-agent.exe'));
  fs.writeFileSync(path.join(bin, 'assets', 'apps.json'), '{}', 'utf8');
  // PATH shim：让 daemon 的外部进程检查看到“没有 sunshine.exe”，隔离本机真实进程。
  fs.copyFileSync(SYSTEM_WHOAMI, path.join(shim, 'tasklist.exe'));

  fs.writeFileSync(
    path.join(state, 'sunshine.conf'),
    ['port = 47989', `cert = ${path.join(state, 'stream-cert.pem')}`, `log_path = ${path.join(state, 'sunshine.log')}`, ''].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(state, 'device.json'),
    JSON.stringify({ protected_token: dpapiProtect(FAKE_TOKEN), service: 'https://example.test', id: 1 }, null, 2),
    'utf8',
  );
  // 显式把服务配置指向一个不存在的临时路径：绝不去读/碰本机 ProgramData 里可能存在的真实服务。
  const serviceConfigPath = path.join(root, 'no-service.json');

  const runBefore = readRegistryRun();
  const port47800Before = listening47800();
  const hadRealServiceConfig = fs.existsSync(programDataServiceConfig());
  const port = await freePort();
  assert.notEqual(port, 47800, '冒烟不能使用真实控制台端口 47800');

  let daemon = null;
  try {
    daemon = startDaemon(['--port', String(port), '--state-dir', state, '--data-dir', data, '--bin-dir', bin], {
      ...process.env,
      PATH: `${shim};${process.env.PATH ?? ''}`,
      POCA_HOST_SERVICE_CONFIG: serviceConfigPath,
    });
    try {
      await waitForHealth(port);
    } catch (error) {
      throw new Error(`${error.message}\n守护进程输出：\n${daemon.output.slice(-2000)}`);
    }

    const initial = await request(port, 'GET', '/api/state');
    check('daemon 真实模式启动，服务未安装 -> console.serviceMode=false', () => {
      assert.equal(initial.status, 200);
      assert.equal(initial.json.console.dryRun, false);
      assert.equal(initial.json.console.serviceMode, false);
      assert.deepEqual(
        initial.json.components.map((component) => component.id),
        ['sunshine', 'agent', 'guard'],
      );
      assert.equal(initial.json.host.phase, 'idle');
    });

    const start = await request(port, 'POST', '/api/host/start', { body: {} });
    check('无服务时 POST /api/host/start 走旧 spawn（fake sunshine 提前退出 -> start_failed）', () => {
      assert.equal(start.status, 500, `状态码 ${start.status}：${start.text}`);
      assert.equal(start.json.error.code, 'start_failed');
      assert.match(start.json.error.message, /Sunshine|证书|退出|stream-cert/);
    });

    const afterStart = await request(port, 'GET', '/api/state');
    check('失败后 daemon 停在 error 且没有托管进程残留', () => {
      assert.equal(afterStart.json.host.phase, 'error');
      assert.equal(afterStart.json.components.find((component) => component.id === 'sunshine').managed, false);
      assert.equal(afterStart.json.console.serviceMode, false);
    });

    const logs = await request(port, 'GET', '/api/logs?source=console&lines=80');
    check('控制台事件说明是旧模式（未安装受保护服务）并且尝试拉起过 Sunshine', () => {
      const text = logs.json.lines.map((line) => line.text).join('\n');
      assert.match(text, /Sunshine/);
      assert.match(text, /受保护服务|服务模式/);
    });

    const outputFree = !String(daemon.output).includes('47800');
    check('daemon 从未使用/连接 47800，且真实控制台状态未变', () => {
      assert.equal(outputFree, true, `daemon 输出提到 47800：${daemon.output.slice(0, 400)}`);
      assert.equal(readRegistryRun(), runBefore, 'HKCU Run 被修改');
      assert.equal(listening47800(), port47800Before, '47800 监听状态变化');
      assert.equal(fs.existsSync(programDataServiceConfig()), hadRealServiceConfig, 'ProgramData service.json 被创建/删除');
    });
  } finally {
    await stopDaemon(daemon);
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
  }

  const failed = RESULT.filter((item) => !item.ok);
  note(`\n通过 ${RESULT.length - failed.length} / ${RESULT.length}`);
  if (failed.length) {
    for (const item of failed) note(`- ${item.name}：${item.error?.message ?? item.error}`);
    return 1;
  }
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`冒烟异常：${error?.stack ?? error}\n`);
    process.exit(1);
  });
