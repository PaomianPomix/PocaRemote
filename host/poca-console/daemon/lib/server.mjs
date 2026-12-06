// 本地 HTTP 服务：契约端点、SSE、静态资源（web/dist，SPA fallback）、
// Origin/CSRF 校验、--dev CORS、单实例端口冲突提示。
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEV_ORIGIN,
  MAX_BODY_BYTES,
  allowedOrigins,
  applySettingsPatch,
  saveSettings,
  settingsForApi,
} from './settings.mjs';
import { enrollDevice, readEnrollmentFile } from './account.mjs';
import { ensureSunshineConf, writeAudioTakeoverPolicy } from './bootstrap.mjs';
import { isAutoStartEnabled, setAutoStart } from './autostart.mjs';
import { HttpError, errorText, statSafe } from './util.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

const API_PATHS = new Map([
  ['/api/healthz', ['GET']],
  ['/api/state', ['GET']],
  ['/api/console/quit', ['POST']],
  ['/api/logs', ['GET']],
  ['/api/events', ['GET']],
  ['/api/settings', ['GET', 'PUT']],
  ['/api/account', ['GET']],
  ['/api/account/enroll', ['POST']],
  ['/api/host/start', ['POST']],
  ['/api/host/stop', ['POST']],
  ['/api/guard/probe', ['POST']],
  ['/api/driver', ['GET']],
  ['/api/driver/download', ['POST']],
  ['/api/driver/install', ['POST']],
  ['/api/driver/enable', ['POST']],
  ['/api/driver/disable', ['POST']],
  ['/api/driver/refresh', ['POST']],
  ['/api/driver/simulate', ['POST']],
  ['/api/display/mode', ['POST']],
  ['/api/service/check', ['POST']],
  ['/api/session/disconnect', ['POST']],
  // 服务端管理（管理员视角）：会话 + 账号服务管理 API 的本地代理。
  ['/api/admin/session', ['GET']],
  ['/api/admin/login', ['POST']],
  ['/api/admin/logout', ['POST']],
  ['/api/admin/users', ['GET', 'POST']],
  ['/api/admin/groups', ['GET', 'POST']],
  ['/api/admin/devices', ['GET']],
  ['/api/admin/capabilities', ['GET']],
  ['/api/admin/audit', ['GET']],
  ['/api/admin/sessions', ['GET']],
]);

const LOG_SOURCES = new Set(['sunshine', 'agent', 'guard', 'console']);

function isAllowedOrigin(runtime, origin) {
  if (typeof origin !== 'string' || !origin) return false;
  return allowedOrigins(runtime.consolePort, runtime.devMode).has(origin.toLowerCase());
}

function applyCorsHeaders(res, runtime, req) {
  if (!runtime.devMode) return;
  const origin = req.headers.origin;
  if (!isAllowedOrigin(runtime, origin)) return;
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-max-age', '600');
}

/** 动作接口校验：Origin 缺失放行；存在必须命中允许来源；Sec-Fetch-Site 只允许 same-origin/none。 */
function checkActionOrigin(req, runtime) {
  const origin = req.headers.origin;
  if (origin) {
    if (!isAllowedOrigin(runtime, origin)) {
      throw new HttpError(403, 'forbidden_origin', `Origin 不被允许：${origin}`);
    }
    return;
  }
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') {
    throw new HttpError(403, 'forbidden_origin', `Sec-Fetch-Site 不被允许：${site}`);
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, error) {
  if (res.headersSent) {
    try {
      res.destroy();
    } catch {
      /* ignore */
    }
    return;
  }
  if (error instanceof HttpError) {
    sendJson(res, error.status, { error: { code: error.code, message: error.message } });
    return;
  }
  const message = errorText(error) || '内部错误';
  process.stderr.write(`[console] 未处理错误：${message}\n`);
  sendJson(res, 500, { error: { code: 'internal_error', message: '控制台内部错误' } });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'body_too_large', '请求体超过 1MB');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad_request', '请求体必须是合法 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'bad_request', '请求体必须是 JSON 对象');
  }
  return parsed;
}

function placeholderPage() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PocaRemote 控制台</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #F0FAFC;
         color: #203137; font: 14px/1.7 "Inter","Segoe UI Variable","Microsoft YaHei UI",sans-serif; }
  main { max-width: 560px; padding: 32px; background: #FFFFFF; border: 1px solid #DEEBF1; border-radius: 14px; }
  h1 { margin: 0 0 8px; font-size: 20px; color: #3A5B6E; }
  p { margin: 8px 0; color: #495D65; }
  code, pre { font-family: "Cascadia Code",Consolas,monospace; background: #E8F3F7; border-radius: 3px; }
  pre { padding: 10px 12px; overflow: auto; }
  a { color: #3E6D84; }
</style>
</head>
<body>
<main>
  <h1>PocaRemote 控制台</h1>
  <p>前端尚未构建：<code>host/poca-console/web/dist</code> 不存在。</p>
  <pre>cd host/poca-console/web
pnpm install
pnpm build</pre>
  <p>构建完成后刷新本页；守护进程接口仍可直接访问 <a href="/api/state">/api/state</a>。</p>
</main>
</body>
</html>`;
}

async function serveStatic(req, res, runtime, pathname, method) {
  const root = path.resolve(runtime.paths.distDir);
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'bad_request', '非法路径');
  }
  const target = path.resolve(root, decoded.replace(/^\/+/, ''));
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new HttpError(400, 'bad_request', '非法路径');
  }
  const accept = String(req.headers.accept ?? '');
  const htmlRequest = decoded === '/' || !path.extname(decoded) || accept.includes('text/html');
  let file = target;
  let stat = await statSafe(file);
  if (stat?.isDirectory()) {
    file = path.join(file, 'index.html');
    stat = await statSafe(file);
  }
  if (!stat?.isFile()) {
    if (!htmlRequest) throw new HttpError(404, 'not_found', '资源不存在');
    const index = path.join(root, 'index.html');
    const indexStat = await statSafe(index);
    if (indexStat?.isFile()) {
      file = index;
      stat = indexStat;
    } else {
      const body = placeholderPage();
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }
  }
  let data;
  try {
    data = await fs.readFile(file);
  } catch {
    throw new HttpError(404, 'not_found', '资源不存在');
  }
  const headers = {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': data.length,
    'x-content-type-options': 'nosniff',
    'cache-control': file === path.join(root, 'index.html') ? 'no-cache' : 'public, max-age=3600',
  };
  if (method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  res.end(data);
}

function handleEvents(req, res, collector) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-content-type-options': 'nosniff',
  });
  let closed = false;
  let tick = null;
  let heartbeat = null;
  let beats = 0;
  function cleanup() {
    if (closed) return;
    closed = true;
    if (tick) clearInterval(tick);
    if (heartbeat) clearInterval(heartbeat);
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
  function send() {
    if (closed) return;
    try {
      res.write(`event: state\ndata: ${JSON.stringify(collector.getState())}\n\n`);
    } catch {
      cleanup();
    }
  }
  res.write('retry: 1000\n\n');
  send();
  tick = setInterval(send, 1000);
  tick.unref?.();
  heartbeat = setInterval(() => {
    if (closed) return;
    beats += 1;
    try {
      res.write(`: ping ${beats}\n\n`);
    } catch {
      cleanup();
    }
  }, 15000);
  heartbeat.unref?.();
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
}

async function handleStart(req, controller, collector) {
  const body = await readJsonBody(req);
  if (Object.hasOwn(body, 'allowPrivacy') && typeof body.allowPrivacy !== 'boolean') {
    throw new HttpError(400, 'bad_request', 'allowPrivacy 必须是布尔值');
  }
  if (Object.hasOwn(body, 'displayMode') && typeof body.displayMode !== 'string') {
    throw new HttpError(400, 'invalid_mode', 'displayMode 必须是 physical / virtual / privacy');
  }
  const result = await controller.start({
    displayMode: body.displayMode,
    allowPrivacy: body.allowPrivacy === true,
  });
  await collector.refreshNow().catch(() => {});
  return result;
}

async function handleStop(runtime, controller, collector) {
  // 手动下线要同时撤销还在等待中的自动上线重试，否则 20s 后又被拉起来。
  runtime.autoOnline?.cancel('手动下线');
  const result = await controller.stop();
  await collector.refreshNow().catch(() => {});
  return result;
}

async function handleDisplayMode(req, runtime, collector, controller) {
  const body = await readJsonBody(req);
  const mode = body.mode;
  if (mode !== 'physical' && mode !== 'virtual' && mode !== 'privacy') {
    throw new HttpError(400, 'invalid_mode', 'mode 必须是 physical / virtual / privacy');
  }
  const result = await controller.setDisplayMode(mode);
  collector.setDisplayMode(mode);
  await collector.refreshNow().catch(() => {});
  return result;
}

function requireDriver(runtime) {
  if (!runtime.driver) throw new HttpError(500, 'driver_unavailable', '驱动管理未初始化');
  return runtime.driver;
}

async function handleDriverGet(runtime, collector) {
  requireDriver(runtime);
  return { ok: true, driver: collector.getState().driver };
}

async function handleDriverDownload(req, runtime) {
  const body = await readJsonBody(req);
  if (Object.hasOwn(body, 'force') && typeof body.force !== 'boolean') {
    throw new HttpError(400, 'bad_request', 'force 必须是布尔值');
  }
  if (Object.hasOwn(body, 'source') && body.source !== null && typeof body.source !== 'string') {
    throw new HttpError(400, 'invalid_source', 'source 必须是 auto / direct / mirror 或 mirror:<镜像 id>');
  }
  return requireDriver(runtime).download({ force: Boolean(body.force), source: body.source ?? null });
}

async function handleDriverInstall(req, runtime) {
  const body = await readJsonBody(req);
  if (Object.hasOwn(body, 'download') && typeof body.download !== 'boolean') {
    throw new HttpError(400, 'bad_request', 'download 必须是布尔值');
  }
  return requireDriver(runtime).install({ download: body.download !== false });
}

async function handleDriverStateAction(runtime, action) {
  const driver = requireDriver(runtime);
  if (action === 'enable') return driver.enable();
  if (action === 'disable') return driver.disable();
  if (action === 'refresh') return driver.refreshNow();
  throw new HttpError(404, 'not_found', `未知驱动动作：${action}`);
}

async function handleDriverSimulate(req, runtime, collector) {
  const body = await readJsonBody(req);
  const result = await requireDriver(runtime).simulate(body);
  await collector.refreshNow().catch(() => {});
  return { ...result, driver: collector.getState().driver };
}

async function handleDisconnect(runtime, collector, controller) {
  if (runtime.dryRun) {
    const result = await controller.disconnect();
    await collector.refreshNow().catch(() => {});
    return result;
  }
  let removed = false;
  try {
    await fs.unlink(runtime.paths.grantFile);
    removed = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw new HttpError(500, 'disconnect_failed', '无法清理会话票据');
  }
  runtime.events.add({
    source: 'console',
    level: 'info',
    message: removed ? '已清理会话票据（Sunshine 断开依赖上游能力）' : '当前没有会话票据',
  });
  await collector.refreshNow().catch(() => {});
  return { ok: true };
}

async function handleGetLogs(url, collector) {
  const source = url.searchParams.get('source') ?? 'agent';
  if (!LOG_SOURCES.has(source)) throw new HttpError(400, 'invalid_source', `未知日志来源：${source}`);
  const rawLines = url.searchParams.get('lines');
  let lines = 200;
  if (rawLines != null && rawLines !== '') {
    const parsed = Number(rawLines);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2000) {
      throw new HttpError(400, 'invalid_lines', 'lines 必须是 1..2000 的整数');
    }
    lines = parsed;
  }
  return collector.getLogs(source, lines);
}

async function handleSettingsPut(req, runtime, collector) {
  const body = await readJsonBody(req);
  const next = applySettingsPatch(runtime.settings, body);
  const autoStartChanged = body.autoStart !== undefined && Boolean(body.autoStart) !== Boolean(runtime.settings.autoStart);
  const autoOnlineChanged =
    Object.hasOwn(body, 'autoOnline') && Boolean(next.autoOnline) !== Boolean(runtime.settings.autoOnline);
  const audioTakeoverChanged =
    Object.hasOwn(body, 'audioTakeover') && Boolean(next.audioTakeover) !== Boolean(runtime.settings.audioTakeover);
  let autoStartActive = runtime.dryRun ? false : await isAutoStartEnabled();
  if (autoStartChanged) {
    try {
      const result = await setAutoStart(Boolean(body.autoStart), { dryRun: runtime.dryRun });
      autoStartActive = result.autoStartActive;
      runtime.events.add({
        source: 'console',
        level: 'info',
        message: result.dryRun ? '开机自启（模拟）' : `开机自启已${result.autoStartActive ? '启用' : '停用'}`,
      });
    } catch (error) {
      throw new HttpError(500, 'autostart_failed', `开机自启设置失败：${errorText(error)}`);
    }
  }
  if (audioTakeoverChanged) {
    // 先落策略文件再保存设置：写不进去就整体失败，避免界面显示已关闭而串流仍接管音频。
    try {
      await writeAudioTakeoverPolicy(runtime.paths.audioPolicyFile, next.audioTakeover !== false);
    } catch (error) {
      throw new HttpError(500, 'audio_policy_failed', `音频接管设置写入失败：${errorText(error)}`);
    }
  }
  await saveSettings(runtime.paths, next);
  runtime.settings = next;
  // 自动上线只在 daemon 启动时排期：这里只处理「关闭」——撤销还在等待中的那次尝试，
  // 避免用户关掉开关后控制台仍自动上线。开启要等下次启动控制台生效（事件里写一次）。
  if (autoOnlineChanged) {
    if (next.autoOnline) {
      runtime.events.add({
        source: 'console',
        level: 'info',
        message: '启动后自动上线已开启（下次启动控制台生效）',
      });
    } else {
      runtime.autoOnline?.cancel('设置已关闭自动上线');
      runtime.events.add({
        source: 'console',
        level: 'info',
        message: '启动后自动上线已关闭',
      });
    }
  }
  if (audioTakeoverChanged) {
    runtime.events.add({
      source: 'console',
      level: 'info',
      message: `音频接管已${next.audioTakeover === false ? '关闭（保留本机声音）' : '开启'}（下次串流生效）`,
    });
  }
  // 服务端地址变更后，已登录/已保存的管理员令牌不能继续发往新地址：主动失效并提示重登。
  if (runtime.admin && Object.hasOwn(body, 'serverUrl')) {
    await runtime.admin.onServerUrlChanged(next.serverUrl).catch(() => {});
  }
  runtime.events.add({ source: 'console', level: 'info', message: '设置已保存' });
  collector.notifySettingsChanged();
  collector.refreshNow().catch(() => {});
  return { ...settingsForApi(next), autoStartActive };
}

async function handleAccountGet(runtime) {
  const enrollment = runtime.dryRun ? runtime.dryEnrollment : await readEnrollmentFile(runtime.paths);
  if (!enrollment) return { enrolled: false, device: null };
  return {
    enrolled: true,
    device: { id: String(enrollment.id), service: enrollment.service, name: runtime.settings.deviceName ?? null },
  };
}

async function handleEnroll(req, runtime, collector) {
  const body = await readJsonBody(req);
  const serviceUrl = body.serviceUrl;
  const account = body.account;
  const password = body.password;
  const deviceName = body.deviceName ?? runtime.settings.deviceName ?? 'PocaRemote-Host';
  if (runtime.dryRun) {
    // 模拟登记：只校验字段并更新内存，不写状态目录、不联网。
    if (
      typeof serviceUrl !== 'string' ||
      typeof account !== 'string' ||
      !account.trim() ||
      typeof password !== 'string' ||
      !password
    ) {
      throw new HttpError(400, 'bad_request', 'serviceUrl、account、password 都不能为空');
    }
    runtime.dryEnrollment = {
      id: `dry-${Date.now().toString(36)}`,
      service: serviceUrl.replace(/\/+$/, ''),
      name: String(deviceName).trim(),
    };
    runtime.settings = {
      ...runtime.settings,
      serverUrl: runtime.dryEnrollment.service,
      deviceName: runtime.dryEnrollment.name,
    };
    runtime.events.add({ source: 'console', level: 'info', message: 'dry-run：设备登记（模拟）' });
    return { ok: true, virtual: true, device: runtime.dryEnrollment };
  }
  const device = await enrollDevice(runtime.paths, { serviceUrl, account, password, deviceName });
  const wroteConf = await ensureSunshineConf(runtime.paths, runtime.settings);
  runtime.settings = { ...runtime.settings, serverUrl: device.service, deviceName: device.name };
  await saveSettings(runtime.paths, runtime.settings);
  runtime.events.add({ source: 'console', level: 'info', message: `设备登记完成（ID ${device.id}）` });
  if (wroteConf) runtime.events.add({ source: 'console', level: 'info', message: '已写入 sunshine.conf 模板' });
  collector.notifySettingsChanged();
  await collector.refreshNow().catch(() => {});
  return {
    ok: true,
    device: { id: device.id, service: device.service, name: device.name },
    wroteSunshineConf: wroteConf,
  };
}

/* ---------------- 服务端管理（管理员） ---------------- */

function requireAdminSession(runtime) {
  if (!runtime.admin) throw new HttpError(503, 'admin_unavailable', '管理员会话尚未初始化');
  return runtime.admin;
}

function adminProxy(runtime, method, apiPath, options) {
  return requireAdminSession(runtime).request(method, apiPath, options);
}

function requireBodyString(body, key, label, { max = 200 } = {}) {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'bad_request', `${label}不能为空`);
  const text = value.trim();
  if (text.length > max) throw new HttpError(400, 'bad_request', `${label}长度不能超过 ${max}`);
  return text;
}

/** 密码类字段不做 trim（允许空格参与口令），只校验非空与长度。 */
function requireBodyPassword(body, key, label) {
  const value = body[key];
  if (typeof value !== 'string' || value.length === 0) throw new HttpError(400, 'bad_request', `${label}不能为空`);
  if (value.length > 256) throw new HttpError(400, 'bad_request', `${label}长度不能超过 256`);
  return value;
}

function optionalPositiveInt(body, key, label) {
  if (!Object.hasOwn(body, key)) return undefined;
  const value = body[key];
  if (value === null) return null;
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new HttpError(400, 'bad_request', `${label}必须是正整数或 null`);
  }
  return number;
}

function parseIdValue(raw, label) {
  const number = Number(raw);
  if (!Number.isInteger(number) || number <= 0) throw new HttpError(400, 'invalid_id', `${label}必须是正整数`);
  return number;
}

function pickUser(raw) {
  return {
    id: raw?.id ?? null,
    name: typeof raw?.name === 'string' ? raw.name : null,
    role: typeof raw?.role === 'string' ? raw.role : null,
    group_id: raw?.group_id ?? null,
    group_name: typeof raw?.group_name === 'string' ? raw.group_name : null,
    disabled: Boolean(raw?.disabled),
    created_at: typeof raw?.created_at === 'number' ? raw.created_at : null,
  };
}

function pickGroup(raw) {
  return {
    id: raw?.id ?? null,
    name: typeof raw?.name === 'string' ? raw.name : null,
    parent_id: raw?.parent_id ?? null,
    user_count: typeof raw?.user_count === 'number' ? raw.user_count : 0,
  };
}

function pickDevice(raw) {
  return {
    id: raw?.id ?? null,
    owner_user_id: raw?.owner_user_id ?? null,
    owner_name: typeof raw?.owner_name === 'string' ? raw.owner_name : null,
    name: typeof raw?.name === 'string' ? raw.name : null,
    platform: typeof raw?.platform === 'string' ? raw.platform : null,
    agent_version: typeof raw?.agent_version === 'string' ? raw.agent_version : null,
    last_seen_at: typeof raw?.last_seen_at === 'number' ? raw.last_seen_at : null,
    approved: Boolean(raw?.approved),
    online: Boolean(raw?.online),
    created_at: typeof raw?.created_at === 'number' ? raw.created_at : null,
  };
}

function pickCapEntry(raw) {
  return {
    key: typeof raw?.key === 'string' ? raw.key : null,
    category: typeof raw?.category === 'string' ? raw.category : null,
    desc: typeof raw?.desc === 'string' ? raw.desc : null,
    state: typeof raw?.state === 'string' ? raw.state : 'default',
    source: typeof raw?.source === 'string' ? raw.source : '',
    effective: Boolean(raw?.effective),
  };
}

function pickAudit(raw) {
  return {
    id: raw?.id ?? null,
    ts: typeof raw?.ts === 'number' ? raw.ts : null,
    actor_user_id: raw?.actor_user_id ?? null,
    actor_name: typeof raw?.actor_name === 'string' ? raw.actor_name : null,
    action: typeof raw?.action === 'string' ? raw.action : null,
    target: typeof raw?.target === 'string' ? raw.target : null,
    detail: raw?.detail ?? null,
  };
}

function pickSession(raw) {
  return {
    id: raw?.id ?? null,
    user_id: raw?.user_id ?? null,
    user_name: typeof raw?.user_name === 'string' ? raw.user_name : null,
    client_device_id: raw?.client_device_id ?? null,
    host_device_id: raw?.host_device_id ?? null,
    scope: raw?.scope ?? null,
    expires_at: typeof raw?.expires_at === 'number' ? raw.expires_at : null,
    created_at: typeof raw?.created_at === 'number' ? raw.created_at : null,
    ended_at: raw?.ended_at ?? null,
    end_reason: typeof raw?.end_reason === 'string' ? raw.end_reason : null,
  };
}

function pickList(payload, pick) {
  return Array.isArray(payload) ? payload.filter((row) => row && typeof row === 'object').map(pick) : [];
}

async function handleAdminLogin(req, runtime) {
  const body = await readJsonBody(req);
  for (const field of ['name', 'password']) {
    if (Object.hasOwn(body, field) && typeof body[field] !== 'string') {
      throw new HttpError(400, 'bad_request', `${field} 必须是字符串`);
    }
  }
  if (Object.hasOwn(body, 'serverUrl') && body.serverUrl !== null && typeof body.serverUrl !== 'string') {
    throw new HttpError(400, 'invalid_server_url', 'serverUrl 必须是字符串');
  }
  if (Object.hasOwn(body, 'remember') && typeof body.remember !== 'boolean') {
    throw new HttpError(400, 'bad_request', 'remember 必须是布尔值');
  }
  return requireAdminSession(runtime).login({
    serverUrl: typeof body.serverUrl === 'string' ? body.serverUrl : undefined,
    name: body.name,
    password: body.password,
    remember: body.remember === true,
  });
}

async function handleAdminUsers(req, runtime, method) {
  if (method === 'GET') {
    return { ok: true, users: pickList(await adminProxy(runtime, 'GET', '/api/users'), pickUser) };
  }
  const body = await readJsonBody(req);
  const name = requireBodyString(body, 'name', '用户名', { max: 64 });
  const password = requireBodyPassword(body, 'password', '密码');
  const role = body.role === undefined || body.role === null ? 'member' : body.role;
  if (role !== 'member' && role !== 'admin') {
    throw new HttpError(400, 'invalid_role', '角色必须是 member 或 admin');
  }
  const groupId = optionalPositiveInt(body, 'group_id', 'group_id');
  const payload = { name, password, role };
  if (groupId !== undefined) payload.group_id = groupId;
  const created = await adminProxy(runtime, 'POST', '/api/users', { body: payload });
  return {
    ok: true,
    user: { id: created?.id ?? null, name: created?.name ?? name, role: created?.role ?? role },
  };
}

async function handleAdminUserItem(req, runtime, method, rawId) {
  const id = parseIdValue(rawId, '用户 ID');
  if (method === 'DELETE') {
    await adminProxy(runtime, 'DELETE', `/api/users/${id}`);
    return { ok: true };
  }
  const body = await readJsonBody(req);
  const payload = {};
  if (Object.hasOwn(body, 'role')) {
    if (body.role !== 'member' && body.role !== 'admin') {
      throw new HttpError(400, 'invalid_role', '角色必须是 member 或 admin');
    }
    payload.role = body.role;
  }
  if (Object.hasOwn(body, 'group_id')) payload.group_id = optionalPositiveInt(body, 'group_id', 'group_id');
  if (Object.hasOwn(body, 'disabled')) {
    if (typeof body.disabled !== 'boolean') throw new HttpError(400, 'bad_request', 'disabled 必须是布尔值');
    payload.disabled = body.disabled;
  }
  if (Object.hasOwn(body, 'password')) payload.password = requireBodyPassword(body, 'password', '新密码');
  if (Object.keys(payload).length === 0) {
    throw new HttpError(400, 'bad_request', '至少需要修改一个字段（role / group_id / disabled / password）');
  }
  await adminProxy(runtime, 'PATCH', `/api/users/${id}`, { body: payload });
  return { ok: true };
}

async function handleAdminGroups(req, runtime, method) {
  if (method === 'GET') {
    return { ok: true, groups: pickList(await adminProxy(runtime, 'GET', '/api/groups'), pickGroup) };
  }
  const body = await readJsonBody(req);
  const name = requireBodyString(body, 'name', '分组名', { max: 64 });
  const parentId = optionalPositiveInt(body, 'parent_id', 'parent_id');
  const payload = { name };
  if (parentId !== undefined) payload.parent_id = parentId;
  const created = await adminProxy(runtime, 'POST', '/api/groups', { body: payload });
  return { ok: true, group: { id: created?.id ?? null, name: created?.name ?? name } };
}

async function handleAdminGroupItem(req, runtime, method, rawId) {
  const id = parseIdValue(rawId, '分组 ID');
  if (method === 'DELETE') {
    await adminProxy(runtime, 'DELETE', `/api/groups/${id}`);
    return { ok: true };
  }
  const body = await readJsonBody(req);
  const payload = {};
  if (Object.hasOwn(body, 'name')) payload.name = requireBodyString(body, 'name', '分组名', { max: 64 });
  if (Object.hasOwn(body, 'parent_id')) payload.parent_id = optionalPositiveInt(body, 'parent_id', 'parent_id');
  if (Object.keys(payload).length === 0) {
    throw new HttpError(400, 'bad_request', '至少需要修改一个字段（name / parent_id）');
  }
  await adminProxy(runtime, 'PATCH', `/api/groups/${id}`, { body: payload });
  return { ok: true };
}

async function handleAdminDevices(runtime) {
  return { ok: true, devices: pickList(await adminProxy(runtime, 'GET', '/api/devices'), pickDevice) };
}

async function handleAdminDeviceItem(runtime, method, rawId, action) {
  const id = parseIdValue(rawId, '设备 ID');
  if (method === 'DELETE') {
    await adminProxy(runtime, 'DELETE', `/api/devices/${id}`);
    return { ok: true };
  }
  const result = await adminProxy(runtime, 'POST', `/api/devices/${id}/${action}`);
  return { ok: true, device: { id: result?.id ?? id, approved: Boolean(result?.approved) } };
}

async function handleAdminCapabilities(url, runtime) {
  const kind = url.searchParams.get('kind');
  const rawId = url.searchParams.get('id');
  if (kind !== 'user' && kind !== 'group' && kind !== 'device') {
    throw new HttpError(400, 'invalid_kind', 'kind 必须是 user / group / device');
  }
  if (!rawId) throw new HttpError(400, 'invalid_id', '缺少对象 ID');
  const id = parseIdValue(rawId, '对象 ID');
  const matrix = await adminProxy(runtime, 'GET', '/api/capabilities', { query: { kind, id } });
  const entries = Array.isArray(matrix?.entries) ? matrix.entries.map(pickCapEntry) : [];
  return {
    ok: true,
    capabilities: {
      subject_kind: typeof matrix?.subject_kind === 'string' ? matrix.subject_kind : kind,
      subject_id: matrix?.subject_id ?? id,
      entries,
    },
  };
}

async function handleAdminCapSet(req, runtime, { kind, id: rawId, capKey }) {
  if (kind !== 'user' && kind !== 'group' && kind !== 'device') {
    throw new HttpError(400, 'invalid_kind', 'kind 必须是 user / group / device');
  }
  if (!/^[a-z0-9_]+$/.test(capKey)) throw new HttpError(400, 'invalid_capability', '能力键不合法');
  const id = parseIdValue(rawId, '对象 ID');
  const body = await readJsonBody(req);
  if (!Object.hasOwn(body, 'allow')) {
    throw new HttpError(400, 'bad_request', 'allow 必须是 true / false / null（null = 清除覆盖）');
  }
  if (body.allow !== null && typeof body.allow !== 'boolean') {
    throw new HttpError(400, 'bad_request', 'allow 必须是 true / false / null（null = 清除覆盖）');
  }
  if (Object.hasOwn(body, 'note') && body.note !== null && (typeof body.note !== 'string' || body.note.length > 200)) {
    throw new HttpError(400, 'bad_request', 'note 必须是不超过 200 字的字符串');
  }
  const payload = { allow: body.allow };
  if (typeof body.note === 'string' && body.note) payload.note = body.note;
  const result = await adminProxy(runtime, 'PUT', `/api/capabilities/${kind}/${id}/${capKey}`, { body: payload });
  const fallback = body.allow === null ? 'default' : body.allow ? 'allow' : 'deny';
  return { ok: true, state: typeof result?.state === 'string' ? result.state : fallback };
}

async function handleAdminAudit(url, runtime) {
  const raw = url.searchParams.get('limit');
  let limit = 100;
  if (raw != null && raw !== '') {
    const number = Number(raw);
    if (!Number.isInteger(number) || number < 1 || number > 500) {
      throw new HttpError(400, 'invalid_limit', 'limit 必须是 1..500 的整数');
    }
    limit = number;
  }
  return { ok: true, audit: pickList(await adminProxy(runtime, 'GET', '/api/audit', { query: { limit } }), pickAudit) };
}

async function handleAdminSessions(runtime) {
  return { ok: true, sessions: pickList(await adminProxy(runtime, 'GET', '/api/sessions/active'), pickSession) };
}

/** 动态管理路由（路径参数）：返回 {key, params, methods}；不是管理路径返回 null。 */
function matchAdminItemRoute(pathname) {
  let match = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
  if (match) return { key: 'user-item', params: { id: match[1] }, methods: ['PATCH', 'DELETE'] };
  match = /^\/api\/admin\/groups\/([^/]+)$/.exec(pathname);
  if (match) return { key: 'group-item', params: { id: match[1] }, methods: ['PATCH', 'DELETE'] };
  match = /^\/api\/admin\/devices\/([^/]+)\/(approve|revoke)$/.exec(pathname);
  if (match) return { key: 'device-action', params: { id: match[1], action: match[2] }, methods: ['POST'] };
  match = /^\/api\/admin\/devices\/([^/]+)$/.exec(pathname);
  if (match) return { key: 'device-item', params: { id: match[1] }, methods: ['DELETE'] };
  match = /^\/api\/admin\/capabilities\/(user|group|device)\/([^/]+)\/([a-z0-9_]+)$/.exec(pathname);
  if (match) return { key: 'cap-set', params: { kind: match[1], id: match[2], capKey: match[3] }, methods: ['PUT'] };
  return null;
}

async function handleAdminItemRoute(route, req, runtime, method) {
  switch (route.key) {
    case 'user-item':
      return handleAdminUserItem(req, runtime, method, route.params.id);
    case 'group-item':
      return handleAdminGroupItem(req, runtime, method, route.params.id);
    case 'device-item':
    case 'device-action':
      return handleAdminDeviceItem(runtime, method, route.params.id, route.params.action ?? null);
    case 'cap-set':
      return handleAdminCapSet(req, runtime, route.params);
    default:
      throw new HttpError(404, 'not_found', '未知管理端点');
  }
}

export function createConsoleServer({ runtime, collector, controller }) {
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => sendError(res, error));
  });

  async function handleRequest(req, res) {
    const method = String(req.method ?? 'GET').toUpperCase();
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      throw new HttpError(400, 'bad_request', '非法 URL');
    }
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        throw new HttpError(405, 'method_not_allowed', '静态资源仅支持 GET/HEAD');
      }
      await serveStatic(req, res, runtime, pathname, method);
      return;
    }

    applyCorsHeaders(res, runtime, req);

    if (method === 'OPTIONS') {
      if (runtime.devMode && req.headers.origin && !isAllowedOrigin(runtime, req.headers.origin)) {
        throw new HttpError(403, 'forbidden_origin', `Origin 不被允许：${req.headers.origin}`);
      }
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }

    const methods = API_PATHS.get(pathname);
    const adminItem = methods ? null : matchAdminItemRoute(pathname);
    const allowed = methods ?? adminItem?.methods;
    if (!allowed) throw new HttpError(404, 'not_found', `未知端点：${method} ${pathname}`);
    if (!allowed.includes(method)) {
      res.setHeader('allow', allowed.join(', '));
      throw new HttpError(405, 'method_not_allowed', `${pathname} 仅支持 ${allowed.join('/')}`);
    }
    if (method !== 'GET') checkActionOrigin(req, runtime);

    if (adminItem) {
      sendJson(res, 200, await handleAdminItemRoute(adminItem, req, runtime, method));
      return;
    }

    switch (pathname) {
      case '/api/healthz':
        sendJson(res, 200, {
          status: 'ok',
          version: runtime.version,
          uptimeSec: Math.max(0, Math.floor((Date.now() - runtime.startedAt) / 1000)),
        });
        return;
      case '/api/state':
        sendJson(res, 200, collector.getState());
        return;
      case '/api/console/quit':
        if (typeof runtime.requestShutdown !== 'function') {
          throw new HttpError(503, 'shutdown_unavailable', '控制台守护尚未就绪');
        }
        runtime.events.add({ source: 'console', level: 'info', message: '收到退出请求（托盘/本地调用）' });
        // 先让响应完整返回，再复用 main.mjs 的优雅退出路径：下线组件、落盘事件、关闭服务。
        sendJson(res, 200, { ok: true });
        setImmediate(() => {
          Promise.resolve(runtime.requestShutdown('quit')).catch((error) => {
            process.stderr.write(`[console] 退出失败：${errorText(error)}\n`);
            process.exit(1);
          });
        });
        return;
      case '/api/logs':
        sendJson(res, 200, await handleGetLogs(url, collector));
        return;
      case '/api/events':
        handleEvents(req, res, collector);
        return;
      case '/api/settings':
        if (method === 'GET') {
          sendJson(res, 200, {
            ...settingsForApi(runtime.settings),
            autoStartActive: runtime.dryRun ? false : await isAutoStartEnabled(),
          });
          return;
        }
        sendJson(res, 200, await handleSettingsPut(req, runtime, collector));
        return;
      case '/api/account':
        sendJson(res, 200, await handleAccountGet(runtime));
        return;
      case '/api/account/enroll':
        sendJson(res, 200, await handleEnroll(req, runtime, collector));
        return;
      case '/api/host/start':
        sendJson(res, 200, await handleStart(req, controller, collector));
        return;
      case '/api/host/stop':
        sendJson(res, 200, await handleStop(runtime, controller, collector));
        return;
      case '/api/guard/probe':
        sendJson(res, 200, await collector.probeGuardNow());
        return;
      case '/api/driver':
        sendJson(res, 200, await handleDriverGet(runtime, collector));
        return;
      case '/api/driver/download':
        sendJson(res, 200, await handleDriverDownload(req, runtime));
        return;
      case '/api/driver/install':
        sendJson(res, 200, await handleDriverInstall(req, runtime));
        return;
      case '/api/driver/enable':
      case '/api/driver/disable':
      case '/api/driver/refresh':
        sendJson(res, 200, await handleDriverStateAction(runtime, pathname.slice('/api/driver/'.length)));
        return;
      case '/api/driver/simulate':
        sendJson(res, 200, await handleDriverSimulate(req, runtime, collector));
        return;
      case '/api/service/check':
        sendJson(res, 200, await collector.checkService());
        return;
      case '/api/display/mode':
        sendJson(res, 200, await handleDisplayMode(req, runtime, collector, controller));
        return;
      case '/api/session/disconnect':
        sendJson(res, 200, await handleDisconnect(runtime, collector, controller));
        return;
      case '/api/admin/session': {
        // retry=1 会触发 DPAPI 解密与一次上游 /api/me（副作用），即使是 GET 也按动作接口校验来源。
        const retry = url.searchParams.get('retry') === '1';
        if (retry) {
          checkActionOrigin(req, runtime);
        }
        sendJson(res, 200, await requireAdminSession(runtime).session({ retry }));
        return;
      }
      case '/api/admin/login':
        sendJson(res, 200, await handleAdminLogin(req, runtime));
        return;
      case '/api/admin/logout':
        sendJson(res, 200, await requireAdminSession(runtime).logout());
        return;
      case '/api/admin/users':
        sendJson(res, 200, await handleAdminUsers(req, runtime, method));
        return;
      case '/api/admin/groups':
        sendJson(res, 200, await handleAdminGroups(req, runtime, method));
        return;
      case '/api/admin/devices':
        sendJson(res, 200, await handleAdminDevices(runtime));
        return;
      case '/api/admin/capabilities':
        sendJson(res, 200, await handleAdminCapabilities(url, runtime));
        return;
      case '/api/admin/audit':
        sendJson(res, 200, await handleAdminAudit(url, runtime));
        return;
      case '/api/admin/sessions':
        sendJson(res, 200, await handleAdminSessions(runtime));
        return;
      default:
        throw new HttpError(501, 'not_implemented', `未实现端点：${method} ${pathname}`);
    }
  }

  return server;
}

export const _internal = { API_PATHS, DEV_ORIGIN, MIME };
