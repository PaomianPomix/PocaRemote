// 校验：真实会话指标的解析 + 采样（用最小 StateCollector 夹具，不启动真实被控端）。
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const parsers = await import(pathToFileURL('lib/parsers.mjs').href);
const { StateCollector } = await import(pathToFileURL('lib/state.mjs').href);

let failures = 0;
const check = (ok, name, detail) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

// ---- 1) sunshine.log 解析 ----
const statePath = `${process.env.LOCALAPPDATA}\\PocaRemote\\AccountHost\\sunshine.log`;
const real = readFileSync(statePath, 'utf8').split(/\r?\n/);
const fixture = [
  '[2026-11-23 23:00:01.000]: Info: New streaming session started [active sessions: 1]',
  '[2026-11-23 23:00:01.100]: Info: CLIENT CONNECTED',
  '[2026-11-23 23:00:02.000]: Info: Streaming bitrate is 10000000',
  '[2026-11-23 23:00:02.100]: Info: Requested frame rate [60/1 exactly 60 fps]',
  '[2026-11-23 23:00:03.000]: Info: Streaming bitrate is 12000000',
  '[2026-11-23 23:00:04.000]: Info: Requested frame rate [120fps]',
];

const realParsed = parsers.parseSunshineLogLines(real);
check(realParsed.bitrateKbps === null && realParsed.fps === null, '真实日志的启动探测行不算会话指标');
const sessionParsed = parsers.parseSunshineLogLines(fixture);
check(sessionParsed.bitrateKbps === 12000 && sessionParsed.fps === 120, '会话内取最后码率/帧率', JSON.stringify(sessionParsed.bitrateKbps) + ' / ' + sessionParsed.fps);
const endedParsed = parsers.parseSunshineLogLines([
  ...fixture,
  '[2026-11-23 23:00:09.000]: Info: CLIENT DISCONNECTED',
]);
check(endedParsed.bitrateKbps === null && endedParsed.fps === null, '断开后清空指标');

// ---- 2) 会话构建 + 采样 ----
const runtime = { dryRun: false, paths: {}, settings: {}, events: { list: () => [] } };
const collector = new StateCollector({ runtime, controller: { snapshot: () => ({}) } });
collector.cache.agentParsed = parsers.parseAgentLogLines([
  '2026/11/23 23:00:01 [session] installed id=42',
  '2026/11/23 23:00:01 [p2p] id=42 path=direct ready',
]);
collector.cache.sunshineParsed = sessionParsed;
collector.cache.grant = { exists: true, meta: { sessionId: 42, expiresAt: Math.floor(Date.now() / 1000) + 540 } };
const snap = { phase: 'online', componentStates: { agent: 'running' }, managedPids: {}, componentDetails: {} };

const session = collector.buildSession(snap);
check(session.active === true, '有票据 + agent 运行时会话激活');
check(session.metrics.bitrateKbps === 12000 && session.metrics.fps === 120 && session.metrics.rttMs === null, '指标进入 state.session.metrics', JSON.stringify(session.metrics));
check(session.metricsHistory.length === 1 && session.metricsHistory[0].bitrateKbps === 12000, '首次采样写入 metricsHistory', JSON.stringify(session.metricsHistory[0]?.bitrateKbps));
const again = collector.buildSession(snap);
check(again.metricsHistory.length === 1, '2s 内重复读取不重复采样');
collector.metricsSampleAt = 0; // 模拟 2s 窗口过去
const third = collector.buildSession(snap);
check(third.metricsHistory.length === 2, '跨窗口后追加采样点');

// 换会话：历史清零
collector.cache.agentParsed = parsers.parseAgentLogLines([
  '2026/11/23 23:10:00 [session] installed id=43',
]);
collector.cache.grant = { exists: true, meta: { sessionId: 43, expiresAt: Math.floor(Date.now() / 1000) + 540 } };
const next = collector.buildSession(snap);
check(next.metricsHistory.length === 1 && next.id === 43, '换会话后历史清零并重新采样');

// 无票据：会话不激活、指标为空
collector.cache.grant = { exists: false, meta: { sessionId: null, expiresAt: null } };
const offline = collector.buildSession(snap);
check(offline.active === false && offline.metrics.bitrateKbps === null, '无票据时不展示会话与指标');

process.exitCode = failures ? 1 : 0;
