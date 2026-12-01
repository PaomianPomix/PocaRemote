// 账号登记：登录一次、登记本机为被控设备、用 DPAPI 保护设备令牌后写入 device.json。
// 约束：口令只在内存与一次 HTTP 请求体里；令牌只经子进程环境变量传给 DPAPI，不进命令行/日志。
import fs from 'node:fs/promises';
import path from 'node:path';
import { PS_SECURITY_PRELUDE, describeCommandFailure, readTextSafe, runCommand } from './util.mjs';
import { HttpError } from './util.mjs';
import { normalizeServerUrl } from './settings.mjs';

const FETCH_TIMEOUT_MS = 15000;
const DPAPI_TIMEOUT_MS = 10000;

async function requestJson(url, { method = 'GET', token = null, body = null } = {}) {
  const headers = { accept: 'application/json' };
  if (body != null) headers['content-type'] = 'application/json; charset=utf-8';
  if (token) headers.authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new HttpError(502, 'service_unreachable', `无法连接账号服务：${error?.message ?? error}`);
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

/** 用当前 Windows 用户的 DPAPI 保护令牌（ConvertFrom-SecureString 输出可直接存盘）。 */
async function protectToken(token) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'if ([string]::IsNullOrEmpty($env:POCA_ENROLL_TOKEN)) { exit 2 }',
    'try {',
    ...PS_SECURITY_PRELUDE,
    '  $secure = ConvertTo-SecureString $env:POCA_ENROLL_TOKEN -AsPlainText -Force',
    '  ConvertFrom-SecureString $secure',
    '} catch {',
    "  [Console]::Error.Write('dpapi 加密失败：' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)",
    '  exit 1',
    '}',
  ].join('\n');
  const result = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { timeout: DPAPI_TIMEOUT_MS, env: { ...process.env, POCA_ENROLL_TOKEN: token } },
  );
  const protectedToken = (result.stdout ?? '').trim();
  if (result.code !== 0 || !protectedToken) {
    // 与解密同因：只报一句结论会把 powershell 的退出码与 stderr 丢掉，登记失败时无从定位。
    throw new HttpError(500, 'protect_failed', `无法用当前 Windows 用户保护设备令牌（${describeCommandFailure(result)}）`);
  }
  return protectedToken;
}

/** 登记前检查：服务地址合法、当前用户尚未登记（或登记在同一服务）。 */
export async function checkEnrollmentTarget(paths, serviceUrl) {
  const existing = await readEnrollmentFile(paths);
  if (!existing) return null;
  if (existing.service !== serviceUrl) {
    throw new HttpError(
      409,
      'different_service',
      `本机已登记到其他账号服务（${existing.service}），请先移除旧设备身份`,
    );
  }
  throw new HttpError(409, 'already_enrolled', '本机已登记为被控设备，无需重复登记');
}

export async function readEnrollmentFile(paths) {
  try {
    const text = await readTextSafe(paths.deviceFile);
    if (!text) return null;
    const parsed = JSON.parse(text);
    if (!parsed?.service || parsed.id == null) return null;
    return { service: String(parsed.service), id: String(parsed.id) };
  } catch {
    return null;
  }
}

/**
 * 登录 + 登记本机 + 写 device.json。
 * 成功返回 {service, id, name}；失败抛 HttpError（401/409/502/500）。
 */
export async function enrollDevice(paths, { serviceUrl, account, password, deviceName }) {
  const service = normalizeServerUrl(serviceUrl);
  if (typeof account !== 'string' || !account.trim()) {
    throw new HttpError(400, 'invalid_account', '账号不能为空');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw new HttpError(400, 'invalid_password', '密码不能为空');
  }
  if (typeof deviceName !== 'string' || !deviceName.trim()) {
    throw new HttpError(400, 'invalid_name', '设备名不能为空');
  }
  const loginName = account.trim();
  const name = deviceName.trim();
  await checkEnrollmentTarget(paths, service);

  const login = await requestJson(`${service}/api/auth/login`, {
    method: 'POST',
    body: { name: loginName, password },
  });
  if (login.status === 401 || login.status === 403) {
    throw new HttpError(401, 'invalid_credentials', '账号或密码未被账号服务接受');
  }
  if (login.status >= 500) {
    throw new HttpError(502, 'service_error', `账号服务返回 HTTP ${login.status}`);
  }
  if (login.status !== 200 || !login.json?.token) {
    throw new HttpError(502, 'invalid_login_response', `登录响应异常（HTTP ${login.status}）`);
  }
  const token = String(login.json.token);

  let registered;
  try {
    registered = await requestJson(`${service}/api/me/devices`, {
      method: 'POST',
      token,
      body: { name, platform: 'windows' },
    });
  } finally {
    // 登记用的短期登录令牌用完即注销；失败不影响已完成的登记。
    requestJson(`${service}/api/auth/logout`, { method: 'POST', token }).catch(() => {});
  }
  if (registered.status === 401 || registered.status === 403) {
    throw new HttpError(401, 'invalid_credentials', '账号服务拒绝了本次登记');
  }
  if (registered.status !== 200 && registered.status !== 201) {
    throw new HttpError(502, 'enroll_failed', `登记被控设备失败（HTTP ${registered.status}）`);
  }
  const id = registered.json?.id;
  const deviceToken = registered.json?.device_token;
  if (id == null || typeof deviceToken !== 'string' || !deviceToken) {
    throw new HttpError(502, 'invalid_enroll_response', '登记响应中缺少设备身份');
  }

  const protectedToken = await protectToken(deviceToken);
  const identity = { service, id: Number.isFinite(Number(id)) ? Number(id) : id, protected_token: protectedToken };
  const body = `${JSON.stringify(identity, null, 2)}\n`;
  await fs.mkdir(path.dirname(paths.deviceFile), { recursive: true, mode: 0o700 });
  const temp = `${paths.deviceFile}.new-${process.pid}`;
  await fs.writeFile(temp, body, { mode: 0o600 });
  await fs.rename(temp, paths.deviceFile);
  return { service, id: String(id), name };
}
