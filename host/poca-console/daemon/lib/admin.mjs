// 服务端管理会话：管理员登录、令牌保护/落盘、管理 API 代理转发与错误映射。
//
// 安全约束（见 docs/host-console-server-admin.md）：
// - 管理员密码只在一次登录请求体里使用，不写内存快照、不写日志/事件/state，也不落盘；
// - 服务端 Bearer 令牌只存内存；只有用户显式「记住登录」时才用 DPAPI 保护后落盘；
// - 任何日志/事件/state/HTTP 响应都不含令牌；令牌只经子进程环境变量进出 PowerShell；
// - 默认只在内存会话：daemon 退出即失效；「记住登录」文件可由「退出登录」或删除
//   %LOCALAPPDATA%\PocaRemote\Console\admin-session.json 清除。
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HttpError,
  PS_SECURITY_PRELUDE,
  describeCommandFailure,
  errorText,
  isoFromUnixSeconds,
  isoNow,
  readTextSafe,
  runCommand,
  writeFileAtomic,
} from './util.mjs';

const FETCH_TIMEOUT_MS = 15000;
const DPAPI_TIMEOUT_MS = 10000;
const PERSIST_VERSION = 1;

/** 账号服务错误文本 → 控制台错误码/中文提示（未命中的按状态码兜底）。 */
const UPSTREAM_ERRORS = new Map([
  ['invalid credentials', { status: 401, code: 'invalid_credentials', message: '账号或密码未被账号服务接受' }],
  ['unauthorized', { status: 401, code: 'admin_session_expired', message: '管理员登录已过期，请重新登录' }],
  ['admin only', { status: 403, code: 'admin_forbidden', message: '账号服务拒绝了该操作（需要管理员权限）' }],
  ['cannot demote/disable the last admin', { status: 409, code: 'last_admin', message: '不能降级或禁用最后一个管理员' }],
  ['cannot delete the last admin', { status: 409, code: 'last_admin', message: '不能删除最后一个管理员' }],
  ['cannot delete yourself', { status: 400, code: 'cannot_delete_self', message: '不能删除当前登录的管理员账号' }],
  ['user exists or db error', { status: 409, code: 'user_exists', message: '用户名已存在，或服务端保存失败' }],
  ['group exists or db error', { status: 409, code: 'group_exists', message: '分组名已存在，或服务端保存失败' }],
  ['name and password required', { status: 400, code: 'invalid_user', message: '用户名和密码不能为空' }],
  ['name required', { status: 400, code: 'invalid_name', message: '名称不能为空' }],
  ['role must be member|admin', { status: 400, code: 'invalid_role', message: '角色必须是 member 或 admin' }],
  ['group not found', { status: 400, code: 'invalid_group', message: '指定的分组不存在' }],
  ['user not found', { status: 404, code: 'user_not_found', message: '账号服务中不存在该用户' }],
  ['device not found', { status: 404, code: 'device_not_found', message: '账号服务中不存在该设备' }],
  ['subject not found', { status: 404, code: 'subject_not_found', message: '账号服务中不存在该对象' }],
  ['bad id', { status: 400, code: 'invalid_id', message: '目标 ID 不合法' }],
  ['unknown capability key', { status: 400, code: 'unknown_capability', message: '未知的能力键' }],
  ['bad request', { status: 400, code: 'admin_bad_request', message: '账号服务拒绝了请求（参数不合法）' }],
  ['host offline', { status: 409, code: 'host_offline', message: '被控设备当前离线' }],
  ['host not approved', { status: 403, code: 'host_not_approved', message: '被控设备未获授权' }],
]);

function isLoopbackHost(hostname) {
  const host = String(hostname ?? '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

/**
 * 管理员登录的服务端地址校验。
 * 生产（真实模式）只接受 https；--dry-run 额外允许本机回环 http，便于本地 mock 联调，
 * 与设备登记（settings.normalizeServerUrl）的 https 约束保持同一取向。
 */
export function normalizeAdminServerUrl(value, { allowHttpLoopback = false } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_server_url', '服务端地址必须是字符串');
  const text = value.trim();
  if (!text) throw new HttpError(400, 'invalid_server_url', '服务端地址不能为空');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, 'invalid_server_url', '服务端地址不是合法 URL');
  }
  const httpLoopback = allowHttpLoopback && url.protocol === 'http:' && isLoopbackHost(url.hostname);
  if (url.protocol !== 'https:' && !httpLoopback) {
    throw new HttpError(400, 'invalid_server_url', '服务端地址必须使用 https（dry-run 仅允许本机回环 http）');
  }
  if (url.username || url.password) throw new HttpError(400, 'invalid_server_url', '服务端地址不能包含账号信息');
  if (url.search || url.hash) throw new HttpError(400, 'invalid_server_url', '服务端地址不能包含 query/hash');
  if (!url.hostname) throw new HttpError(400, 'invalid_server_url', '服务端地址缺少主机名');
  const suffix = url.pathname && url.pathname !== '/' ? url.pathname.replace(/\/+$/, '') : '';
  return `${url.origin}${suffix}`;
}

/** 账号服务返回的错误体统一映射成控制台中文错误（不原样回传上游文本）。 */
function mapUpstreamError(status, json) {
  const upstream = typeof json?.error === 'string' ? json.error.trim().toLowerCase() : '';
  const known = UPSTREAM_ERRORS.get(upstream);
  if (known) return new HttpError(known.status, known.code, known.message);
  switch (status) {
    case 400:
      return new HttpError(400, 'admin_bad_request', '账号服务拒绝了请求（参数不合法）');
    case 401:
      return new HttpError(401, 'admin_session_expired', '管理员登录已过期，请重新登录');
    case 403:
      return new HttpError(403, 'admin_forbidden', '账号服务拒绝了该操作（需要管理员权限）');
    case 404:
      return new HttpError(404, 'admin_not_found', '账号服务未找到目标资源');
    case 409:
      return new HttpError(409, 'admin_conflict', '账号服务拒绝了该修改（当前状态不允许，请刷新后重试）');
    case 429:
      return new HttpError(429, 'admin_rate_limited', '账号服务请求过于频繁，请稍后再试');
    default:
      if (status >= 500) return new HttpError(502, 'service_error', `账号服务暂时不可用（HTTP ${status}）`);
      return new HttpError(502, 'service_error', `账号服务返回异常状态（HTTP ${status}）`);
  }
}

/** 调账号服务；永不把上游 JSON 直接当控制台成功响应，由调用方投影业务字段。 */
async function upstreamFetch(service, method, apiPath, { token = null, body = null, query = null, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  let url;
  try {
    url = new URL(`${service}${apiPath}`);
  } catch {
    throw new HttpError(502, 'service_error', '账号服务地址无效');
  }
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
  }
  const headers = { accept: 'application/json' };
  if (body !== null) headers['content-type'] = 'application/json; charset=utf-8';
  if (token) headers.authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === null ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = String(error?.name ?? '');
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new HttpError(504, 'admin_timeout', `账号服务响应超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    const cause = error?.cause?.message ? `${errorText(error)}：${errorText(error.cause.message)}` : errorText(error);
    throw new HttpError(502, 'service_unreachable', `无法连接账号服务：${cause}`);
  }
  const text = await response.text().catch(() => '');
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return { status: response.status, json, text };
}

/** 用当前 Windows 用户的 DPAPI 保护管理员令牌（ConvertFrom-SecureString 输出可直接存盘）。 */
async function protectSecret(secret) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'if ([string]::IsNullOrEmpty($env:POCA_ADMIN_TOKEN)) { exit 2 }',
    'try {',
    ...PS_SECURITY_PRELUDE,
    '  $secure = ConvertTo-SecureString $env:POCA_ADMIN_TOKEN -AsPlainText -Force',
    '  ConvertFrom-SecureString $secure',
    '} catch {',
    "  [Console]::Error.Write('dpapi 加密失败：' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)",
    '  exit 1',
    '}',
  ].join('\n');
  const result = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: DPAPI_TIMEOUT_MS, env: { ...process.env, POCA_ADMIN_TOKEN: secret } },
  );
  const value = (result.stdout ?? '').trim();
  if (result.code !== 0 || !value) {
    throw new HttpError(500, 'protect_failed', `无法用当前 Windows 用户保护管理员令牌（${describeCommandFailure(result)}）`);
  }
  return value;
}

/** DPAPI 解密管理员令牌；令牌只在 stdout 回传，不进命令行。 */
async function unprotectSecret(protectedValue) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    ...PS_SECURITY_PRELUDE,
    '  $secure = ConvertTo-SecureString $env:POCA_ADMIN_PROTECTED',
    "  [Console]::Out.Write((New-Object System.Net.NetworkCredential('', $secure)).Password)",
    '} catch {',
    "  [Console]::Error.Write('dpapi 解密失败：' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)",
    '  exit 1',
    '}',
  ].join('\n');
  const result = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: DPAPI_TIMEOUT_MS, env: { ...process.env, POCA_ADMIN_PROTECTED: protectedValue } },
  );
  if (result.code !== 0 || !result.stdout) {
    throw new HttpError(500, 'restore_failed', `DPAPI 解密管理员令牌失败：${describeCommandFailure(result)}`);
  }
  const token = result.stdout.trim();
  if (!token) throw new HttpError(500, 'restore_failed', 'DPAPI 解密结果为空');
  return token;
}

/**
 * 管理员会话。令牌用私有字段保存，任何对外快照（summary / sessionPayload）都不含令牌。
 */
export class AdminSession {
  #token = null;
  #persisted = null;
  #restorePromise = null;

  constructor(runtime) {
    this.runtime = runtime;
    this.paths = runtime.paths;
    this.name = null;
    this.role = null;
    this.service = null;
    this.expiresAt = null;
    this.remember = false;
    this.lastError = null;
    this.lastCheckedAt = null;
    this.restoreAttempted = false;
  }

  get loggedIn() {
    return Boolean(this.#token);
  }

  file() {
    return this.paths.adminSessionFile;
  }

  /** 启动时只读「记住登录」的元信息，不解密令牌（避免启动慢，也避免无网时卡住）。 */
  async init() {
    try {
      const text = await readTextSafe(this.file());
      if (!text) return { pendingRestore: false };
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed.protected_token !== 'string' || !parsed.protected_token) {
        return { pendingRestore: false };
      }
      this.#persisted = {
        service: typeof parsed.service === 'string' && parsed.service ? parsed.service : null,
        name: typeof parsed.name === 'string' && parsed.name ? parsed.name : null,
        protected_token: parsed.protected_token,
        expiresAt: typeof parsed.expires_at === 'string' ? parsed.expires_at : null,
      };
      this.remember = true;
      return { pendingRestore: true };
    } catch {
      this.#persisted = null;
      return { pendingRestore: false };
    }
  }

  /** 供 /api/state 使用的非敏感摘要（不含令牌、不含服务端细节错误栈）。 */
  summaryForState() {
    return {
      loggedIn: this.loggedIn,
      name: this.loggedIn ? this.name : null,
      role: this.loggedIn ? this.role : null,
    };
  }

  /** 完整会话摘要（仍不含令牌）：/api/admin/session、登录/登出响应使用。 */
  summary() {
    return {
      loggedIn: this.loggedIn,
      name: this.loggedIn ? this.name : null,
      role: this.loggedIn ? this.role : null,
      service: this.loggedIn ? this.service : this.#persisted?.service ?? null,
      expiresAt: this.loggedIn ? this.expiresAt : null,
      remember: Boolean(this.remember),
      error: this.lastError,
      lastCheckedAt: this.lastCheckedAt,
    };
  }

  sessionPayload() {
    return { ok: true, admin: this.summary() };
  }

  resolveService(serverUrl) {
    const raw =
      typeof serverUrl === 'string' && serverUrl.trim()
        ? serverUrl
        : this.runtime.settings?.serverUrl ?? this.#persisted?.service ?? null;
    if (!raw) {
      throw new HttpError(400, 'server_url_required', '请填写账号服务地址（或先在设置里配置 serverUrl）');
    }
    return normalizeAdminServerUrl(raw, { allowHttpLoopback: Boolean(this.runtime.dryRun) });
  }

  /** 登录：服务端登录拿令牌 → /api/me 复核 role=admin；非管理员 403。 */
  async login({ serverUrl, name, password, remember = false } = {}) {
    const service = this.resolveService(serverUrl);
    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'invalid_name', '管理员账号不能为空');
    if (typeof password !== 'string' || password.length === 0) {
      throw new HttpError(400, 'invalid_password', '管理员密码不能为空');
    }
    const rememberFlag = remember === true;
    const loginName = name.trim();
    const login = await upstreamFetch(service, 'POST', '/api/auth/login', {
      body: { name: loginName, password },
    });
    if (login.status !== 200 || !login.json || typeof login.json.token !== 'string' || !login.json.token) {
      if (login.status >= 200 && login.status < 300) {
        throw new HttpError(502, 'invalid_login_response', `账号服务登录响应异常（HTTP ${login.status}）`);
      }
      throw mapUpstreamError(login.status, login.json);
    }
    const token = login.json.token;
    const reject = (message) => {
      upstreamFetch(service, 'POST', '/api/auth/logout', { token }).catch(() => {});
      return new HttpError(403, 'not_admin', message);
    };
    let me;
    try {
      me = await upstreamFetch(service, 'GET', '/api/me', { token });
    } catch (error) {
      upstreamFetch(service, 'POST', '/api/auth/logout', { token }).catch(() => {});
      throw error;
    }
    if (me.status === 401 || me.status === 403 || me.status !== 200) {
      throw reject('该账号不是管理员，无法使用服务管理');
    }
    if (me.json?.role !== 'admin') throw reject('该账号不是管理员，无法使用服务管理');

    this.#token = token;
    this.name = typeof me.json.name === 'string' && me.json.name ? me.json.name : loginName;
    this.role = 'admin';
    this.service = service;
    this.expiresAt = isoFromUnixSeconds(Number(login.json.expires_at)) ?? null;
    this.remember = rememberFlag;
    this.lastError = null;
    this.lastCheckedAt = isoNow();
    this.restoreAttempted = true;
    await this.#saveOrClear(rememberFlag);
    this.runtime.events?.add({ source: 'console', level: 'info', message: `管理员登录成功（${this.name}）` });
    return this.sessionPayload();
  }

  async logout() {
    const token = this.#token;
    const service = this.service;
    this.#clearMemory();
    await this.#clearPersisted();
    if (token && service) upstreamFetch(service, 'POST', '/api/auth/logout', { token }).catch(() => {});
    this.runtime.events?.add({ source: 'console', level: 'info', message: '管理员已登出' });
    return this.sessionPayload();
  }

  async session({ retry = false } = {}) {
    if (retry && !this.#token) this.restoreAttempted = false;
    await this.ensureRestored();
    return this.sessionPayload();
  }

  /** 懒恢复：只有真正访问管理能力时才解密令牌并校验（启动/状态轮询不联网）。 */
  async ensureRestored() {
    if (this.#token) return;
    if (this.restoreAttempted) return;
    if (!this.#persisted) {
      this.restoreAttempted = true;
      return;
    }
    if (this.#restorePromise) return this.#restorePromise;
    this.#restorePromise = this.#restore().finally(() => {
      this.#restorePromise = null;
    });
    return this.#restorePromise;
  }

  async #restore() {
    this.restoreAttempted = true;
    const persisted = this.#persisted;
    if (!persisted) return;
    const currentService = this.runtime.settings?.serverUrl ?? null;
    if (currentService && persisted.service && currentService !== persisted.service) {
      await this.#clearPersisted();
      this.lastError = `服务端地址已变更为 ${currentService}，请重新登录管理员账号`;
      this.runtime.events?.add({
        source: 'console',
        level: 'warn',
        message: '服务端地址已变更，已保存的管理员登录失效',
      });
      return;
    }
    let token;
    try {
      token = await unprotectSecret(persisted.protected_token);
    } catch (error) {
      await this.#clearPersisted();
      this.lastError = `读取已保存的管理员登录失败：${errorText(error)}`;
      return;
    }
    this.#token = token;
    this.name = persisted.name;
    this.role = 'admin';
    this.service = persisted.service ?? currentService;
    this.expiresAt = persisted.expiresAt;
    this.remember = true;
    if (!this.service) {
      await this.#invalidate('已保存的管理员登录缺少服务端地址，请重新登录');
      return;
    }
    let me;
    try {
      me = await upstreamFetch(this.service, 'GET', '/api/me', { token });
    } catch (error) {
      // 网络/超时：保留内存令牌与落盘记录，界面可点「重试恢复」。
      this.lastError = `恢复管理员登录失败：${errorText(error)}`;
      return;
    }
    if (me.status === 401 || me.status === 403 || me.status !== 200 || me.json?.role !== 'admin') {
      await this.#invalidate('已保存的管理员登录已失效，请重新登录');
      return;
    }
    this.name = typeof me.json.name === 'string' && me.json.name ? me.json.name : this.name;
    this.role = 'admin';
    this.lastError = null;
    this.lastCheckedAt = isoNow();
    this.runtime.events?.add({ source: 'console', level: 'info', message: `已恢复管理员登录（${this.name}）` });
  }

  /**
   * 代理一条管理请求到账号服务。成功返回上游业务 JSON（调用方负责字段投影）；
   * 失败抛 HttpError（中文提示）；401 时会话失效并清掉落盘令牌。
   */
  async request(method, apiPath, { query = null, body = null } = {}) {
    await this.ensureRestored();
    if (!this.#token) {
      throw new HttpError(401, 'admin_required', this.lastError || '未登录管理员账号，请先在「服务管理」登录');
    }
    const service = this.service ?? this.runtime.settings?.serverUrl ?? null;
    if (!service) throw new HttpError(409, 'service_not_configured', '未配置账号服务地址');
    const response = await upstreamFetch(service, method, apiPath, {
      token: this.#token,
      query,
      body,
    });
    if (response.status >= 200 && response.status < 300) return response.json ?? {};
    const mapped = mapUpstreamError(response.status, response.json);
    if (mapped.status === 401) {
      await this.#invalidate('管理员登录已过期，请重新登录');
    }
    throw mapped;
  }

  /**
   * 设置里的 serverUrl 变化时调用：与已登录/已保存的服务端不一致则失效，避免把令牌发到新地址。
   */
  async onServerUrlChanged(nextServerUrl) {
    const target = typeof nextServerUrl === 'string' ? nextServerUrl : null;
    if (this.#token) {
      if (target && this.service && target !== this.service) {
        await this.#invalidate(`服务端地址已变更为 ${target}，请重新登录管理员账号`);
        return true;
      }
      return false;
    }
    if (this.#persisted?.service && target && this.#persisted.service !== target) {
      await this.#clearPersisted();
      this.lastError = `服务端地址已变更为 ${target}，请重新登录管理员账号`;
      this.runtime.events?.add({
        source: 'console',
        level: 'warn',
        message: '服务端地址已变更，已保存的管理员登录失效',
      });
      return true;
    }
    return false;
  }

  async #saveOrClear(remember) {
    if (!remember) {
      await this.#clearPersisted();
      return;
    }
    try {
      const protectedToken = await protectSecret(this.#token);
      const payload = {
        version: PERSIST_VERSION,
        service: this.service,
        name: this.name,
        expires_at: this.expiresAt,
        saved_at: isoNow(),
        protected_token: protectedToken,
      };
      await fs.mkdir(path.dirname(this.file()), { recursive: true, mode: 0o700 });
      await writeFileAtomic(this.file(), `${JSON.stringify(payload, null, 2)}\n`);
      this.#persisted = {
        service: this.service,
        name: this.name,
        protected_token: protectedToken,
        expiresAt: this.expiresAt,
      };
    } catch (error) {
      // 记住登录失败不影响本次登录：降级为仅内存会话，并把原因（不含敏感值）放进会话摘要。
      this.remember = false;
      this.#persisted = null;
      this.lastError = `登录成功，但无法保存登录状态：${errorText(error)}`;
      this.runtime.events?.add({
        source: 'console',
        level: 'warn',
        message: '「记住登录」保存失败，本次仅保留内存会话',
      });
    }
  }

  async #invalidate(message) {
    this.#clearMemory();
    await this.#clearPersisted();
    this.lastError = message;
    this.runtime.events?.add({ source: 'console', level: 'warn', message });
  }

  #clearMemory() {
    this.#token = null;
    this.name = null;
    this.role = null;
    this.service = null;
    this.expiresAt = null;
    this.lastError = null;
    this.remember = false;
  }

  async #clearPersisted() {
    this.#persisted = null;
    this.remember = false;
    try {
      await fs.unlink(this.file());
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        // 已失效的会话文件删不掉时下一次登录会覆盖它；不做静默吞掉之外的处理。
      }
    }
  }
}

export const _internal = {
  FETCH_TIMEOUT_MS,
  DPAPI_TIMEOUT_MS,
  PERSIST_VERSION,
  UPSTREAM_ERRORS,
  mapUpstreamError,
  isLoopbackHost,
};
