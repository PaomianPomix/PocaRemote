// P1 服务模式 Node 测试：
//   1) lib/host-service.mjs 的配置校验 + 真实 TCP 客户端（对本机 fake 协议服务）；
//   2) controller.mjs 服务模式（注入 fake 客户端，不要求真实服务）与旧模式回退（注入 fake spawn）。
// 全部使用临时端口/临时目录；不安装服务、不提权、不碰 47800、不写 HKCU。
// 运行：node --test host/poca-console/daemon/scripts/host-service.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_SERVICE_PORT,
  SERVICE_CONFIG_ENV,
  HostServiceClient,
  defaultServiceConfigPath,
  findHostService,
  loadServiceConfig,
  normalizeServiceConfig,
} from '../lib/host-service.mjs';
import { HostController, protectedInstallDir } from '../lib/controller.mjs';

const GOOD_TOKEN = '0123456789abcdef0123456789abcdef';

function tempRoot(prefix = 'poca-host-service-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeConfig(dir, config) {
  const file = path.join(dir, 'service.json');
  fs.writeFileSync(file, JSON.stringify(config), 'utf8');
  return file;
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

/**
 * 起一个最小的服务协议 fake：逐行读请求，调用 handler(req, socket) 决定响应。
 * handler 返回字符串或对象（对象会 JSON 序列化）；返回 null 表示不响应。
 */
function startFakeProtocolServer(handler) {
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let request = null;
      try {
        request = JSON.parse(line);
      } catch {
        request = null;
      }
      Promise.resolve(handler(request, socket))
        .then((response) => {
          if (response == null) return;
          socket.write(`${typeof response === 'string' ? response : JSON.stringify(response)}\n`);
          socket.end();
        })
        .catch(() => socket.destroy());
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function statusResponse(sunshine = {}, extra = {}) {
  return {
    ok: true,
    service: true,
    version: '0.1.0',
    sessionId: 3,
    sunshine: { running: false, pid: 0, phase: 'idle', exitCode: null, ...sunshine },
    ...extra,
  };
}

/* ---------------- lib/host-service.mjs ---------------- */

test('服务配置：存在性/JSON/端口/令牌/保留端口校验', async () => {
  const root = tempRoot();
  try {
    const missing = await loadServiceConfig({ configPath: path.join(root, 'nope.json') });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, 'service_config_missing');

    const broken = path.join(root, 'broken.json');
    fs.writeFileSync(broken, '{oops', 'utf8');
    assert.equal((await loadServiceConfig({ configPath: broken })).error.code, 'service_config_invalid');

    const cases = [
      [{ port: 47800, token: GOOD_TOKEN }, 'service_config_invalid'], // 控制台端口
      [{ port: 47989, token: GOOD_TOKEN }, 'service_config_invalid'], // Sunshine 端口
      [{ port: 80, token: GOOD_TOKEN }, 'service_config_invalid'],
      [{ port: 47810, token: 'short' }, 'service_config_invalid'],
      [{ port: 47810, token: `${GOOD_TOKEN}\n` }, 'service_config_invalid'],
      [{ port: 47810 }, 'service_config_invalid'],
    ];
    for (const [config, code] of cases) {
      const result = normalizeServiceConfig(config);
      assert.equal(result.ok, false, JSON.stringify(config));
      assert.equal(result.error.code, code);
    }

    const valid = writeConfig(root, { port: 47810, token: GOOD_TOKEN, installDir: 'C:\\Program Files\\PocaRemote' });
    const loaded = await loadServiceConfig({ configPath: valid });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.config.port, 47810);
    assert.equal(loaded.config.path, valid);
    assert.equal(loaded.config.installDir, 'C:\\Program Files\\PocaRemote');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('服务配置：POCA_HOST_SERVICE_CONFIG 覆盖默认路径（测试隔离）', async () => {
  const root = tempRoot();
  const previous = process.env[SERVICE_CONFIG_ENV];
  try {
    const file = writeConfig(root, { port: DEFAULT_SERVICE_PORT, token: GOOD_TOKEN });
    process.env[SERVICE_CONFIG_ENV] = file;
    assert.equal(defaultServiceConfigPath(), file);
    const found = await findHostService();
    assert.equal(found.ok, true);
    assert.equal(found.client.config.port, DEFAULT_SERVICE_PORT);
  } finally {
    if (previous === undefined) delete process.env[SERVICE_CONFIG_ENV];
    else process.env[SERVICE_CONFIG_ENV] = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TCP 客户端：status/isAvailable/令牌错误', async () => {
  const server = await startFakeProtocolServer((request) => {
    if (!request || request.token !== GOOD_TOKEN) {
      return { ok: false, error: { code: 'unauthorized', message: '令牌无效' } };
    }
    if (request.cmd === 'status') return statusResponse({ running: true, pid: 4242, phase: 'running' });
    return { ok: false, error: { code: 'unknown_command', message: '未知命令' } };
  });
  try {
    const good = new HostServiceClient({ port: server.port, token: GOOD_TOKEN }, { timeoutMs: 2000 });
    assert.equal(await good.isAvailable(), true);
    const status = await good.status();
    assert.equal(status.ok, true);
    assert.equal(status.sunshine.pid, 4242);

    const bad = new HostServiceClient({ port: server.port, token: 'ffffffffffffffffffffffffffffffff' }, { timeoutMs: 2000 });
    assert.equal(await bad.isAvailable(), false);
    const denied = await bad.status();
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, 'unauthorized');
  } finally {
    await server.close();
  }
});

test('TCP 客户端：start-sunshine 载荷与 stop-sunshine', async () => {
  const seen = [];
  const server = await startFakeProtocolServer((request) => {
    seen.push(request);
    if (request.cmd === 'start-sunshine') {
      return { ok: true, pid: 5150, sunshine: { running: true, pid: 5150, phase: 'running', exitCode: null } };
    }
    if (request.cmd === 'stop-sunshine') return { ok: true, stopped: true };
    return statusResponse();
  });
  try {
    const client = new HostServiceClient({ port: server.port, token: GOOD_TOKEN }, { timeoutMs: 2000 });
    const payload = {
      exe: 'C:\\Program Files\\PocaRemote\\sunshine.exe',
      config: 'C:\\Users\\me\\AppData\\Local\\PocaRemote\\AccountHost\\sunshine.conf',
      cwd: 'C:\\Program Files\\PocaRemote',
      env: { POCA_SERVICE_MODE: '1' },
      displayMode: 'virtual',
    };
    const started = await client.startSunshine(payload);
    assert.equal(started.ok, true);
    assert.equal(started.pid, 5150);
    assert.deepEqual(seen[0], { token: GOOD_TOKEN, cmd: 'start-sunshine', ...payload });

    const stopped = await client.stopSunshine();
    assert.equal(stopped.ok, true);
    assert.equal(seen[1].cmd, 'stop-sunshine');
    assert.equal(seen[1].token, GOOD_TOKEN);
  } finally {
    await server.close();
  }
});

test('TCP 客户端：超时/拒绝/非 JSON/超长响应都返回稳定错误码而不是抛异常', async () => {
  const silent = await startFakeProtocolServer(() => null);
  const garbage = await startFakeProtocolServer(() => '<html>not json</html>');
  const huge = await startFakeProtocolServer(() => {
    return { ok: true, service: true, padding: 'x'.repeat(1024 * 1024 + 1024) };
  });
  try {
    const timeoutClient = new HostServiceClient({ port: silent.port, token: GOOD_TOKEN }, { timeoutMs: 150 });
    const timedOut = await timeoutClient.status();
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error.code, 'service_timeout');

    const garbageClient = new HostServiceClient({ port: garbage.port, token: GOOD_TOKEN }, { timeoutMs: 1000 });
    const badFrame = await garbageClient.status();
    assert.equal(badFrame.ok, false);
    assert.equal(badFrame.error.code, 'service_protocol_error');

    const hugeClient = new HostServiceClient({ port: huge.port, token: GOOD_TOKEN }, { timeoutMs: 3000 });
    const oversized = await hugeClient.status();
    assert.equal(oversized.ok, false);
    assert.equal(oversized.error.code, 'service_protocol_error');

    const refusedPort = await freePort();
    const refusedClient = new HostServiceClient({ port: refusedPort, token: GOOD_TOKEN }, { timeoutMs: 1000 });
    const refused = await refusedClient.status();
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, 'service_unavailable');
  } finally {
    await silent.close();
    await garbage.close();
    await huge.close();
  }
});

/* ---------------- controller 服务模式 / 旧模式 ---------------- */

function makeRuntime() {
  const root = tempRoot();
  const state = path.join(root, 'state');
  const data = path.join(root, 'data');
  const bin = path.join(root, 'bin');
  for (const dir of [state, data, bin]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(state, 'sunshine.conf'), 'port = 47989\n', 'utf8');
  fs.writeFileSync(path.join(bin, 'sunshine.exe'), 'fake', 'utf8');
  fs.writeFileSync(path.join(bin, 'pocahost-agent.exe'), 'fake', 'utf8');
  const events = [];
  const runtime = {
    version: '0.1.0-test',
    startedAt: Date.now(),
    dryRun: false,
    events: { add: (event) => events.push(event) },
    driver: { isBusy: () => false },
    collector: null,
    settings: { binDir: bin, port: 47989, serverUrl: 'https://example.test', audioTakeover: true },
    paths: {
      stateDir: state,
      dataDir: data,
      deviceFile: path.join(state, 'device.json'),
      sunshineConf: path.join(state, 'sunshine.conf'),
      streamCert: path.join(state, 'stream-cert.pem'),
      grantFile: path.join(state, 'poca-session.json'),
      audioPolicyFile: path.join(state, 'host-audio'),
      agentLog: path.join(state, 'agent.log'),
      sunshineLog: path.join(state, 'sunshine.log'),
    },
  };
  fs.writeFileSync(runtime.paths.deviceFile, JSON.stringify({ service: 'https://example.test' }), 'utf8');
  runtime.events = { add: (event) => events.push(event), list: () => events.slice() };
  return { root, runtime, events };
}

function fakeServiceClient(overrides = {}) {
  const state = {
    available: true,
    sunshine: { running: false, pid: 0, phase: 'idle', startedAt: null, exitCode: null },
    startResult: { ok: true, pid: 4242 },
    stopResult: { ok: true, stopped: true },
    calls: { starts: [], stops: 0, statuses: 0 },
  };
  if (Object.hasOwn(overrides, 'startResult')) state.startResult = overrides.startResult;
  if (Object.hasOwn(overrides, 'stopResult')) state.stopResult = overrides.stopResult;
  if (Object.hasOwn(overrides, 'available')) state.available = overrides.available;
  const client = {
    config: { port: DEFAULT_SERVICE_PORT, token: GOOD_TOKEN, installDir: 'C:\\Program Files\\PocaRemote', path: null },
    async isAvailable() {
      return state.available;
    },
    async status() {
      state.calls.statuses += 1;
      return { ok: true, service: true, sessionId: 3, sunshine: { ...state.sunshine } };
    },
    async startSunshine(payload) {
      state.calls.starts.push(payload);
      if (!state.startResult.ok) return state.startResult;
      state.sunshine = {
        running: true,
        pid: state.startResult.pid,
        phase: 'running',
        startedAt: '2026-12-07T13:00:00+08:00',
        exitCode: null,
      };
      return { ok: true, pid: state.startResult.pid, sunshine: { ...state.sunshine } };
    },
    async stopSunshine() {
      state.calls.stops += 1;
      if (state.stopResult.ok) {
        state.sunshine = { running: false, pid: 0, phase: 'idle', startedAt: state.sunshine.startedAt, exitCode: 0 };
      }
      return { ...state.stopResult };
    },
    setSunshine(sunshine) {
      state.sunshine = sunshine;
    },
    get state() {
      return state;
    },
  };
  Object.assign(client, overrides);
  return client;
}

function fakeChild(pid = 4321) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  return child;
}

test('controller：探测到可用服务后进入服务模式', async () => {
  const { root, runtime } = makeRuntime();
  try {
    const client = fakeServiceClient();
    const controller = new HostController(runtime, { serviceClient: client, spawnProcess: () => assert.fail('不应走旧 spawn') });
    assert.equal(await controller.detectServiceMode(), true);
    assert.equal(controller.serviceMode, true);
    assert.equal(controller.snapshot().serviceMode, true);
    assert.match(controller.serviceDetail, /SYSTEM/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：服务探测失败/未安装时保持旧模式且不抛异常', async () => {
  const { root, runtime } = makeRuntime();
  try {
    const client = fakeServiceClient({ isAvailable: async () => false });
    const controller = new HostController(runtime, { serviceClient: client });
    assert.equal(await controller.detectServiceMode(), false);
    assert.equal(controller.serviceMode, false);
    assert.match(controller.serviceDetail, /不可达/);

    const missing = new HostController(runtime, {
      serviceClientFactory: async () => ({ ok: false, error: { code: 'service_config_missing', message: '未安装' } }),
    });
    assert.equal(await missing.detectServiceMode(), false);
    assert.match(missing.serviceDetail, /未安装/);

    const thrown = new HostController(runtime, {
      serviceClientFactory: async () => {
        throw new Error('boom');
      },
    });
    assert.equal(await thrown.detectServiceMode(), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：服务模式 start/status/stop 全链（不创建子进程）', async () => {
  const { root, runtime } = makeRuntime();
  try {
    const client = fakeServiceClient();
    const controller = new HostController(runtime, { serviceClient: client, spawnProcess: () => assert.fail('不应走旧 spawn') });
    assert.equal(await controller.detectServiceMode(), true);

    await controller.startSunshine('physical');
    assert.equal(client.state.calls.starts.length, 1);
    const payload = client.state.calls.starts[0];
    assert.equal(payload.displayMode, 'physical');
    assert.equal(payload.exe, path.join('C:\\Program Files\\PocaRemote', 'sunshine.exe'));
    assert.equal(payload.cwd, 'C:\\Program Files\\PocaRemote');
    assert.equal(payload.config, runtime.paths.sunshineConf);
    assert.equal(payload.env.POCAREMOTE_ACCOUNT_HOST, '1');
    assert.equal(payload.env.POCAREMOTE_SESSION_FILE, runtime.paths.grantFile);
    assert.equal(payload.env.POCA_SERVICE_MODE, '1');
    assert.equal(payload.env.POCA_DISPLAY_TOOLS, undefined);
    assert.equal(controller.sun.serviceMode, true);
    assert.equal(controller.sun.pid, 4242);

    await controller.pollServiceStatus();
    const snapshot = controller.snapshot();
    assert.equal(snapshot.managedPids.sunshine, 4242);
    assert.equal(snapshot.componentStates.sunshine, 'running');
    assert.match(snapshot.componentDetails.sunshine, /PocaHostSvc/);

    controller.phase = 'online';
    const result = await controller.stop();
    assert.equal(result.phase, 'idle');
    assert.equal(client.state.calls.stops, 1);
    const after = controller.snapshot();
    assert.equal(after.componentStates.sunshine, 'stopped');
    assert.equal(after.managedPids.sunshine, null);
    assert.equal(controller.servicePollTimer, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：虚拟/隐私模式把 POCA_DISPLAY_TOOLS 传给服务', async () => {
  const { root, runtime } = makeRuntime();
  try {
    const client = fakeServiceClient();
    const controller = new HostController(runtime, { serviceClient: client, spawnProcess: () => assert.fail('不应走旧 spawn') });
    await controller.detectServiceMode();
    await controller.startSunshine('privacy');
    assert.equal(client.state.calls.starts[0].env.POCA_DISPLAY_TOOLS, 'privacy');
    assert.equal(client.state.calls.starts[0].displayMode, 'privacy');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：服务启动失败时回退旧 spawn 并记录事件', async () => {
  const { root, runtime, events } = makeRuntime();
  try {
    const client = fakeServiceClient({
      startResult: { ok: false, error: { code: 'user_token_unavailable', message: '不是 SYSTEM' } },
    });
    const spawned = [];
    const controller = new HostController(runtime, {
      serviceClient: client,
      spawnProcess: (file, args, options) => {
        spawned.push({ file, args, options });
        return fakeChild(4321);
      },
    });
    await controller.detectServiceMode();
    await controller.startSunshine('physical');
    assert.equal(spawned.length, 1);
    assert.ok(spawned[0].file.endsWith(path.join('bin', 'sunshine.exe')));
    assert.deepEqual(spawned[0].args, [runtime.paths.sunshineConf]);
    assert.equal(controller.serviceMode, false);
    assert.equal(controller.legacyFallback, true);
    assert.ok(controller.sun.child, '旧 spawn 后应记录 child');
    assert.equal(controller.sun.pid, 4321);
    assert.equal(controller.sun.state, 'starting');
    assert.ok(events.some((event) => /回退旧模式/.test(event.message)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：无服务（旧配置）时走旧 spawn，服务客户端不参与', async () => {
  const { root, runtime } = makeRuntime();
  try {
    const spawned = [];
    const controller = new HostController(runtime, {
      serviceClientFactory: async () => ({ ok: false, error: { code: 'service_config_missing', message: '未安装' } }),
      spawnProcess: (file, args, options) => {
        spawned.push({ file, args, options });
        return fakeChild(5000);
      },
    });
    assert.equal(await controller.detectServiceMode(), false);
    await controller.startSunshine('virtual');
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].options.env.POCA_DISPLAY_TOOLS, 'virtual');
    assert.equal(controller.sun.serviceMode, false);
    assert.equal(controller.pidOf(controller.sun), 5000);
    assert.equal(controller.snapshot().managedPids.sunshine, 5000);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：服务模式 waitForCert 由 status 驱动（进程退出即失败）', async () => {
  const { root, runtime } = makeRuntime();
  try {
    const client = fakeServiceClient();
    const controller = new HostController(runtime, { serviceClient: client });
    controller.sun = controller.newComponent();
    controller.sun.serviceMode = true;
    // Sunshine 未运行：应立即判失败，而不是等待 30s。
    await assert.rejects(controller.waitForCert(runtime.paths.streamCert), /就绪前退出/);

    client.setSunshine({ running: true, pid: 4242, phase: 'running', startedAt: null, exitCode: null });
    fs.writeFileSync(runtime.paths.streamCert, 'cert', 'utf8');
    await controller.waitForCert(runtime.paths.streamCert);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('controller：服务模式下 Sunshine 意外退出会把 host 置为 error', async () => {
  const { root, runtime, events } = makeRuntime();
  try {
    const client = fakeServiceClient();
    const controller = new HostController(runtime, { serviceClient: client });
    await controller.detectServiceMode();
    await controller.startSunshine('physical');
    controller.phase = 'online';
    await controller.pollServiceStatus(); // running
    client.setSunshine({ running: false, pid: 0, phase: 'error', startedAt: null, exitCode: 1 });
    await controller.pollServiceStatus();
    assert.equal(controller.phase, 'error');
    assert.equal(controller.sun.state, 'error');
    assert.equal(controller.snapshot().managedPids.sunshine, null);
    assert.ok(events.some((event) => /Sunshine 意外退出/.test(event.message)));
    assert.equal(controller.servicePollTimer, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('受保护安装目录默认值是可展示的绝对路径', () => {
  const dir = protectedInstallDir();
  assert.match(dir, /PocaRemote\/?$/);
  if (process.platform === 'win32') assert.equal(path.isAbsolute(dir), true);
});
