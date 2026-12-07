// 安全桌面检测（P2）单元测试：解析器 / 去抖状态机 / 迁移事件 / 不可用降级。
// 运行：node --test host/poca-console/daemon/scripts/secure-desktop.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PROBE_PATH,
  SecureDesktopMonitor,
  SecureDesktopTracker,
  defaultSecureDesktopSnapshot,
  parseProbeLine,
} from '../lib/secure-desktop.mjs';

const SNAPSHOT_KEYS = ['active', 'checkedAt', 'desktop', 'error', 'reason', 'since'];

function probeLine(overrides = {}) {
  return JSON.stringify({
    ts: Date.now(),
    secure: false,
    desktop: 'Default',
    reason: 'default',
    error: 0,
    ...overrides,
  });
}

function winlogonLine(overrides = {}) {
  return probeLine({ secure: true, desktop: 'Winlogon', reason: 'winlogon', error: 0, ...overrides });
}

function accessDeniedLine(overrides = {}) {
  return probeLine({ secure: true, desktop: null, reason: 'access-denied', error: 5, ...overrides });
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  return child;
}

function fakeEvents() {
  const added = [];
  return {
    added,
    add(event) {
      added.push(event);
      return event;
    },
  };
}

/* ---------------- parseProbeLine ---------------- */

test('parseProbeLine 接受 Default / Winlogon / access-denied / unknown', () => {
  const now = Date.now();
  assert.deepEqual(parseProbeLine(probeLine({ ts: now })), {
    ts: now,
    secure: false,
    desktop: 'Default',
    reason: 'default',
    error: 0,
  });
  assert.deepEqual(parseProbeLine(winlogonLine({ ts: now })), {
    ts: now,
    secure: true,
    desktop: 'Winlogon',
    reason: 'winlogon',
    error: 0,
  });
  assert.deepEqual(parseProbeLine(accessDeniedLine({ ts: now })), {
    ts: now,
    secure: true,
    desktop: null,
    reason: 'access-denied',
    error: 5,
  });
  // unknown：保留探针给出的桌面名，secure 归一为 false（消费者不会据此改状态）。
  assert.deepEqual(parseProbeLine(probeLine({ ts: now, secure: true, desktop: 'Disconnect', reason: 'unknown' })), {
    ts: now,
    secure: false,
    desktop: 'Disconnect',
    reason: 'unknown',
    error: 0,
  });
  // 空字符串桌面名（旧探针把 $null 绑成 ""）与 null 等价，都表示「拿不到桌面名」。
  assert.deepEqual(parseProbeLine(probeLine({ ts: now, secure: true, desktop: '', reason: 'access-denied', error: 5 })), {
    ts: now,
    secure: true,
    desktop: null,
    reason: 'access-denied',
    error: 5,
  });
});

test('parseProbeLine 容忍行尾空白与 CRLF', () => {
  assert.notEqual(parseProbeLine(`${probeLine()}\r\n`), null);
  assert.notEqual(parseProbeLine(`  ${probeLine()}  `), null);
});

test('parseProbeLine 拒绝格式不合法的行（调用方忽略）', () => {
  const bad = [
    null,
    undefined,
    42,
    '',
    '   ',
    'not json',
    '[]',
    '{"ts":1}',
    JSON.stringify({ ts: 1, secure: 'false', desktop: 'Default', reason: 'default', error: 0 }),
    JSON.stringify({ ts: '1', secure: false, desktop: 'Default', reason: 'default', error: 0 }),
    JSON.stringify({ ts: 1, secure: false, desktop: 5, reason: 'default', error: 0 }),
    JSON.stringify({ ts: 1, secure: false, desktop: 'Default', reason: 'default', error: -1 }),
    JSON.stringify({ ts: 1, secure: false, desktop: 'Default', reason: 'default', error: 1.5 }),
    JSON.stringify({ ts: 1, secure: false, desktop: 'Default', reason: 'bogus', error: 0 }),
    JSON.stringify({ ts: 0, secure: false, desktop: 'Default', reason: 'default', error: 0 }),
    // reason 与 secure 自相矛盾
    JSON.stringify({ ts: 1, secure: false, desktop: 'Winlogon', reason: 'winlogon', error: 0 }),
    JSON.stringify({ ts: 1, secure: true, desktop: 'Default', reason: 'default', error: 0 }),
    `{"ts":1,"secure":false,"desktop":"${'x'.repeat(1200)}","reason":"default","error":0}`,
  ];
  for (const line of bad) {
    assert.equal(parseProbeLine(line), null, `应当拒绝：${String(line).slice(0, 80)}`);
  }
});

/* ---------------- SecureDesktopTracker ---------------- */

test('首快照形状固定且默认非激活', () => {
  const tracker = new SecureDesktopTracker({ now: () => 1000 });
  const snapshot = tracker.snapshot();
  assert.deepEqual(Object.keys(snapshot).sort(), SNAPSHOT_KEYS);
  assert.deepEqual(snapshot, defaultSecureDesktopSnapshot());
});

test('去抖：单个 Winlogon 样本不切换，连续两个才激活并发一次事件', () => {
  const transitions = [];
  const tracker = new SecureDesktopTracker({
    now: () => 5000,
    onTransition: (previous, next) => transitions.push([previous.active, next.active]),
  });
  const sample = parseProbeLine(winlogonLine());

  tracker.feed(sample, 5000);
  assert.equal(tracker.snapshot().active, false);
  assert.equal(transitions.length, 0);
  assert.match(String(tracker.snapshot().checkedAt), /^\d{4}-\d{2}-\d{2}T/);

  tracker.feed(sample, 5250);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.active, true);
  assert.equal(snapshot.desktop, 'Winlogon');
  assert.equal(snapshot.reason, 'winlogon');
  assert.equal(snapshot.error, 0);
  assert.notEqual(snapshot.since, null);
  assert.deepEqual(transitions, [[false, true]]);

  // 同向样本不重复发事件
  tracker.feed(sample, 5500);
  assert.equal(transitions.length, 1);
});

test('去抖：安全桌面结束后连续两个 Default 样本才恢复', () => {
  const transitions = [];
  const tracker = new SecureDesktopTracker({
    now: () => 8000,
    onTransition: (previous, next) => transitions.push([previous.active, next.active]),
  });
  const secureSample = parseProbeLine(winlogonLine());
  const normalSample = parseProbeLine(probeLine());
  tracker.feed(secureSample, 8000);
  tracker.feed(secureSample, 8250);
  assert.equal(tracker.snapshot().active, true);
  const since = tracker.snapshot().since;

  tracker.feed(normalSample, 8500);
  assert.equal(tracker.snapshot().active, true);
  tracker.feed(normalSample, 11000);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.active, false);
  assert.equal(snapshot.reason, 'default');
  assert.equal(snapshot.desktop, 'Default');
  assert.notEqual(snapshot.since, since);
  assert.deepEqual(transitions, [
    [false, true],
    [true, false],
  ]);
});

test('access-denied 样本按安全桌面处理（desktop 未知、error=5）', () => {
  const tracker = new SecureDesktopTracker({ now: () => 1000 });
  const sample = parseProbeLine(accessDeniedLine());
  tracker.feed(sample, 1000);
  tracker.feed(sample, 1250);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.active, true);
  assert.equal(snapshot.desktop, null);
  assert.equal(snapshot.reason, 'access-denied');
  assert.equal(snapshot.error, 5);
});

test('unknown 样本保持上一状态，不重置去抖计数', () => {
  const transitions = [];
  const tracker = new SecureDesktopTracker({
    now: () => 2000,
    onTransition: (previous, next) => transitions.push([previous.active, next.active]),
  });
  const unknownSample = parseProbeLine(probeLine({ secure: false, desktop: null, reason: 'unknown', error: 2 }));
  tracker.feed(unknownSample, 2000);
  tracker.feed(unknownSample, 2250);
  assert.equal(tracker.snapshot().active, false);
  assert.equal(tracker.snapshot().reason, 'unknown');

  const secureSample = parseProbeLine(winlogonLine());
  tracker.feed(secureSample, 2500);
  tracker.feed(unknownSample, 2600); // unknown 不计入反证
  tracker.feed(secureSample, 2750);
  assert.equal(tracker.snapshot().active, true);
  assert.deepEqual(transitions, [[false, true]]);
});

test('单样本抖动不会切换状态', () => {
  const tracker = new SecureDesktopTracker({ now: () => 3000 });
  const secureSample = parseProbeLine(winlogonLine());
  const normalSample = parseProbeLine(probeLine());
  tracker.feed(secureSample, 3000);
  tracker.feed(normalSample, 3250); // 与当前状态一致 -> 清空待定
  tracker.feed(normalSample, 3500);
  assert.equal(tracker.snapshot().active, false);
});

test('不合法样本被忽略且不影响快照', () => {
  const tracker = new SecureDesktopTracker({ now: () => 4000 });
  const before = tracker.snapshot();
  tracker.feed(null, 4000);
  tracker.feed({ reason: 'bogus' }, 4000);
  assert.deepEqual(tracker.snapshot(), before);
});

test('markUnavailable 降级：active=false、reason=unavailable、不发「已结束」迁移', () => {
  const transitions = [];
  const tracker = new SecureDesktopTracker({
    now: () => 5000,
    onTransition: (previous, next) => transitions.push([previous.active, next.active]),
  });
  const secureSample = parseProbeLine(winlogonLine());
  tracker.feed(secureSample, 5000);
  tracker.feed(secureSample, 5250);
  const since = tracker.snapshot().since;
  assert.equal(tracker.snapshot().active, true);

  tracker.markUnavailable(6000);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.active, false);
  assert.equal(snapshot.reason, 'unavailable');
  assert.equal(snapshot.desktop, null);
  assert.equal(snapshot.since, since);
  assert.equal(transitions.length, 1);
});

test('stableSamples=1 时单样本立即切换', () => {
  const tracker = new SecureDesktopTracker({ stableSamples: 1, now: () => 7000 });
  tracker.feed(parseProbeLine(winlogonLine()), 7000);
  assert.equal(tracker.snapshot().active, true);
});

/* ---------------- SecureDesktopMonitor ---------------- */

test('monitor：连续两个 Winlogon 行 -> active + 事件；恢复后写「已结束」事件', () => {
  const events = fakeEvents();
  const child = fakeChild();
  const monitor = new SecureDesktopMonitor({
    probePath: DEFAULT_PROBE_PATH,
    platform: 'win32',
    spawnFn: () => child,
    eventStore: events,
  });
  monitor.start();
  assert.equal(monitor.snapshot().active, false);

  const secureLine = winlogonLine();
  child.stdout.emit('data', Buffer.from(`${secureLine}\n`));
  assert.equal(monitor.snapshot().active, false);
  child.stdout.emit('data', Buffer.from(`${secureLine}\n`));
  assert.equal(monitor.snapshot().active, true);
  assert.equal(monitor.snapshot().reason, 'winlogon');
  assert.deepEqual(
    events.added.filter((event) => event.message.includes('安全桌面')).map((event) => [event.level, event.message]),
    [['warn', '检测到安全桌面（UAC/锁屏）']],
  );

  // 一段被拆分成多块的 stdout + 一行垃圾数据都应被正确处理
  const normalLine = probeLine();
  child.stdout.emit('data', Buffer.from('not a json line\n{"broken":'));
  child.stdout.emit('data', Buffer.from(`${normalLine.slice(0, 20)}`));
  child.stdout.emit('data', Buffer.from(`${normalLine.slice(20)}\r\n${normalLine}\n${normalLine}\n`));
  assert.equal(monitor.snapshot().active, false);
  assert.deepEqual(
    events.added
      .filter((event) => event.message.includes('安全桌面'))
      .map((event) => [event.level, event.message]),
    [
      ['warn', '检测到安全桌面（UAC/锁屏）'],
      ['info', '安全桌面已结束'],
    ],
  );

  monitor.stop();
  assert.equal(monitor.snapshot().reason, 'unavailable');
  assert.equal(child.killed, true);
});

test('monitor：unknown 行（secure:true）不激活提示条，保持上一状态', () => {
  const events = fakeEvents();
  const child = fakeChild();
  const monitor = new SecureDesktopMonitor({
    probePath: DEFAULT_PROBE_PATH,
    platform: 'win32',
    spawnFn: () => child,
    eventStore: events,
  });
  monitor.start();
  const unknownLine = probeLine({ secure: true, desktop: 'Disconnect', reason: 'unknown' });
  child.stdout.emit('data', Buffer.from(`${unknownLine}\n${unknownLine}\n${unknownLine}\n`));
  assert.equal(monitor.snapshot().active, false);
  assert.equal(monitor.snapshot().reason, 'unknown');
  assert.equal(
    events.added.filter((event) => event.message.includes('安全桌面')).length,
    0,
    'unknown 不应触发提示条事件',
  );
  monitor.stop();
});

test(
  'PowerShell 探针：null 桌面名输出 "desktop":null，真实桌面样本可被解析',
  { skip: process.platform !== 'win32' },
  () => {
    const quoted = DEFAULT_PROBE_PATH.replace(/'/g, "''");
    const command = [
      `. '${quoted}'`,
      `Write-Output ('{"ts":1,"secure":true,"desktop":' + (ConvertTo-JsonString $null) + ',"reason":"access-denied","error":5}')`,
      'Write-Output (Get-DesktopSample)',
    ].join('; ');
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 },
    );
    const lines = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    assert.equal(lines.length, 2, `探针应输出 2 行，实际：${output}`);

    // 1) access-denied 时 desktop 必须是 JSON null，不能是空字符串
    assert.match(lines[0], /"desktop":null/);
    assert.deepEqual(parseProbeLine(lines[0]), {
      ts: 1,
      secure: true,
      desktop: null,
      reason: 'access-denied',
      error: 5,
    });

    // 2) 当前输入桌面的真实样本必须能通过解析（Default 或锁屏场景均可）
    const live = parseProbeLine(lines[1]);
    assert.notEqual(live, null, `无法解析真实样本：${lines[1]}`);
    assert.deepEqual(Object.keys(JSON.parse(lines[1])).sort(), ['desktop', 'error', 'reason', 'secure', 'ts']);
    if (live.reason === 'default') assert.equal(live.desktop, 'Default');
    if (live.reason === 'winlogon') assert.equal(live.desktop, 'Winlogon');
  },
);

test('monitor：故障恢复后写「已恢复」事件，且同一故障阶段不重复写降级事件', () => {
  const events = fakeEvents();
  const children = [];
  const monitor = new SecureDesktopMonitor({
    probePath: DEFAULT_PROBE_PATH,
    platform: 'win32',
    spawnFn: () => {
      const child = fakeChild();
      children.push(child);
      return child;
    },
    eventStore: events,
  });
  monitor.start();
  assert.equal(children.length, 1);
  const secureLine = winlogonLine();
  children[0].stdout.emit('data', Buffer.from(`${secureLine}\n${secureLine}\n`));
  assert.equal(monitor.snapshot().active, true);

  // 第一次故障：写一条降级事件
  children[0].emit('exit', 1, null);
  assert.equal(monitor.snapshot().reason, 'unavailable');
  const warnings = () =>
    events.added.filter((event) => event.level === 'warn' && event.message.includes('安全桌面检测不可用')).length;
  assert.equal(warnings(), 1);

  // 重启后又失败（还没有任何有效样本）：不重复写降级事件
  monitor.spawnProbe();
  assert.equal(children.length, 2);
  children[1].emit('exit', 1, null);
  assert.equal(warnings(), 1);

  // 再次重启并收到有效样本：写「已恢复」，状态回到 default
  monitor.spawnProbe();
  assert.equal(children.length, 3);
  const normalLine = probeLine();
  children[2].stdout.emit('data', Buffer.from(`${normalLine}\n${normalLine}\n`));
  assert.equal(monitor.snapshot().active, false);
  assert.equal(monitor.snapshot().reason, 'default');
  assert.ok(events.added.some((event) => event.level === 'info' && event.message === '安全桌面检测已恢复'));
  monitor.stop();
});

test('monitor：探针退出后降级为 unavailable 且不抛错', () => {
  const events = fakeEvents();
  const child = fakeChild();
  const monitor = new SecureDesktopMonitor({
    probePath: DEFAULT_PROBE_PATH,
    platform: 'win32',
    spawnFn: () => child,
    eventStore: events,
  });
  monitor.start();
  const secureLine = winlogonLine();
  child.stdout.emit('data', Buffer.from(`${secureLine}\n${secureLine}\n`));
  assert.equal(monitor.snapshot().active, true);

  child.emit('exit', 1, null);
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.active, false);
  assert.equal(snapshot.reason, 'unavailable');
  assert.ok(
    events.added.some((event) => event.level === 'warn' && event.message.includes('安全桌面检测不可用')),
    '应写入降级事件',
  );
  monitor.stop();
});

test('monitor：spawn 抛错时安全降级，start/stop 均不抛错', () => {
  const monitor = new SecureDesktopMonitor({
    probePath: DEFAULT_PROBE_PATH,
    platform: 'win32',
    spawnFn: () => {
      throw new Error('spawn boom');
    },
  });
  assert.doesNotThrow(() => monitor.start());
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.active, false);
  assert.equal(snapshot.reason, 'unavailable');
  assert.equal(snapshot.desktop, null);
  assert.doesNotThrow(() => monitor.stop());
  assert.doesNotThrow(() => monitor.stop());
});

test('monitor：探针脚本缺失时降级，不抛错', () => {
  const monitor = new SecureDesktopMonitor({
    probePath: path.join(os.tmpdir(), `poca-missing-probe-${Date.now()}.ps1`),
    platform: 'win32',
    spawnFn: () => {
      throw new Error('不应被调用');
    },
  });
  assert.doesNotThrow(() => monitor.start());
  assert.equal(monitor.snapshot().reason, 'unavailable');
  monitor.stop();
});

test('monitor：非 Windows 平台降级', () => {
  const monitor = new SecureDesktopMonitor({
    platform: 'linux',
    spawnFn: () => {
      throw new Error('不应被调用');
    },
  });
  assert.doesNotThrow(() => monitor.start());
  assert.equal(monitor.snapshot().reason, 'unavailable');
  monitor.stop();
});
