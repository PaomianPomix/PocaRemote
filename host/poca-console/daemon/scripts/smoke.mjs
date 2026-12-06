#!/usr/bin/env node
// poca-console daemon 自测：解析器单元断言 + dry-run 服务端整链验收。
// 全部使用临时目录与随机端口，不启动真实 Sunshine / agent，不改动真实状态目录。
// 用法：node scripts/smoke.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseAgentLogLines,
  parseDeviceIdentity,
  parseLogLine,
  parseNetstatOutput,
  parseSunshineConf,
  parseTasklistCsv,
  summarizePorts,
} from '../lib/parsers.mjs';
import { EventStore } from '../lib/events.mjs';
import { AutoOnline } from '../lib/autoonline.mjs';
import { ensureSunshineConf, ensureSunshinePenTouch, writeAudioTakeoverPolicy } from '../lib/bootstrap.mjs';
import { readTail, runCommand } from '../lib/util.mjs';

const SMOKE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_DIR = path.resolve(SMOKE_DIR, '..');
const CONSOLE_DIR = path.resolve(DAEMON_DIR, '..');
const MAIN_FILE = path.join(DAEMON_DIR, 'main.mjs');
const TRAY_SCRIPT = path.join(CONSOLE_DIR, 'tray.ps1');
const POWERSHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const REAL_BIN_DIR = path.resolve(DAEMON_DIR, '..', '..', '..', 'dist', 'm1', 'PocaRemote-Windows-Host-326');
const FAKE_TOKEN = 'SMOKE-UNUSED-TOKEN-DO-NOT-LEAK';
// 服务端管理 mock：管理员/成员令牌与密码都带唯一前缀，smoke 全链扫描它们不得外泄。
const MOCK_ADMIN_TOKEN = 'MOCK-ADMIN-TOKEN-MUST-NOT-LEAK';
const MOCK_MEMBER_TOKEN = 'MOCK-MEMBER-TOKEN-MUST-NOT-LEAK';
const MOCK_ADMIN_PASSWORD = 'mock-admin-password-MUST-NOT-LEAK';
const MOCK_MEMBER_PASSWORD = 'mock-member-password-MUST-NOT-LEAK';
const MOCK_SERVICE_PASSWORD_NEVER = 'wrong-password-MUST-NOT-LEAK';

// 与 server/internal/caps/caps.go 的 Registry 同序同注释（mock 端只用于管理页走查）。
const MOCK_CAP_REGISTRY = [
  ['capture_desktop', 'capture', '捕获整桌面'],
  ['capture_window', 'capture', '按窗口捕获'],
  ['capture_audio', 'capture', '采集系统音频'],
  ['virtual_display', 'capture', '虚拟显示器'],
  ['input_keyboard', 'input', '键盘注入'],
  ['input_mouse', 'input', '鼠标注入'],
  ['input_touch', 'input', '触摸注入'],
  ['input_pen', 'input', '触控笔/压感注入'],
  ['input_gamepad', 'input', '手柄注入'],
  ['clipboard', 'data', '剪贴板同步'],
  ['file_transfer', 'data', '文件传输'],
  ['terminal', 'data', '远程终端'],
  ['port_forward', 'data', '端口映射'],
  ['wol', 'data', 'Wake-on-LAN 唤醒'],
  ['launch_app', 'power', '远程启动应用'],
  ['ctrl_power', 'power', '宿主机电源控制（重启/锁屏）'],
  ['use_turn_relay', 'resource', '使用 TURN 中继'],
  ['use_p2p_relay', 'resource', '使用 P2P 直连中继'],
];

const results = [];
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

function request(port, method, pathname, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const requestHeaders = { ...(headers ?? {}) };
    if (payload) {
      requestHeaders['content-type'] = requestHeaders['content-type'] ?? 'application/json';
      requestHeaders['content-length'] = payload.length;
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: pathname, headers: requestHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* 非 JSON 响应（静态资源等） */
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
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

async function waitForHealth(port, timeoutMs = 10000) {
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

async function waitForState(port, predicate, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  let state = null;
  while (Date.now() < deadline) {
    const response = await request(port, 'GET', '/api/state');
    state = response.json;
    if (state && predicate(state)) return state;
    await sleep(100);
  }
  throw new Error(`state 未在 ${timeoutMs}ms 内满足条件（当前 phase=${state?.host?.phase}）`);
}

/** 轮询 state.driver 直到 predicate 成立；返回命中的 driver 快照。 */
async function waitForDriver(port, predicate, timeoutMs = 9000) {
  const deadline = Date.now() + timeoutMs;
  let driver = null;
  while (Date.now() < deadline) {
    const response = await request(port, 'GET', '/api/state');
    driver = response.json?.driver ?? null;
    if (driver && predicate(driver)) return driver;
    await sleep(150);
  }
  throw new Error(`driver 未在 ${timeoutMs}ms 内满足条件（当前 state=${driver?.state} op=${driver?.operation?.phase}）`);
}

function startDaemon(extraArgs, extraEnv = undefined) {
  const child = spawn(process.execPath, [MAIN_FILE, ...extraArgs], {
    cwd: DAEMON_DIR,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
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
    const timer = setTimeout(resolve, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (!child) return resolve(null);
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => resolve('timeout'), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function readSse(port, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req?.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/events', headers: { accept: 'text/event-stream' } },
      (res) => {
        let buffer = '';
        res.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const match = /event: state\ndata: (.+)\n\n/.exec(buffer);
          if (match) {
            try {
              finish(null, { headers: res.headers, state: JSON.parse(match[1]) });
            } catch (error) {
              finish(error);
            }
          }
        });
        res.on('error', (error) => finish(error));
        res.on('end', () => finish(new Error('SSE 连接提前结束')));
      },
    );
    req.on('error', (error) => finish(error));
    const timer = setTimeout(() => finish(new Error('等待 SSE state 事件超时')), timeoutMs);
    timer.unref?.();
  });
}

function makeSetup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-'));
  const state = path.join(root, 'state');
  const data = path.join(root, 'data');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(
    path.join(state, 'device.json'),
    JSON.stringify({ protected_token: FAKE_TOKEN, service: 'https://example.test', id: 25 }, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(state, 'sunshine.conf'),
    [
      'port = 47989',
      `cert = ${path.join(state, 'stream-cert.pem')}`,
      `pkey = ${path.join(state, 'stream-key.pem')}`,
      `log_path = ${path.join(state, 'sunshine.log')}`,
      '',
    ].join('\n'),
    'utf8',
  );
  return { root, state, data };
}

/** 纯解析器单元断言：不启动任何进程，不需要真实状态目录。 */
async function runUnitChecks() {
  await check('解析器：sunshine.conf 读取 port 与路径', () => {
    const conf = parseSunshineConf('port = 47989\ncert = C:\\state\\stream-cert.pem\nlog_path = C:\\state\\sunshine.log\n');
    assert.equal(conf.port, 47989);
    assert.equal(conf.cert, 'C:\\state\\stream-cert.pem');
    assert.equal(conf.logPath, 'C:\\state\\sunshine.log');
  });

  await check('sunshine.conf 生成/补齐 native_pen_touch = true（T4 依赖）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-native-touch-'));
    try {
      const state = path.join(root, 'state');
      const paths = {
        stateDir: state,
        sunshineConf: path.join(state, 'sunshine.conf'),
        streamCert: path.join(state, 'stream-cert.pem'),
        streamKey: path.join(state, 'stream-key.pem'),
        sunshineLog: path.join(state, 'sunshine.log'),
      };
      // 1) 新生成的模板必须带 native_pen_touch = true，且重复调用不覆盖。
      assert.equal(await ensureSunshineConf(paths, { port: 47989 }), true);
      const generated = fs.readFileSync(paths.sunshineConf, 'utf8');
      assert.match(generated, /^native_pen_touch = true$/m);
      assert.equal(await ensureSunshineConf(paths, { port: 47989 }), false);
      assert.equal(fs.readFileSync(paths.sunshineConf, 'utf8'), generated);
      // 2) 老配置（缺该项）在拉起前补齐，只追加一行、不重排其它内容。
      fs.writeFileSync(paths.sunshineConf, 'port = 47989\norigin_web_ui_allowed = pc\n', 'utf8');
      const patched = await ensureSunshinePenTouch(paths);
      assert.equal(patched.changed, true);
      const after = fs.readFileSync(paths.sunshineConf, 'utf8');
      assert.match(after, /^port = 47989$/m);
      assert.match(after, /^native_pen_touch = true$/m);
      assert.equal((after.match(/native_pen_touch/g) ?? []).length, 1);
      // 3) 幂等：已有该行不再追加（不能出现重复行）。
      assert.equal((await ensureSunshinePenTouch(paths)).changed, false);
      assert.equal((fs.readFileSync(paths.sunshineConf, 'utf8').match(/native_pen_touch/g) ?? []).length, 1);
      // 4) 用户显式配置的 false 保留（只补缺失，不覆盖用户设置）。
      fs.writeFileSync(paths.sunshineConf, 'native_pen_touch = false\n', 'utf8');
      assert.equal((await ensureSunshinePenTouch(paths)).changed, false);
      assert.match(fs.readFileSync(paths.sunshineConf, 'utf8'), /^native_pen_touch = false$/m);
      // 5) 配置文件不存在时不创建（模板由 ensureSunshineConf 负责）。
      fs.unlinkSync(paths.sunshineConf);
      assert.deepEqual(await ensureSunshinePenTouch(paths), { changed: false, detail: 'missing_conf' });
      assert.equal(fs.existsSync(paths.sunshineConf), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await check('音频接管策略文件：1/0 原子写入且可覆盖', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-host-audio-'));
    const file = path.join(root, 'host-audio');
    try {
      await writeAudioTakeoverPolicy(file, true);
      assert.equal(fs.readFileSync(file, 'utf8'), '1\n');
      await writeAudioTakeoverPolicy(file, false);
      assert.equal(fs.readFileSync(file, 'utf8'), '0\n');
      // 目录不存在时也应创建（与设置页先保存策略再写 console.json 的调用顺序一致）。
      const nested = path.join(root, 'nested', 'host-audio');
      await writeAudioTakeoverPolicy(nested, false);
      assert.equal(fs.readFileSync(nested, 'utf8'), '0\n');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await check('解析器：device.json 只暴露 service/id（不读取令牌）', () => {
    const identity = parseDeviceIdentity(
      JSON.stringify({ protected_token: FAKE_TOKEN, service: 'https://example.test', id: 25 }),
    );
    assert.deepEqual(identity, { service: 'https://example.test', id: '25' });
    assert.ok(!JSON.stringify(identity).includes(FAKE_TOKEN));
  });

  await check('解析器：netstat 目标端口过滤与其它监听计数', () => {
    const netstat = parseNetstatOutput(
      [
        '  TCP    0.0.0.0:47984          0.0.0.0:0              LISTENING       100',
        '  TCP    127.0.0.1:47989        0.0.0.0:0              LISTENING       200',
        '  TCP    0.0.0.0:47990          0.0.0.0:0              LISTENING       300',
        '  TCP    192.168.1.2:50000      10.0.0.1:443           ESTABLISHED     400',
        '  UDP    0.0.0.0:47998          *:*                                    500',
        '  UDP    0.0.0.0:47999          *:*                                    500',
        '  UDP    0.0.0.0:48000          *:*                                    500',
        '  UDP    0.0.0.0:41200          *:*                                    600',
        '  UDP    0.0.0.0:5353           *:*                                    700',
      ].join('\r\n'),
    );
    const summary = summarizePorts(netstat, 47989);
    assert.deepEqual(summary.listening.tcp, [47984, 47989, 47990]);
    assert.deepEqual(summary.listening.udp, [47998, 47999, 48000, 41200]);
    assert.deepEqual(summary.ports.udp, [47998, 47999, 48000, 41200]);
    assert.equal(summary.otherListening.tcp, 0);
    assert.equal(summary.otherListening.udp, 1);
  });

  await check('解析器：agent.log [session]/[p2p] 得到会话与 relay 路径', () => {
    const lines = [
      '2026/11/23 16:17:51 [conn] connected to wss://example.test/api/ws',
      '2026/11/23 16:17:56 [session] installed id=85',
      '2026/11/23 16:18:02 [session] installed id=86',
      '2026/11/23 16:18:02 [p2p] id=86 local-nat=edm-linear',
      '2026/11/23 16:18:06 [p2p] id=86 peer-check=relay',
      '2026/11/23 16:18:06 [p2p] id=86 path=udp-quic-relay ready',
    ];
    const parsed = parseAgentLogLines(lines);
    assert.equal(parsed.session.id, 86);
    assert.equal(parsed.session.ended, false);
    assert.equal(parsed.session.path, 'relay');
    assert.equal(parsed.localNat, 'edm-linear');
    const closed = parseAgentLogLines([...lines, '2026/11/23 16:19:00 [session] cleared reason=agent_stop']);
    assert.equal(closed.session.ended, true);
    assert.equal(closed.session.path, null);
  });

  await check('解析器：tasklist CSV 得到进程 PID', () => {
    const tasks = parseTasklistCsv(
      '\r\n"sunshine.exe","1234","Console","1","12,345 K"\r\n"pocahost-agent.exe","5678","Console","1","8,000 K"\r\n',
    );
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].name, 'sunshine.exe');
    assert.equal(tasks[0].pid, 1234);
    assert.equal(tasks[1].pid, 5678);
  });

  await check('日志 tail 与单行解析（agent/sunshine 级别）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-log-'));
    try {
      const file = path.join(root, 'agent.log');
      const rows = [];
      for (let i = 0; i < 500; i += 1) rows.push(`2026/11/23 16:18:${String(i % 60).padStart(2, '0')} [p2p] id=86 seq=${i}`);
      fs.writeFileSync(file, rows.join('\n'), 'utf8');
      const tail = await readTail(file, 5, 1024 * 1024);
      assert.equal(tail.length, 5);
      assert.ok(tail.at(-1).includes('seq=499'));
      const parsed = parseLogLine(tail.at(-1), 'agent');
      assert.equal(parsed.level, 'info');
      assert.match(parsed.text, /seq=499/);
      const sunshine = parseLogLine("[2026-11-23 16:18:57.868]: Error: Couldn't receive data", 'sunshine');
      assert.equal(sunshine.level, 'error');
      assert.match(sunshine.ts, /^\d{4}-\d{2}-\d{2}T/);

      // Sunshine 的 ANSI(GBK) 错误文本不能变成 U+FFFD（日志面板乱码的回归点）。
      const mixed = path.join(root, 'sunshine.log');
      fs.writeFileSync(
        mixed,
        Buffer.concat([
          Buffer.from("[2026-11-23 16:18:57.868]: Error: Couldn't receive data from udp socket: ", 'utf8'),
          Buffer.from([0xd3, 0xc9, 0xd3, 0xda, 0xc4, 0xbf, 0xb1, 0xea]), // 「由于目标」的 GBK 字节
          Buffer.from('\r\n', 'utf8'),
          Buffer.from('[2026-11-23 16:18:58.000]: Info: 中文日志行\n', 'utf8'),
        ]),
      );
      const mixedTail = await readTail(mixed, 10);
      assert.equal(mixedTail.length, 2);
      assert.ok(mixedTail[0].endsWith('由于目标'));
      assert.ok(mixedTail[1].endsWith('中文日志行'));
      assert.ok(!mixedTail.join('').includes('\uFFFD'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await check('runCommand 不给子进程传 PowerShell 7 的 PSModulePath（DPAPI 解密回归点）', async () => {
    // 从 PowerShell 7 启动控制台时，继承的 PSModulePath 里带 ...\PowerShell\7\Modules；
    // Windows PowerShell 5.1 会选中那里的 Microsoft.PowerShell.Security 副本并加载失败，
    // 于是 ConvertTo-SecureString 变成 CommandNotFoundException，上线卡在 DPAPI 解密。
    const poisoned = { ...process.env, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules' };
    const result = await runCommand('cmd.exe', ['/d', '/s', '/c', 'if defined PSModulePath (echo SET) else (echo EMPTY)'], {
      env: poisoned,
      timeout: 8000,
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'EMPTY');
  });

  await check('托盘：Windows PowerShell 自检覆盖状态视图、图标与菜单', async () => {
    if (process.platform !== 'win32') return;
    const result = await runCommand(
      POWERSHELL,
      ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', TRAY_SCRIPT, '-SelfTest'],
      { timeout: 60000 },
    );
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /SELFTEST OK (\d+)\/\1/, result.stdout);
  });

  await check('事件文件超过 1MB 上限时滚动为 events.jsonl.1', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-events-'));
    try {
      const file = path.join(root, 'events.jsonl');
      const store = new EventStore({ file, maxBytes: 2048, maxMemory: 10 });
      await store.init();
      const padding = 'x'.repeat(180);
      for (let i = 0; i < 40; i += 1) {
        store.add({ source: 'smoke', level: 'info', message: `${i}-${padding}`, ts: new Date().toISOString() });
      }
      store.close();
      assert.ok(fs.existsSync(file));
      assert.ok(fs.existsSync(`${file}.1`));
      assert.ok(fs.statSync(file).size <= 2048 + 256);
      assert.equal(store.list(5).length, 5);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  await check('自动上线：设置关闭不排期 / 未登记跳过 / 成功 / 重试用尽 / 取消', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-auto-online-unit-'));
    const events = [];
    const runtime = {
      dryRun: false,
      settings: { autoOnline: false },
      paths: {
        deviceFile: path.join(root, 'device.json'),
        sunshineConf: path.join(root, 'sunshine.conf'),
      },
      events: { add: (event) => events.push(event.message) },
    };
    let calls = 0;
    const controller = {
      phase: 'idle',
      async start() {
        calls += 1;
        return { ok: true, phase: 'online' };
      },
    };
    try {
      // 1) 设置关闭：不排期，也不调用 controller。
      const off = new AutoOnline({ runtime, controller, delayMs: 0, retryMs: 0 });
      assert.equal(off.start(), false);
      await sleep(20);
      assert.equal(calls, 0);

      // 2) 真实模式缺设备身份：写一条跳过事件，不尝试上线。
      runtime.settings.autoOnline = true;
      const skipped = new AutoOnline({ runtime, controller, delayMs: 0, retryMs: 0 });
      assert.equal(skipped.start(), true);
      await sleep(20);
      assert.equal(calls, 0);
      assert.ok(events.some((message) => message.includes('已跳过')), '缺少跳过事件');

      // 3) 文件齐备：调用一次 controller.start 并记录完成。
      fs.writeFileSync(runtime.paths.deviceFile, '{}', 'utf8');
      fs.writeFileSync(runtime.paths.sunshineConf, 'port = 47989\n', 'utf8');
      const done = new AutoOnline({ runtime, controller, delayMs: 0, retryMs: 0 });
      done.start();
      await sleep(20);
      assert.equal(calls, 1);
      assert.ok(events.some((message) => message.includes('自动上线完成')), '缺少完成事件');

      // 4) 失败重试到上限后停在错误事件。
      let failing = 0;
      const failingController = {
        phase: 'error',
        async start() {
          failing += 1;
          throw new Error('服务不可达');
        },
      };
      const retry = new AutoOnline({ runtime, controller: failingController, delayMs: 0, retryMs: 0, attempts: 2 });
      retry.start();
      await sleep(60);
      assert.equal(failing, 2, '重试次数不等于上限');
      assert.ok(events.some((message) => message.includes('自动上线失败')), '缺少失败事件');

      // 5) 关闭设置/退出时取消等待中的尝试。
      const cancelled = new AutoOnline({ runtime, controller, delayMs: 30, retryMs: 0 });
      cancelled.start();
      cancelled.cancel('测试取消');
      await sleep(60);
      assert.equal(calls, 1, '取消后仍执行了上线');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

async function runServerChecks() {
  const setup = makeSetup();
  // 第二个实例刻意使用完全为空的状态目录，验证字段缺失时的容错。
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-empty-'));
  const emptyState = path.join(emptyRoot, 'state');
  const emptyData = path.join(emptyRoot, 'data');
  fs.mkdirSync(emptyState, { recursive: true });
  fs.mkdirSync(emptyData, { recursive: true });
  const port = await freePort();
  let port2 = await freePort();
  while (port2 === port) port2 = await freePort();
  let daemon = null;
  let daemon2 = null;
  let daemon3 = null;

  try {
    daemon = startDaemon([
      '--dry-run',
      '--port',
      String(port),
      '--state-dir',
      setup.state,
      '--data-dir',
      setup.data,
    ]);
    try {
      await waitForHealth(port);
    } catch (error) {
      throw new Error(`${error.message}\n守护进程输出：\n${daemon.output.slice(-2000)}`);
    }

    await check('GET /api/healthz 符合契约', async () => {
      const res = await request(port, 'GET', '/api/healthz');
      assert.equal(res.status, 200);
      assert.equal(res.json.status, 'ok');
      assert.equal(typeof res.json.version, 'string');
      assert.equal(typeof res.json.uptimeSec, 'number');
    });

    await check('GET /api/state 初始 idle 且字段齐全', async () => {
      const res = await request(port, 'GET', '/api/state');
      assert.equal(res.status, 200);
      const state = res.json;
      assert.equal(state.host.phase, 'idle');
      assert.equal(state.host.online, false);
      assert.equal(state.console.dryRun, true);
      assert.equal(typeof state.console.pid, 'number');
      assert.deepEqual(state.components.map((c) => c.id), ['sunshine', 'agent', 'guard']);
      assert.equal(state.session.active, false);
      assert.ok(Array.isArray(state.events));
      assert.ok(Array.isArray(state.display.monitors));
      assert.deepEqual(state.network.ports.tcp, [47984, 47989, 47990]);
      assert.ok(Array.isArray(state.network.lan));
      assert.equal(state.host.enrolled.deviceId, '25');
      assert.equal(state.host.service.url, 'https://example.test');
      assert.ok(!JSON.stringify(state).includes(FAKE_TOKEN), 'state 泄露了设备令牌');
      // 虚拟屏驱动管理块（dry-run 默认：已安装已启用 + 包已缓存）
      assert.ok(state.driver && typeof state.driver === 'object', '缺少 state.driver');
      assert.equal(state.driver.id, 'mttvdd');
      assert.equal(state.driver.version, '25.7.23');
      assert.equal(state.driver.state, 'installed-enabled');
      assert.equal(state.driver.installed, true);
      assert.equal(state.driver.device.instanceId, 'ROOT\\DISPLAY\\0001');
      assert.equal(state.driver.device.enabled, true);
      assert.equal(state.driver.ready, true);
      assert.equal(state.driver.package.verified, true);
      assert.equal(state.driver.nefcon.cached, true);
      assert.equal(state.driver.source.mode, 'auto');
      assert.ok(Array.isArray(state.driver.mirrors) && state.driver.mirrors.length >= 3);
      assert.equal(state.driver.operation.phase, 'idle');
      assert.equal(state.display.guardReady, true);
      assert.equal(state.components.find((c) => c.id === 'guard').state, 'ready');
    });

    await check('静态资源 / 返回 HTML（真实 dist 或提示页）', async () => {
      const res = await request(port, 'GET', '/');
      assert.equal(res.status, 200);
      assert.match(res.headers['content-type'] ?? '', /text\/html/);
      assert.ok(res.text.length > 0);
      // SPA fallback：前端路由（无扩展名路径）也返回 HTML。
      const spa = await request(port, 'GET', '/session');
      assert.equal(spa.status, 200);
      assert.match(spa.headers['content-type'] ?? '', /text\/html/);
    });

    await check('GET /api/logs 四个来源均可用', async () => {
      for (const source of ['sunshine', 'agent', 'guard', 'console']) {
        const res = await request(port, 'GET', `/api/logs?source=${source}&lines=10`);
        assert.equal(res.status, 200, `${source} 日志状态码`);
        assert.equal(res.json.source, source);
        assert.ok(Array.isArray(res.json.lines));
        assert.ok(res.json.lines.length <= 10);
      }
    });

    await check('GET /api/logs 参数校验（invalid_source / invalid_lines）', async () => {
      const badSource = await request(port, 'GET', '/api/logs?source=bogus');
      assert.equal(badSource.status, 400);
      assert.equal(badSource.json.error.code, 'invalid_source');
      for (const lines of ['0', '5000', 'abc']) {
        const bad = await request(port, 'GET', `/api/logs?source=agent&lines=${lines}`);
        assert.equal(bad.status, 400, `lines=${lines}`);
        assert.equal(bad.json.error.code, 'invalid_lines');
      }
    });

    await check('GET /api/settings 字段齐全且不含令牌', async () => {
      const res = await request(port, 'GET', '/api/settings');
      assert.equal(res.status, 200);
      for (const key of ['serverUrl', 'deviceName', 'port', 'binDir', 'consolePort', 'autoStart', 'autoOnline', 'audioTakeover', 'driverSource', 'driverMirror']) {
        assert.ok(Object.hasOwn(res.json, key), `缺少字段 ${key}`);
      }
      assert.equal(res.json.autoOnline, false);
      assert.equal(res.json.audioTakeover, true);
      assert.ok(!JSON.stringify(res.json).includes(FAKE_TOKEN));
      // 启动时把默认策略写入状态目录，Sunshine 每次新串流读取。
      const policyFile = path.join(setup.state, 'host-audio');
      assert.ok(fs.existsSync(policyFile), 'host-audio 策略文件未写入');
      assert.equal(fs.readFileSync(policyFile, 'utf8'), '1\n');
    });

    await check('PUT /api/settings 校验非法值', async () => {
      const cases = [
        [{ serverUrl: 'http://example.test' }, 'invalid_server_url'],
        [{ serverUrl: 'https://user:pass@example.test' }, 'invalid_server_url'],
        [{ serverUrl: 'https://example.test/?x=1' }, 'invalid_server_url'],
        [{ port: 100 }, 'invalid_port'],
        [{ port: 80 }, 'invalid_port'],
        [{ port: 70000 }, 'invalid_port'],
        [{ binDir: 'C:\\definitely-not-exists-poca' }, 'invalid_bin_dir'],
        [{ binDir: 'relative/path' }, 'invalid_bin_dir'],
        [{ consolePort: 80 }, 'invalid_console_port'],
        [{ autoStart: 'yes' }, 'invalid_auto_start'],
        [{ autoOnline: 'yes' }, 'invalid_auto_online'],
        [{ autoOnline: 1 }, 'invalid_auto_online'],
        [{ audioTakeover: 'yes' }, 'invalid_audio_takeover'],
        [{ audioTakeover: 1 }, 'invalid_audio_takeover'],
        [{ deviceName: '' }, 'invalid_device_name'],
        [{ driverSource: 'torrent' }, 'invalid_driver_source'],
        [{ driverMirror: 'ftp://mirror.invalid/' }, 'invalid_driver_mirror'],
        [{ driverMirror: 'https://user:pass@mirror.invalid/' }, 'invalid_driver_mirror'],
      ];
      for (const [body, code] of cases) {
        const res = await request(port, 'PUT', '/api/settings', { body });
        assert.equal(res.status, 400, `PUT ${JSON.stringify(body)}`);
        assert.equal(res.json.error.code, code, `PUT ${JSON.stringify(body)}`);
      }
    });

    await check('PUT /api/settings 保存合法值并持久化', async () => {
      const body = { deviceName: 'SMOKE-HOST', autoStart: true, autoOnline: true };
      if (fs.existsSync(path.join(REAL_BIN_DIR, 'sunshine.exe'))) body.binDir = REAL_BIN_DIR;
      const res = await request(port, 'PUT', '/api/settings', { body });
      assert.equal(res.status, 200);
      assert.equal(res.json.deviceName, 'SMOKE-HOST');
      assert.equal(res.json.autoStart, true);
      assert.equal(res.json.autoOnline, true);
      const again = await request(port, 'GET', '/api/settings');
      assert.equal(again.json.deviceName, 'SMOKE-HOST');
      assert.equal(again.json.autoOnline, true);
      const file = path.join(setup.data, 'console.json');
      assert.ok(fs.existsSync(file), 'console.json 未写入');
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(saved.deviceName, 'SMOKE-HOST');
      assert.equal(saved.autoOnline, true);
      const state = await request(port, 'GET', '/api/state');
      assert.equal(state.json.host.name, 'SMOKE-HOST');
      // 恢复关闭，避免影响后续用例（本 daemon 已启动，不会再自动上线）。
      await request(port, 'PUT', '/api/settings', { body: { autoOnline: false } });
    });

    await check('PUT /api/settings 音频接管切换写入策略文件', async () => {
      const policyFile = path.join(setup.state, 'host-audio');
      const off = await request(port, 'PUT', '/api/settings', { body: { audioTakeover: false } });
      assert.equal(off.status, 200);
      assert.equal(off.json.audioTakeover, false);
      assert.equal(fs.readFileSync(policyFile, 'utf8'), '0\n');
      const again = await request(port, 'GET', '/api/settings');
      assert.equal(again.json.audioTakeover, false);
      // 恢复默认值，避免影响后续用例。
      const on = await request(port, 'PUT', '/api/settings', { body: { audioTakeover: true } });
      assert.equal(on.status, 200);
      assert.equal(on.json.audioTakeover, true);
      assert.equal(fs.readFileSync(policyFile, 'utf8'), '1\n');
    });

    await check('GET /api/driver 返回驱动契约快照', async () => {
      const res = await request(port, 'GET', '/api/driver');
      assert.equal(res.status, 200);
      const driver = res.json.driver;
      for (const key of [
        'id',
        'name',
        'project',
        'license',
        'version',
        'installed',
        'installedVersion',
        'updateAvailable',
        'state',
        'device',
        'ready',
        'readyDetail',
        'package',
        'nefcon',
        'source',
        'mirrors',
        'otherVirtualAdapters',
        'operation',
      ]) {
        assert.ok(Object.hasOwn(driver, key), `driver 缺字段 ${key}`);
      }
      assert.equal(driver.platform.supported, true);
      assert.equal(driver.otherVirtualAdapters[0].provider, 'GameViewer');
    });

    await check('POST /api/driver/simulate 切换状态并同步 guard 视图', async () => {
      const sim = await request(port, 'POST', '/api/driver/simulate', { body: { state: 'installed-disabled' } });
      assert.equal(sim.status, 200);
      assert.equal(sim.json.driver.state, 'installed-disabled');
      assert.equal(sim.json.driver.ready, false);
      const state = await request(port, 'GET', '/api/state');
      assert.equal(state.json.display.guardReady, false);
      assert.equal(state.json.components.find((c) => c.id === 'guard').state, 'not-ready');
      const bad = await request(port, 'POST', '/api/driver/simulate', { body: { state: 'bogus' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.error.code, 'invalid_state');
    });

    await check('驱动启用/禁用状态机 + 并发操作 409', async () => {
      await request(port, 'POST', '/api/driver/simulate', { body: { state: 'installed-disabled' } });
      const enable = await request(port, 'POST', '/api/driver/enable', { body: {} });
      assert.equal(enable.status, 200);
      assert.equal(enable.json.operation.phase, 'waiting-elevation');
      const busy = await request(port, 'POST', '/api/driver/disable', { body: {} });
      assert.equal(busy.status, 409);
      assert.equal(busy.json.error.code, 'driver_busy');
      const done = await waitForDriver(
        port,
        (driver) => driver.operation.phase === 'succeeded' && driver.state === 'installed-enabled',
      );
      assert.equal(done.operation.progress, 100);
      const again = await request(port, 'POST', '/api/driver/enable', { body: {} });
      assert.equal(again.status, 409);
      assert.equal(again.json.error.code, 'already_enabled');
      const disable = await request(port, 'POST', '/api/driver/disable', { body: {} });
      assert.equal(disable.status, 200);
      await waitForDriver(port, (driver) => driver.operation.phase === 'succeeded' && driver.state === 'installed-disabled');
      const again2 = await request(port, 'POST', '/api/driver/disable', { body: {} });
      assert.equal(again2.status, 409);
      assert.equal(again2.json.error.code, 'already_disabled');
    });

    await check('驱动下载：缓存复用、force 中间进度、非法 source 拒绝', async () => {
      await request(port, 'POST', '/api/driver/simulate', { body: { state: 'installed-enabled' } });
      const cached = await request(port, 'POST', '/api/driver/download', { body: {} });
      assert.equal(cached.status, 200);
      assert.equal(cached.json.cached, true);
      const forced = await request(port, 'POST', '/api/driver/download', { body: { force: true } });
      assert.equal(forced.status, 200);
      assert.equal(forced.json.operation.kind, 'download');
      await sleep(300);
      const mid = await request(port, 'GET', '/api/state');
      const progress = mid.json.driver.operation.progress;
      assert.ok(Number.isInteger(progress) && progress >= 0 && progress < 100, `进度中间值 ${progress}`);
      assert.equal(mid.json.driver.operation.asset, 'driver');
      await waitForDriver(port, (driver) => driver.operation.phase === 'succeeded');
      const bad = await request(port, 'POST', '/api/driver/download', { body: { source: 'nope' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.json.error.code, 'invalid_source');
      const badMirror = await request(port, 'POST', '/api/driver/download', { body: { source: 'mirror:unknown-mirror' } });
      assert.equal(badMirror.status, 400);
      assert.equal(badMirror.json.error.code, 'invalid_source');
    });

    await check('驱动安装：未安装→下载→安装→已启用；重复安装 409', async () => {
      await request(port, 'POST', '/api/driver/simulate', { body: { state: 'not-installed', package: 'absent' } });
      const state0 = await request(port, 'GET', '/api/state');
      assert.equal(state0.json.driver.state, 'not-installed');
      assert.equal(state0.json.driver.package, null);
      const installed = await request(port, 'POST', '/api/driver/install', { body: {} });
      assert.equal(installed.status, 200);
      assert.equal(installed.json.operation.kind, 'install');
      const mid = await request(port, 'GET', '/api/state');
      assert.ok(['running', 'waiting-elevation'].includes(mid.json.driver.operation.phase));
      const done = await waitForDriver(
        port,
        (driver) => driver.operation.phase === 'succeeded' && driver.state === 'installed-enabled',
        12000,
      );
      assert.ok(done.package?.verified, '安装后应有已校验缓存包');
      const again = await request(port, 'POST', '/api/driver/install', { body: {} });
      assert.equal(again.status, 409);
      assert.equal(again.json.error.code, 'already_installed');
    });

    await check('驱动动作要求被控端离线（host_online 409）+ 驱动操作中拒绝上线', async () => {
      const disable = await request(port, 'POST', '/api/driver/disable', { body: {} });
      assert.equal(disable.status, 200);
      const blockedStart = await request(port, 'POST', '/api/host/start', { body: {} });
      assert.equal(blockedStart.status, 409);
      assert.equal(blockedStart.json.error.code, 'driver_busy');
      await waitForDriver(
        port,
        (driver) => driver.operation.phase === 'succeeded' && driver.state === 'installed-disabled',
      );
      const enable = await request(port, 'POST', '/api/driver/enable', { body: {} });
      assert.equal(enable.status, 200);
      await waitForDriver(
        port,
        (driver) => driver.operation.phase === 'succeeded' && driver.state === 'installed-enabled',
      );
      await request(port, 'POST', '/api/host/start', { body: {} });
      await waitForState(port, (state) => state.host.phase === 'online', 8000);
      const blocked = await request(port, 'POST', '/api/driver/disable', { body: {} });
      assert.equal(blocked.status, 409);
      assert.equal(blocked.json.error.code, 'host_online');
      await request(port, 'POST', '/api/host/stop', { body: {} });
      await waitForState(port, (state) => state.host.phase === 'idle', 8000);
    });

    await check('驱动下载源设置持久化（driverSource / driverMirror）', async () => {
      const res = await request(port, 'PUT', '/api/settings', {
        body: { driverSource: 'mirror', driverMirror: 'https://ghproxy.net/' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.driverSource, 'mirror');
      assert.equal(res.json.driverMirror, 'https://ghproxy.net/');
      const saved = JSON.parse(fs.readFileSync(path.join(setup.data, 'console.json'), 'utf8'));
      assert.equal(saved.driverSource, 'mirror');
      assert.equal(saved.driverMirror, 'https://ghproxy.net/');
      const state = await request(port, 'GET', '/api/state');
      assert.equal(state.json.driver.source.mode, 'mirror');
      assert.equal(state.json.driver.source.customMirror, 'https://ghproxy.net/');
      assert.equal(state.json.driver.source.effectiveMirror, 'ghproxy.net');
      const reset = await request(port, 'PUT', '/api/settings', { body: { driverSource: 'auto', driverMirror: null } });
      assert.equal(reset.status, 200);
      assert.equal(reset.json.driverMirror, null);
    });

    await check('动作接口 Origin / Sec-Fetch-Site 校验', async () => {
      const evil = await request(port, 'POST', '/api/guard/probe', {
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(evil.status, 403);
      assert.equal(evil.json.error.code, 'forbidden_origin');
      const crossSite = await request(port, 'POST', '/api/guard/probe', {
        headers: { 'sec-fetch-site': 'cross-site' },
      });
      assert.equal(crossSite.status, 403);
      const allowed = await request(port, 'POST', '/api/guard/probe', {
        headers: { origin: `http://127.0.0.1:${port}` },
      });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.json.ready, true);
    });

    let startPromise = null;
    await check('POST /api/host/start -> 2s 内 online、会话与码率就绪', async () => {
      startPromise = request(port, 'POST', '/api/host/start');
      await sleep(300);
      const during = await request(port, 'GET', '/api/state');
      assert.ok(['starting', 'online'].includes(during.json.host.phase), `过渡阶段状态 ${during.json.host.phase}`);
      const res = await startPromise;
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.phase, 'online');
      const state = await waitForState(port, (item) => item.host.phase === 'online', 2000);
      assert.equal(state.host.online, true);
      const byId = Object.fromEntries(state.components.map((c) => [c.id, c]));
      assert.equal(byId.sunshine.state, 'running');
      assert.equal(byId.agent.state, 'running');
      assert.equal(byId.guard.state, 'ready');
      assert.equal(state.session.active, true);
      assert.equal(state.session.id, 87);
      assert.equal(typeof state.session.id, 'number');
      assert.equal(state.session.path, 'p2p-direct');
      assert.equal(typeof state.session.metrics.bitrateKbps, 'number');
      assert.equal(typeof state.session.metrics.fps, 'number');
      assert.ok(state.session.expiresAt, '会话票据过期时间缺失');
      assert.ok(state.network.listening.tcp.length > 0);
      assert.ok(state.events.length > 0);
      assert.ok(!JSON.stringify(state).includes(FAKE_TOKEN));
    });

    await check('托盘：-Probe 从在线状态生成速览（会话/路径/延迟）', async () => {
      if (process.platform !== 'win32') return;
      const result = await runCommand(
        POWERSHELL,
        ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', TRAY_SCRIPT, '-Probe', '-Port', String(port), '-DataDir', setup.data],
        { timeout: 20000 },
      );
      assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
      const probe = JSON.parse(result.stdout.trim());
      assert.equal(probe.ok, true);
      assert.equal(probe.port, port);
      assert.equal(probe.tone, 'ok');
      assert.equal(probe.phase, '在线');
      assert.ok(probe.tooltip.length <= 63, probe.tooltip);
      assert.equal(probe.lines.length, 6);
      assert.match(probe.lines[2], /#87/);
      assert.match(probe.lines[2], /直连/);
      assert.match(probe.lines[3], /ms/);
    });

    await check('dry-run 会话 metrics 序列持续采样', async () => {
      await sleep(1200);
      const state = await request(port, 'GET', '/api/state');
      assert.ok(state.json.session.metricsHistory.length >= 1);
      const sample = state.json.session.metricsHistory.at(-1);
      assert.equal(typeof sample.bitrateKbps, 'number');
      assert.equal(typeof sample.rttMs, 'number');
      assert.equal(sample.fps, 60);
    });

    await check('SSE /api/events 推送整包 state', async () => {
      const { headers, state } = await readSse(port);
      assert.match(headers['content-type'] ?? '', /text\/event-stream/);
      assert.equal(state.host.phase, 'online');
      assert.equal(state.console.dryRun, true);
      assert.deepEqual(state.components.map((c) => c.id), ['sunshine', 'agent', 'guard']);
    });

    await check('重复 start 返回 409 host_busy', async () => {
      const res = await request(port, 'POST', '/api/host/start');
      assert.equal(res.status, 409);
      assert.equal(res.json.error.code, 'host_busy');
    });

    await check('POST /api/display/mode 三种模式可用且非法值被拒', async () => {
      for (const mode of ['physical', 'virtual', 'privacy']) {
        const res = await request(port, 'POST', '/api/display/mode', { body: { mode } });
        assert.equal(res.status, 200);
        assert.equal(res.json.mode, mode);
      }
      const state = await request(port, 'GET', '/api/state');
      assert.equal(state.json.display.mode, 'privacy');
      assert.ok(state.json.display.monitors.some((m) => m.virtual));
      const invalid = await request(port, 'POST', '/api/display/mode', { body: { mode: 'weird' } });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.json.error.code, 'invalid_mode');
    });

    await check('POST /api/host/start 支持 displayMode（dry-run）', async () => {
      const stop = await request(port, 'POST', '/api/host/stop');
      assert.equal(stop.status, 200);
      const start = await request(port, 'POST', '/api/host/start', { body: { displayMode: 'virtual' } });
      assert.equal(start.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const state = await request(port, 'GET', '/api/state');
      assert.equal(state.json.display.mode, 'virtual');
      assert.ok(state.json.display.monitors.some((m) => m.virtual));
      const stopAgain = await request(port, 'POST', '/api/host/stop');
      assert.equal(stopAgain.status, 200);
      const invalid = await request(port, 'POST', '/api/host/start', { body: { displayMode: 'weird' } });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.json.error.code, 'invalid_mode');
      // 后续检查依赖在线状态：按物理模式重新上线。
      await request(port, 'POST', '/api/host/start', { body: { displayMode: 'physical' } });
      await new Promise((resolve) => setTimeout(resolve, 1500));
    });

    await check('GET /api/account 未登记；POST /api/account/enroll（dry-run）可用', async () => {
      const before = await request(port, 'GET', '/api/account');
      assert.equal(before.status, 200);
      assert.equal(before.json.enrolled, false);
      assert.equal(before.json.device, null);
      const bad = await request(port, 'POST', '/api/account/enroll', {
        body: { serviceUrl: 'https://example.com' },
      });
      assert.equal(bad.status, 400);
      const ok = await request(port, 'POST', '/api/account/enroll', {
        body: { serviceUrl: 'https://example.com', account: 'demo', password: 'secret', deviceName: 'demo-host' },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.ok, true);
      const after = await request(port, 'GET', '/api/account');
      assert.equal(after.json.enrolled, true);
      assert.equal(after.json.device.name, 'demo-host');
      assert.equal(after.json.device.service, 'https://example.com');
    });

    await check('PUT /api/settings autoStart 在 dry-run 不写注册表', async () => {
      const put = await request(port, 'PUT', '/api/settings', { body: { autoStart: true } });
      assert.equal(put.status, 200);
      assert.equal(put.json.autoStart, true);
      assert.equal(put.json.autoStartActive, false);
      const get = await request(port, 'GET', '/api/settings');
      assert.equal(get.json.autoStartActive, false);
      await request(port, 'PUT', '/api/settings', { body: { autoStart: false } });
    });

    await check('POST /api/service/check 与 /api/guard/probe 可用', async () => {
      const service = await request(port, 'POST', '/api/service/check');
      assert.equal(service.status, 200);
      assert.equal(service.json.ok, true);
      assert.equal(service.json.reachable, true);
      assert.equal(typeof service.json.version, 'string');
      const guard = await request(port, 'POST', '/api/guard/probe');
      assert.equal(guard.status, 200);
      assert.equal(guard.json.ok, true);
      assert.equal(guard.json.ready, true);
      assert.equal(typeof guard.json.detail, 'string');
    });

    await check('POST /api/session/disconnect 结束会话但保持 online', async () => {
      const res = await request(port, 'POST', '/api/session/disconnect');
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      const state = await request(port, 'GET', '/api/state');
      assert.equal(state.json.session.active, false);
      assert.equal(state.json.host.phase, 'online');
    });

    await check('POST /api/host/stop -> 2s 内 idle，重复 stop 幂等', async () => {
      const first = await request(port, 'POST', '/api/host/stop');
      assert.equal(first.status, 200);
      assert.equal(first.json.phase, 'idle');
      const state = await waitForState(port, (item) => item.host.phase === 'idle', 2000);
      assert.equal(state.session.active, false);
      const byId = Object.fromEntries(state.components.map((c) => [c.id, c]));
      assert.equal(byId.sunshine.state, 'stopped');
      assert.equal(byId.agent.state, 'stopped');
      const second = await request(port, 'POST', '/api/host/stop');
      assert.equal(second.status, 200);
      assert.equal(second.json.phase, 'idle');
    });

    await check('未知 API 路径 404 / 错误方法 405', async () => {
      const unknown = await request(port, 'GET', '/api/nope');
      assert.equal(unknown.status, 404);
      assert.equal(unknown.json.error.code, 'not_found');
      const wrongMethod = await request(port, 'GET', '/api/host/start');
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.json.error.code, 'method_not_allowed');
    });

    await check('事件写入 events.jsonl 且不含令牌', () => {
      const file = path.join(setup.data, 'events.jsonl');
      assert.ok(fs.existsSync(file), '缺少 events.jsonl');
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
      assert.ok(lines.length > 0);
      for (const line of lines) {
        const event = JSON.parse(line);
        assert.equal(typeof event.ts, 'string');
        assert.equal(typeof event.message, 'string');
      }
      assert.ok(!fs.readFileSync(file, 'utf8').includes(FAKE_TOKEN));
    });

    await check('空状态目录下 /api/state 仍返回 200（容错）', async () => {
      daemon2 = startDaemon([
        '--dry-run',
        '--dev',
        '--port',
        String(port2),
        '--state-dir',
        emptyState,
        '--data-dir',
        emptyData,
      ]);
      await waitForHealth(port2);
      const state = await request(port2, 'GET', '/api/state');
      assert.equal(state.status, 200);
      assert.equal(state.json.host.phase, 'idle');
      assert.equal(state.json.components.length, 3);
      assert.equal(state.json.host.enrolled, null);

      // --dev：CORS 允许 Vite 5173；其它来源在预检阶段直接 403。
      const cors = await request(port2, 'GET', '/api/state', {
        headers: { origin: 'http://127.0.0.1:5173' },
      });
      assert.equal(cors.headers['access-control-allow-origin'], 'http://127.0.0.1:5173');
      const preflight = await request(port2, 'OPTIONS', '/api/host/start', {
        headers: { origin: 'http://127.0.0.1:5173', 'access-control-request-method': 'POST' },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers['access-control-allow-origin'], 'http://127.0.0.1:5173');
      const badPreflight = await request(port2, 'OPTIONS', '/api/host/start', {
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(badPreflight.status, 403);
    });

    await check('POST /api/console/quit 优雅退出（托盘退出程序复用同一路径）', async () => {
      const get = await request(port2, 'GET', '/api/console/quit');
      assert.equal(get.status, 405);
      assert.equal(get.json.error.code, 'method_not_allowed');
      const evil = await request(port2, 'POST', '/api/console/quit', {
        headers: { origin: 'http://evil.example' },
      });
      assert.equal(evil.status, 403);
      assert.equal(evil.json.error.code, 'forbidden_origin');

      const res = await request(port2, 'POST', '/api/console/quit');
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      const exitCode = await waitForExit(daemon2, 10000);
      assert.equal(exitCode, 0, `daemon 未正常退出：${exitCode}`);
      await assert.rejects(request(port2, 'GET', '/api/healthz'), '退出后 healthz 仍可访问');
    });

    await check('控制台端口被占用时第二个实例退出（单实例）', async () => {
      daemon3 = startDaemon([
        '--dry-run',
        '--port',
        String(port),
        '--state-dir',
        setup.state,
        '--data-dir',
        setup.data,
      ]);
      const exitCode = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve('timeout'), 6000);
        daemon3.once('exit', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });
      assert.notEqual(exitCode, 'timeout', '第二个实例未退出');
      assert.notEqual(exitCode, 0, '第二个实例不应以 0 退出');
      assert.match(daemon3.output, /占用|EADDRINUSE/);
    });

    // 保持 startPromise 引用，避免 lint 误报未使用。
    await startPromise?.catch(() => {});
  } finally {
    await stopDaemon(daemon);
    await stopDaemon(daemon2);
    await stopDaemon(daemon3);
    for (const dir of [setup.root, emptyRoot]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 临时目录清理失败不影响结果 */
      }
    }
  }
}

/* ---------------- 服务端管理（管理员）整链验收 ---------------- */

/**
 * 本地 mock 账号服务：只实现控制台消费的管理 API 子集（PocaServer api.go 的契约），
 * 用来在隔离端口验证登录/转发/错误映射/权限矩阵，不连接真实线上服务。
 */
// 启动后自动上线（开机自启场景）：daemon 起来后按 autoOnline 自动进入 online。
async function runAutoOnlineChecks() {
  await check('启动后自动上线：autoOnline 开启时 daemon 就绪后自动上线（dry-run）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-auto-online-'));
    const state = path.join(root, 'state');
    const data = path.join(root, 'data');
    fs.mkdirSync(state, { recursive: true });
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(
      path.join(data, 'console.json'),
      JSON.stringify({ serverUrl: 'https://account.example.com', autoOnline: true }),
      'utf8',
    );
    const autoPort = await freePort();
    let child = null;
    try {
      child = startDaemon(
        ['--dry-run', '--port', String(autoPort), '--state-dir', state, '--data-dir', data],
        // 自测加速：默认 4s 等待 + 20s 重试对 smoke 太慢。
        { POCA_CONSOLE_AUTO_ONLINE_DELAY_MS: '120', POCA_CONSOLE_AUTO_ONLINE_RETRY_MS: '120' },
      );
      await waitForHealth(autoPort);
      const settings = await request(autoPort, 'GET', '/api/settings');
      assert.equal(settings.json.autoOnline, true);
      const stateView = await waitForState(autoPort, (value) => value.host?.phase === 'online', 8000);
      assert.equal(stateView.host.phase, 'online');
      const logs = await request(autoPort, 'GET', '/api/logs?source=console&lines=80');
      const texts = logs.json.lines.map((line) => line.text).join('\n');
      assert.match(texts, /自动上线/, '缺少自动上线事件');
      assert.match(texts, /自动上线完成/);
    } finally {
      await stopDaemon(child);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await check('启动后自动上线：关闭时保持 idle，等待中关闭开关会取消', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-auto-online-off-'));
    const state = path.join(root, 'state');
    const data = path.join(root, 'data');
    fs.mkdirSync(state, { recursive: true });
    fs.mkdirSync(data, { recursive: true });
    const offPort = await freePort();
    const cancelPort = await freePort();
    let offChild = null;
    let cancelChild = null;
    try {
      // 1) autoOnline 关闭：daemon 启动后保持离线。
      fs.writeFileSync(
        path.join(data, 'console.json'),
        JSON.stringify({ serverUrl: 'https://account.example.com', autoOnline: false }),
        'utf8',
      );
      offChild = startDaemon(
        ['--dry-run', '--port', String(offPort), '--state-dir', state, '--data-dir', data],
        { POCA_CONSOLE_AUTO_ONLINE_DELAY_MS: '60' },
      );
      await waitForHealth(offPort);
      await sleep(500);
      const idle = await request(offPort, 'GET', '/api/state');
      assert.equal(idle.json.host.phase, 'idle');
      await stopDaemon(offChild);
      offChild = null;

      // 2) 等待中关掉 autoOnline：这次尝试必须被撤销（否则用户关了开关仍会自动上线）。
      fs.writeFileSync(
        path.join(data, 'console.json'),
        JSON.stringify({ serverUrl: 'https://account.example.com', autoOnline: true }),
        'utf8',
      );
      cancelChild = startDaemon(
        ['--dry-run', '--port', String(cancelPort), '--state-dir', state, '--data-dir', data],
        { POCA_CONSOLE_AUTO_ONLINE_DELAY_MS: '2500' },
      );
      await waitForHealth(cancelPort);
      const put = await request(cancelPort, 'PUT', '/api/settings', { body: { autoOnline: false } });
      assert.equal(put.status, 200);
      assert.equal(put.json.autoOnline, false);
      await sleep(3200);
      const stillIdle = await request(cancelPort, 'GET', '/api/state');
      assert.equal(stillIdle.json.host.phase, 'idle', '关闭开关后仍然自动上线');
      const logs = await request(cancelPort, 'GET', '/api/logs?source=console&lines=80');
      assert.match(logs.json.lines.map((line) => line.text).join('\n'), /已取消自动上线|自动上线已关闭/);
    } finally {
      await stopDaemon(offChild);
      await stopDaemon(cancelChild);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

function startMockAdminServer() {
  const now = Math.floor(Date.now() / 1000);
  const state = {
    users: [
      { id: 1, name: 'smoke-admin', role: 'admin', group_id: null, disabled: false, created_at: now - 9000 },
      { id: 2, name: 'smoke-member', role: 'member', group_id: 1, disabled: false, created_at: now - 8000 },
      { id: 3, name: 'smoke-disabled', role: 'member', group_id: null, disabled: true, created_at: now - 7000 },
    ],
    groups: [
      { id: 1, name: '开发组', parent_id: null, user_count: 1 },
      { id: 2, name: '运维组', parent_id: null, user_count: 0 },
    ],
    devices: [
      { id: 11, owner_user_id: 1, name: 'DESKTOP-PENDING', platform: 'windows', agent_version: '0.2.3', last_seen_at: 0, approved: false, created_at: now - 6000 },
      { id: 12, owner_user_id: 1, name: 'DESKTOP-ONLINE', platform: 'windows', agent_version: '0.2.3', last_seen_at: now - 30, approved: true, created_at: now - 5000 },
      { id: 13, owner_user_id: 2, name: 'PHONE-REVOKED', platform: 'android', agent_version: '0.2.3', last_seen_at: 0, approved: false, created_at: now - 4000 },
    ],
    overrides: new Map(),
    audit: [
      { id: 1, ts: now - 3000, actor_user_id: 1, actor_name: 'smoke-admin', action: 'login', target: 'smoke-admin', detail: null },
      { id: 2, ts: now - 2500, actor_user_id: 1, actor_name: 'smoke-admin', action: 'user.create', target: 'smoke-member', detail: { role: 'member' } },
      { id: 3, ts: now - 2000, actor_user_id: 1, actor_name: 'smoke-admin', action: 'device.approve', target: 'id=12', detail: null },
      { id: 4, ts: now - 1500, actor_user_id: 1, actor_name: 'smoke-admin', action: 'cap.set', target: 'user=2 input_touch', detail: { allow: false } },
      { id: 5, ts: now - 1000, actor_user_id: 0, actor_name: '', action: 'bootstrap.admin', target: 'smoke-admin', detail: null },
    ],
    sessions: [
      {
        id: 91,
        user_id: 2,
        user_name: 'smoke-member',
        client_device_id: 13,
        host_device_id: 12,
        scope: { capture_desktop: true, input_touch: false, use_turn_relay: true },
        expires_at: now + 600,
        created_at: now - 60,
        ended_at: null,
        end_reason: '',
      },
      {
        id: 92,
        user_id: 1,
        user_name: 'smoke-admin',
        client_device_id: null,
        host_device_id: 11,
        scope: { capture_desktop: true },
        expires_at: now + 300,
        created_at: now - 30,
        ended_at: null,
        end_reason: '',
      },
    ],
    nextUserId: 4,
    nextGroupId: 3,
    revoked: false,
    forceForbidden: false,
  };

  const countAdmins = () => state.users.filter((user) => user.role === 'admin' && !user.disabled).length;
  const publicUser = (user) => ({
    id: user.id,
    name: user.name,
    role: user.role,
    group_id: user.group_id,
    group_name: state.groups.find((group) => group.id === user.group_id)?.name ?? '',
    disabled: user.disabled,
    created_at: user.created_at,
  });
  const publicDevice = (device) => ({
    id: device.id,
    owner_user_id: device.owner_user_id,
    owner_name: state.users.find((user) => user.id === device.owner_user_id)?.name ?? '',
    name: device.name,
    platform: device.platform,
    agent_version: device.agent_version,
    capabilities: {},
    candidates: [],
    last_seen_at: device.last_seen_at,
    approved: device.approved,
    created_at: device.created_at,
    online: device.id === 12,
  });
  const subjectExists = (kind, id) =>
    kind === 'user'
      ? state.users.some((user) => user.id === id)
      : kind === 'group'
        ? state.groups.some((group) => group.id === id)
        : state.devices.some((device) => device.id === id);

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body = null;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const send = (status, payload) => {
        const text = JSON.stringify(payload);
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(text),
        });
        res.end(text);
      };
      const actorOf = () => {
        if (state.revoked) return null;
        const header = String(req.headers.authorization ?? '');
        const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
        if (!token) return null;
        if (token === MOCK_ADMIN_TOKEN) {
          const user = state.users.find((item) => item.id === 1);
          if (!user || user.disabled) return null;
          return state.forceForbidden ? { ...user, role: 'member' } : user;
        }
        if (token === MOCK_MEMBER_TOKEN) {
          const user = state.users.find((item) => item.id === 2);
          return user && !user.disabled ? user : null;
        }
        return null;
      };
      const requireActor = () => {
        const actor = actorOf();
        if (!actor) {
          send(401, { error: 'unauthorized' });
          return null;
        }
        return actor;
      };
      const requireAdmin = () => {
        const actor = requireActor();
        if (!actor) return null;
        if (actor.role !== 'admin' || actor.disabled) {
          send(403, { error: 'admin only' });
          return null;
        }
        return actor;
      };

      // ---- auth ----
      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        let token = null;
        if (body?.name === 'smoke-admin' && body?.password === MOCK_ADMIN_PASSWORD) token = MOCK_ADMIN_TOKEN;
        if (body?.name === 'smoke-member' && body?.password === MOCK_MEMBER_PASSWORD) token = MOCK_MEMBER_TOKEN;
        if (!token) return send(401, { error: 'invalid credentials' });
        return send(200, {
          token,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: token === MOCK_ADMIN_TOKEN ? 1 : 2, name: body.name, role: token === MOCK_ADMIN_TOKEN ? 'admin' : 'member', group_id: token === MOCK_ADMIN_TOKEN ? null : 1 },
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/me') {
        const actor = requireActor();
        if (!actor) return;
        return send(200, publicUser(actor));
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
        if (!requireActor()) return;
        return send(200, { status: 'ok' });
      }

      // ---- users ----
      if (url.pathname === '/api/users' && req.method === 'GET') {
        if (!requireAdmin()) return;
        return send(200, state.users.map(publicUser));
      }
      if (url.pathname === '/api/users' && req.method === 'POST') {
        if (!requireAdmin()) return;
        const name = typeof body?.name === 'string' ? body.name.trim() : '';
        const password = typeof body?.password === 'string' ? body.password : '';
        const role = body?.role ?? 'member';
        if (!name || !password) return send(400, { error: 'name and password required' });
        if (role !== 'member' && role !== 'admin') return send(400, { error: 'role must be member|admin' });
        if (state.users.some((user) => user.name === name)) return send(409, { error: 'user exists or db error' });
        if (body?.group_id != null && !state.groups.some((group) => group.id === body.group_id)) {
          return send(400, { error: 'group not found' });
        }
        const created = { id: state.nextUserId++, name, role, group_id: body?.group_id ?? null, disabled: false, created_at: Math.floor(Date.now() / 1000) };
        state.users.push(created);
        return send(201, { id: created.id, name: created.name, role: created.role });
      }
      let match = /^\/api\/users\/(\d+)$/.exec(url.pathname);
      if (match) {
        const id = Number(match[1]);
        if (req.method === 'DELETE') {
          const actor = requireAdmin();
          if (!actor) return;
          const target = state.users.find((user) => user.id === id);
          if (!target) return send(404, { error: 'user not found' });
          if (id === actor.id) return send(400, { error: 'cannot delete yourself' });
          if (target.role === 'admin' && countAdmins() < 2) return send(409, { error: 'cannot delete the last admin' });
          state.users = state.users.filter((user) => user.id !== id);
          return send(200, { status: 'ok' });
        }
        if (req.method === 'PATCH') {
          if (!requireAdmin()) return;
          const target = state.users.find((user) => user.id === id);
          if (!target) return send(404, { error: 'user not found' });
          if (body?.role != null && body.role !== 'member' && body.role !== 'admin') {
            return send(400, { error: 'role must be member|admin' });
          }
          const demotesAdmin =
            target.role === 'admin' &&
            ((body?.role != null && body.role !== 'admin') || body?.disabled === true);
          if (demotesAdmin && countAdmins() < 2) return send(409, { error: 'cannot demote/disable the last admin' });
          if (body?.role != null) target.role = body.role;
          if (body && Object.hasOwn(body, 'group_id')) target.group_id = body.group_id;
          if (body && Object.hasOwn(body, 'disabled')) target.disabled = Boolean(body.disabled);
          return send(200, { status: 'ok' });
        }
      }

      // ---- groups ----
      if (url.pathname === '/api/groups' && req.method === 'GET') {
        if (!requireActor()) return;
        return send(200, state.groups);
      }
      if (url.pathname === '/api/groups' && req.method === 'POST') {
        if (!requireAdmin()) return;
        const name = typeof body?.name === 'string' ? body.name.trim() : '';
        if (!name) return send(400, { error: 'name required' });
        if (state.groups.some((group) => group.name === name)) return send(409, { error: 'group exists or db error' });
        const created = { id: state.nextGroupId++, name, parent_id: body?.parent_id ?? null, user_count: 0 };
        state.groups.push(created);
        return send(201, { id: created.id, name: created.name });
      }
      match = /^\/api\/groups\/(\d+)$/.exec(url.pathname);
      if (match) {
        const id = Number(match[1]);
        if (req.method === 'DELETE') {
          if (!requireAdmin()) return;
          state.groups = state.groups.filter((group) => group.id !== id);
          return send(200, { status: 'ok' });
        }
        if (req.method === 'PATCH') {
          if (!requireAdmin()) return;
          const target = state.groups.find((group) => group.id === id);
          if (!target) return send(404, { error: 'not found' });
          if (typeof body?.name === 'string' && body.name.trim()) target.name = body.name.trim();
          return send(200, { status: 'ok' });
        }
      }

      // ---- devices ----
      if (url.pathname === '/api/devices' && req.method === 'GET') {
        if (!requireActor()) return;
        return send(200, state.devices.map(publicDevice));
      }
      match = /^\/api\/devices\/(\d+)\/(approve|revoke)$/.exec(url.pathname);
      if (match) {
        if (req.method !== 'POST') return send(405, { error: 'method not allowed' });
        if (!requireAdmin()) return;
        const id = Number(match[1]);
        const target = state.devices.find((device) => device.id === id);
        if (!target) return send(404, { error: 'device not found' });
        target.approved = match[2] === 'approve';
        return send(200, { id, approved: target.approved });
      }
      match = /^\/api\/devices\/(\d+)$/.exec(url.pathname);
      if (match) {
        if (req.method !== 'DELETE') return send(405, { error: 'method not allowed' });
        if (!requireAdmin()) return;
        const id = Number(match[1]);
        if (!state.devices.some((device) => device.id === id)) return send(404, { error: 'device not found' });
        state.devices = state.devices.filter((device) => device.id !== id);
        return send(200, { status: 'ok' });
      }

      // ---- capabilities ----
      if (url.pathname === '/api/capabilities' && req.method === 'GET') {
        if (!requireActor()) return;
        const kind = url.searchParams.get('kind');
        const id = Number(url.searchParams.get('id'));
        if (!['user', 'group', 'device'].includes(kind) || !Number.isInteger(id)) {
          return send(400, { error: 'kind must be user|group|device' });
        }
        if (!subjectExists(kind, id)) return send(404, { error: 'subject not found' });
        const entries = MOCK_CAP_REGISTRY.map(([key, category, desc]) => {
          const allow = state.overrides.get(`${kind}:${id}:${key}`);
          const stateValue = allow === undefined ? 'default' : allow ? 'allow' : 'deny';
          return { key, category, desc, state: stateValue, source: allow === undefined ? '' : kind, effective: allow !== false };
        });
        return send(200, { subject_kind: kind, subject_id: id, entries });
      }
      match = /^\/api\/capabilities\/(user|group|device)\/(\d+)\/([a-z0-9_]+)$/.exec(url.pathname);
      if (match) {
        if (req.method !== 'PUT') return send(405, { error: 'method not allowed' });
        if (!requireAdmin()) return;
        const [, kind, rawId, capKey] = match;
        if (!MOCK_CAP_REGISTRY.some(([key]) => key === capKey)) return send(400, { error: 'unknown capability key' });
        if (!subjectExists(kind, Number(rawId))) return send(404, { error: 'subject not found' });
        const overrideKey = `${kind}:${rawId}:${capKey}`;
        if (body?.allow === null) {
          state.overrides.delete(overrideKey);
          return send(200, { status: 'cleared', state: 'default' });
        }
        if (typeof body?.allow !== 'boolean') return send(400, { error: 'bad request' });
        state.overrides.set(overrideKey, body.allow);
        return send(200, { status: 'ok', state: body.allow ? 'allow' : 'deny' });
      }

      // ---- audit / sessions ----
      if (url.pathname === '/api/audit' && req.method === 'GET') {
        if (!requireAdmin()) return;
        let limit = Number(url.searchParams.get('limit'));
        if (!Number.isInteger(limit) || limit <= 0 || limit > 500) limit = 100;
        return send(200, state.audit.slice(-limit).reverse());
      }
      if (url.pathname === '/api/sessions/active' && req.method === 'GET') {
        if (!requireAdmin()) return;
        return send(200, state.sessions);
      }

      send(404, { error: 'not found' });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        state,
        port: server.address().port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function runAdminChecks() {
  const mock = await startMockAdminServer();
  const setup = makeSetup();
  const port = await freePort();
  const serviceUrl = `http://127.0.0.1:${mock.port}`;
  let daemon = null;
  const get = (pathname) => request(port, 'GET', pathname);
  const post = (pathname, body) => request(port, 'POST', pathname, { body });
  const patch = (pathname, body) => request(port, 'PATCH', pathname, { body });
  const put = (pathname, body) => request(port, 'PUT', pathname, { body });
  const del = (pathname) => request(port, 'DELETE', pathname);

  try {
    daemon = startDaemon([
      '--dry-run',
      '--port',
      String(port),
      '--state-dir',
      setup.state,
      '--data-dir',
      setup.data,
    ]);
    try {
      await waitForHealth(port);
    } catch (error) {
      throw new Error(`${error.message}\n守护进程输出：\n${daemon.output.slice(-2000)}`);
    }

    await check('GET /api/admin/session 未登录；/api/state 管理摘要非敏感', async () => {
      const session = await get('/api/admin/session');
      assert.equal(session.status, 200);
      assert.equal(session.json.ok, true);
      assert.equal(session.json.admin.loggedIn, false);
      assert.equal(session.json.admin.name, null);
      assert.equal(session.json.admin.role, null);
      const state = await get('/api/state');
      assert.equal(state.json.admin.loggedIn, false);
      assert.equal(state.json.admin.role, null);
      assert.ok(!JSON.stringify(state.json).includes(MOCK_ADMIN_TOKEN));
    });

    await check('管理员登录错误映射：400 参数 / 401 凭据 / 403 非管理员 / 400 非 https', async () => {
      const missing = await post('/api/admin/login', { serverUrl: serviceUrl, name: 'smoke-admin' });
      assert.equal(missing.status, 400);
      assert.equal(missing.json.error.code, 'invalid_password');
      const bad = await post('/api/admin/login', {
        serverUrl: serviceUrl,
        name: 'smoke-admin',
        password: MOCK_SERVICE_PASSWORD_NEVER,
      });
      assert.equal(bad.status, 401);
      assert.equal(bad.json.error.code, 'invalid_credentials');
      assert.ok(!JSON.stringify(bad.json).includes(MOCK_SERVICE_PASSWORD_NEVER), '错误响应回显了密码');
      assert.ok(!JSON.stringify(bad.json).includes(MOCK_ADMIN_TOKEN), '错误响应泄露了令牌');
      const insecure = await post('/api/admin/login', {
        serverUrl: 'http://example.test',
        name: 'smoke-admin',
        password: MOCK_ADMIN_PASSWORD,
      });
      assert.equal(insecure.status, 400);
      assert.equal(insecure.json.error.code, 'invalid_server_url');
      const member = await post('/api/admin/login', {
        serverUrl: serviceUrl,
        name: 'smoke-member',
        password: MOCK_MEMBER_PASSWORD,
      });
      assert.equal(member.status, 403);
      assert.equal(member.json.error.code, 'not_admin');
      assert.ok(!JSON.stringify(member.json).includes(MOCK_MEMBER_TOKEN), '非管理员登录响应泄露了令牌');
    });

    await check('POST /api/admin/login 成功；响应/state/SSE 均不含令牌且默认不落盘', async () => {
      const res = await post('/api/admin/login', {
        serverUrl: serviceUrl,
        name: 'smoke-admin',
        password: MOCK_ADMIN_PASSWORD,
        remember: false,
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.admin.loggedIn, true);
      assert.equal(res.json.admin.name, 'smoke-admin');
      assert.equal(res.json.admin.role, 'admin');
      assert.equal(res.json.admin.service, serviceUrl);
      assert.equal(res.json.admin.remember, false);
      assert.equal(res.json.admin.error, null);
      assert.ok(!JSON.stringify(res.json).includes(MOCK_ADMIN_TOKEN), '登录响应泄露了令牌');
      const state = await get('/api/state');
      assert.equal(state.json.admin.loggedIn, true);
      assert.equal(state.json.admin.name, 'smoke-admin');
      assert.ok(!JSON.stringify(state.json).includes(MOCK_ADMIN_TOKEN));
      const sse = await readSse(port);
      assert.equal(sse.state.admin.loggedIn, true);
      assert.ok(!JSON.stringify(sse.state).includes(MOCK_ADMIN_TOKEN));
      assert.equal(fs.existsSync(path.join(setup.data, 'admin-session.json')), false, '未记住登录不应落盘');
    });

    await check('管理用户：列表业务字段、创建、重名 409、非法角色 400', async () => {
      const list = await get('/api/admin/users');
      assert.equal(list.status, 200);
      assert.equal(list.json.users.length, 3);
      const admin = list.json.users.find((user) => user.name === 'smoke-admin');
      assert.equal(admin.role, 'admin');
      assert.equal(admin.group_name, '');
      assert.equal(typeof admin.created_at, 'number');
      assert.ok(!Object.hasOwn(admin, 'password_hash'));
      assert.ok(!JSON.stringify(list.json).includes(MOCK_ADMIN_TOKEN));
      const created = await post('/api/admin/users', { name: 'smoke-new', password: 'new-pass', role: 'member' });
      assert.equal(created.status, 200);
      assert.equal(created.json.user.name, 'smoke-new');
      assert.equal(created.json.user.role, 'member');
      assert.equal(typeof created.json.user.id, 'number');
      const duplicate = await post('/api/admin/users', { name: 'smoke-new', password: 'x', role: 'member' });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.json.error.code, 'user_exists');
      const badRole = await post('/api/admin/users', { name: 'smoke-role', password: 'x', role: 'root' });
      assert.equal(badRole.status, 400);
      assert.equal(badRole.json.error.code, 'invalid_role');
    });

    await check('管理用户：改角色/禁用/改密码、最后一个管理员 409、不能删自己 400', async () => {
      const list = await get('/api/admin/users');
      const created = list.json.users.find((user) => user.name === 'smoke-new');
      assert.equal((await patch(`/api/admin/users/${created.id}`, { role: 'admin' })).status, 200);
      assert.equal((await patch(`/api/admin/users/${created.id}`, { role: 'member' })).status, 200);
      assert.equal((await patch(`/api/admin/users/${created.id}`, { disabled: false })).status, 200);
      assert.equal((await patch(`/api/admin/users/${created.id}`, { password: 'reset-pass' })).status, 200);
      const disableLast = await patch('/api/admin/users/1', { disabled: true });
      assert.equal(disableLast.status, 409);
      assert.equal(disableLast.json.error.code, 'last_admin');
      assert.match(disableLast.json.error.message, /最后一个管理员/);
      const demoteLast = await patch('/api/admin/users/1', { role: 'member' });
      assert.equal(demoteLast.status, 409);
      assert.equal(demoteLast.json.error.code, 'last_admin');
      const selfDelete = await del('/api/admin/users/1');
      assert.equal(selfDelete.status, 400);
      assert.equal(selfDelete.json.error.code, 'cannot_delete_self');
      assert.equal((await del('/api/admin/users/2')).status, 200);
      const missing = await patch('/api/admin/users/999', { disabled: true });
      assert.equal(missing.status, 404);
      assert.equal(missing.json.error.code, 'user_not_found');
    });

    await check('管理分组：列表/创建/改名/重名 409/删除', async () => {
      const list = await get('/api/admin/groups');
      assert.equal(list.status, 200);
      assert.equal(list.json.groups.length, 2);
      assert.equal(list.json.groups[0].user_count, 1);
      const created = await post('/api/admin/groups', { name: '验收组' });
      assert.equal(created.status, 200);
      assert.equal(created.json.group.name, '验收组');
      assert.equal((await patch(`/api/admin/groups/${created.json.group.id}`, { name: '验收组2' })).status, 200);
      const duplicate = await post('/api/admin/groups', { name: '开发组' });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.json.error.code, 'group_exists');
      assert.equal((await del(`/api/admin/groups/${created.json.group.id}`)).status, 200);
      assert.equal((await get('/api/admin/groups')).json.groups.length, 2);
    });

    await check('管理设备：pending 列表、审批/撤销/删除、404 映射', async () => {
      const list = await get('/api/admin/devices');
      assert.equal(list.status, 200);
      assert.equal(list.json.devices.length, 3);
      const pending = list.json.devices.find((device) => device.id === 11);
      assert.equal(pending.approved, false);
      assert.equal(pending.online, false);
      assert.equal(pending.owner_name, 'smoke-admin');
      assert.equal(list.json.devices.find((device) => device.id === 12).online, true);
      const approve = await post('/api/admin/devices/11/approve');
      assert.equal(approve.status, 200);
      assert.equal(approve.json.device.approved, true);
      assert.equal((await get('/api/admin/devices')).json.devices.find((device) => device.id === 11).approved, true);
      const revoke = await post('/api/admin/devices/11/revoke');
      assert.equal(revoke.status, 200);
      assert.equal(revoke.json.device.approved, false);
      assert.equal((await del('/api/admin/devices/13')).status, 200);
      const missing = await del('/api/admin/devices/999');
      assert.equal(missing.status, 404);
      assert.equal(missing.json.error.code, 'device_not_found');
      assert.equal((await get('/api/admin/devices/11')).status, 405);
    });

    await check('能力权限矩阵：18 项 Registry、允许/拒绝/清除三态、400/404 映射', async () => {
      const matrix = await get('/api/admin/capabilities?kind=user&id=1');
      assert.equal(matrix.status, 200);
      assert.equal(matrix.json.capabilities.subject_kind, 'user');
      assert.equal(matrix.json.capabilities.subject_id, 1);
      assert.equal(matrix.json.capabilities.entries.length, 18);
      const touch = matrix.json.capabilities.entries.find((entry) => entry.key === 'input_touch');
      assert.equal(touch.state, 'default');
      assert.equal(touch.effective, true);
      const shapes = new Set(matrix.json.capabilities.entries.map((entry) => entry.category));
      for (const category of ['capture', 'input', 'data', 'power', 'resource']) {
        assert.ok(shapes.has(category), `缺少分类 ${category}`);
      }
      const deny = await put('/api/admin/capabilities/user/1/input_touch', { allow: false });
      assert.equal(deny.status, 200);
      assert.equal(deny.json.state, 'deny');
      const afterDeny = await get('/api/admin/capabilities?kind=user&id=1');
      const denied = afterDeny.json.capabilities.entries.find((entry) => entry.key === 'input_touch');
      assert.equal(denied.state, 'deny');
      assert.equal(denied.source, 'user');
      assert.equal(denied.effective, false);
      const allow = await put('/api/admin/capabilities/user/1/input_touch', { allow: true });
      assert.equal(allow.json.state, 'allow');
      const cleared = await put('/api/admin/capabilities/user/1/input_touch', { allow: null });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.json.state, 'default');
      const clearedMatrix = await get('/api/admin/capabilities?kind=user&id=1');
      assert.equal(
        clearedMatrix.json.capabilities.entries.find((entry) => entry.key === 'input_touch').state,
        'default',
      );
      const badAllow = await put('/api/admin/capabilities/user/1/input_touch', { allow: 'yes' });
      assert.equal(badAllow.status, 400);
      assert.equal(badAllow.json.error.code, 'bad_request');
      const badCap = await put('/api/admin/capabilities/user/1/not_a_cap', { allow: true });
      assert.equal(badCap.status, 400);
      assert.equal(badCap.json.error.code, 'unknown_capability');
      const badKind = await get('/api/admin/capabilities?kind=bogus&id=1');
      assert.equal(badKind.status, 400);
      assert.equal(badKind.json.error.code, 'invalid_kind');
      const missingSubject = await get('/api/admin/capabilities?kind=user&id=999');
      assert.equal(missingSubject.status, 404);
      assert.equal(missingSubject.json.error.code, 'subject_not_found');
    });

    await check('管理审计与活跃会话：分页上限、字段投影、limit 校验', async () => {
      const audit = await get('/api/admin/audit?limit=5');
      assert.equal(audit.status, 200);
      assert.equal(audit.json.audit.length, 5);
      const row = audit.json.audit[0];
      for (const key of ['id', 'ts', 'actor_name', 'action', 'target', 'detail']) {
        assert.ok(Object.hasOwn(row, key), `审计缺字段 ${key}`);
      }
      assert.equal(audit.json.audit[0].id, 5);
      assert.equal((await get('/api/admin/audit?limit=0')).status, 400);
      const sessions = await get('/api/admin/sessions');
      assert.equal(sessions.status, 200);
      assert.equal(sessions.json.sessions.length, 2);
      assert.equal(sessions.json.sessions[0].user_name, 'smoke-member');
      assert.equal(typeof sessions.json.sessions[0].scope, 'object');
      assert.ok(!Object.hasOwn(sessions.json.sessions[0], 'token_hash'));
    });

    await check('管理端点 Origin/方法/未知路径校验', async () => {
      const evil = await request(port, 'POST', '/api/admin/logout', { headers: { origin: 'http://evil.example' } });
      assert.equal(evil.status, 403);
      assert.equal(evil.json.error.code, 'forbidden_origin');
      const wrongMethod = await get('/api/admin/login');
      assert.equal(wrongMethod.status, 405);
      assert.equal(wrongMethod.json.error.code, 'method_not_allowed');
      const unknown = await get('/api/admin/nope');
      assert.equal(unknown.status, 404);
      assert.equal(unknown.json.error.code, 'not_found');
      const badId = await patch('/api/admin/users/abc', { disabled: true });
      assert.equal(badId.status, 400);
      assert.equal(badId.json.error.code, 'invalid_id');
    });

    await check('上游 403 映射中文错误且本地会话保留', async () => {
      mock.state.forceForbidden = true;
      const forbidden = await get('/api/admin/users');
      mock.state.forceForbidden = false;
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.json.error.code, 'admin_forbidden');
      assert.match(forbidden.json.error.message, /管理员权限/);
      const session = await get('/api/admin/session');
      assert.equal(session.json.admin.loggedIn, true);
    });

    await check('上游 401 使本地会话失效（令牌不再可用于后续请求）', async () => {
      mock.state.revoked = true;
      const expired = await get('/api/admin/users');
      mock.state.revoked = false;
      assert.equal(expired.status, 401);
      assert.equal(expired.json.error.code, 'admin_session_expired');
      assert.match(expired.json.error.message, /重新登录/);
      const session = await get('/api/admin/session');
      assert.equal(session.json.admin.loggedIn, false);
      const users = await get('/api/admin/users');
      assert.equal(users.status, 401);
      assert.equal(users.json.error.code, 'admin_required');
    });

    await check('PUT /api/settings 改服务端地址使管理员会话失效', async () => {
      const login = await post('/api/admin/login', {
        serverUrl: serviceUrl,
        name: 'smoke-admin',
        password: MOCK_ADMIN_PASSWORD,
      });
      assert.equal(login.status, 200);
      assert.equal(login.json.admin.loggedIn, true);
      const settings = await put('/api/settings', { serverUrl: 'https://new-service.example.test' });
      assert.equal(settings.status, 200);
      const session = await get('/api/admin/session');
      assert.equal(session.json.admin.loggedIn, false);
      assert.match(session.json.admin.error ?? '', /服务端地址已变更/);
      const users = await get('/api/admin/users');
      assert.equal(users.status, 401);
    });

    await check('「记住登录」DPAPI 落盘、daemon 重启后恢复、登出清理（Windows）', async () => {
      if (process.platform !== 'win32') return;
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'poca-console-smoke-admin-remember-'));
      const state = path.join(root, 'state');
      const data = path.join(root, 'data');
      fs.mkdirSync(state, { recursive: true });
      fs.mkdirSync(data, { recursive: true });
      const rememberPort = await freePort();
      let daemonA = null;
      let daemonB = null;
      const rememberGet = (pathname) => request(rememberPort, 'GET', pathname);
      try {
        daemonA = startDaemon(['--dry-run', '--port', String(rememberPort), '--state-dir', state, '--data-dir', data]);
        await waitForHealth(rememberPort);
        const login = await request(rememberPort, 'POST', '/api/admin/login', {
          body: { serverUrl: serviceUrl, name: 'smoke-admin', password: MOCK_ADMIN_PASSWORD, remember: true },
        });
        assert.equal(login.status, 200);
        assert.equal(login.json.admin.remember, true);
        const sessionFile = path.join(data, 'admin-session.json');
        assert.ok(fs.existsSync(sessionFile), '记住登录未落盘');
        const stored = fs.readFileSync(sessionFile, 'utf8');
        assert.ok(!stored.includes(MOCK_ADMIN_TOKEN), '落盘文件含明文令牌');
        assert.ok(!stored.includes(MOCK_ADMIN_PASSWORD), '落盘文件含密码');
        assert.match(stored, /"protected_token"\s*:\s*"01000000/);
        await stopDaemon(daemonA);
        daemonA = null;

        // 重启 daemon：懒恢复（首次访问 /api/admin/session 时 DPAPI 解密 + /api/me 复核）。
        daemonB = startDaemon(['--dry-run', '--port', String(rememberPort), '--state-dir', state, '--data-dir', data]);
        await waitForHealth(rememberPort);
        const restored = await rememberGet('/api/admin/session');
        assert.equal(restored.status, 200);
        assert.equal(restored.json.admin.loggedIn, true, '重启后未恢复管理员登录');
        assert.equal(restored.json.admin.name, 'smoke-admin');
        assert.ok(!JSON.stringify(restored.json).includes(MOCK_ADMIN_TOKEN));
        const stateView = await rememberGet('/api/state');
        assert.equal(stateView.json.admin.loggedIn, true);
        assert.ok(!JSON.stringify(stateView.json).includes(MOCK_ADMIN_TOKEN));
        const users = await rememberGet('/api/admin/users');
        assert.equal(users.status, 200);

        const logout = await request(rememberPort, 'POST', '/api/admin/logout', { body: {} });
        assert.equal(logout.status, 200);
        assert.equal(logout.json.admin.loggedIn, false);
        assert.equal(fs.existsSync(sessionFile), false, '登出后未清理落盘令牌');
        const after = await rememberGet('/api/admin/users');
        assert.equal(after.status, 401);
        assert.equal(after.json.error.code, 'admin_required');
      } finally {
        await stopDaemon(daemonA);
        await stopDaemon(daemonB);
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    await check('管理员密码/令牌不出现在事件流与 daemon 输出', () => {
      const eventsFile = path.join(setup.data, 'events.jsonl');
      const eventText = fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8') : '';
      const secrets = [
        MOCK_ADMIN_TOKEN,
        MOCK_MEMBER_TOKEN,
        MOCK_ADMIN_PASSWORD,
        MOCK_MEMBER_PASSWORD,
        MOCK_SERVICE_PASSWORD_NEVER,
      ];
      for (const secret of secrets) {
        assert.ok(!eventText.includes(secret), `事件文件泄露 ${secret}`);
        assert.ok(!String(daemon.output ?? '').includes(secret), `daemon 输出泄露 ${secret}`);
      }
      assert.match(eventText, /管理员登录成功/);
    });
  } finally {
    await stopDaemon(daemon);
    await mock.close();
    fs.rmSync(setup.root, { recursive: true, force: true });
  }
}

async function main() {
  process.stdout.write('poca-console daemon smoke\n');
  process.stdout.write(`daemon 目录：${DAEMON_DIR}\n\n`);
  await runUnitChecks();
  await runServerChecks();
  await runAutoOnlineChecks();
  await runAdminChecks();
  const failed = results.filter((item) => !item.ok);
  process.stdout.write(`\n通过 ${results.length - failed.length} / ${results.length}\n`);
  if (failed.length) {
    process.stdout.write('失败项：\n');
    for (const item of failed) process.stdout.write(`- ${item.name}：${item.error?.message ?? item.error}\n`);
    process.exit(1);
  }
}

main().catch((error) => {
  process.stderr.write(`smoke 运行异常：${error?.stack ?? error}\n`);
  process.exit(1);
});
