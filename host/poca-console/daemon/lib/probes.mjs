// 系统探测：监听端口、进程、网卡、账号服务健康检查、虚拟屏驱动 probe、显示器列表。
// 全部只读；命令失败降级为空值，不抛错。
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { IS_WINDOWS, existsFileSync, errorText, isoNow, runCommand } from './util.mjs';
import { parseNetstatOutput, parseTasklistCsv } from './parsers.mjs';

const POWERSHELL_EXE = 'powershell.exe';

/** `netstat -ano` → {ok, entries, tcpListen, udpBind, error}。 */
export async function collectPorts() {
  const result = await runCommand('netstat', ['-ano'], { timeout: 6000 });
  if (result.code !== 0 || !result.stdout) {
    return {
      ok: false,
      entries: [],
      tcpListen: [],
      udpBind: [],
      error: errorText(result.stderr) || (result.timedOut ? 'netstat 超时' : `netstat 退出码 ${result.code}`),
    };
  }
  return { ok: true, ...parseNetstatOutput(result.stdout), error: null };
}

/** `tasklist /FI ... /FO CSV /NH` → {ok, byName: {name: [{name,pid,mem}]}, error}。 */
export async function collectProcessInfo(names = ['sunshine.exe', 'pocahost-agent.exe']) {
  const entries = await Promise.all(
    names.map(async (name) => {
      const result = await runCommand(
        'tasklist',
        ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'],
        { timeout: 6000 },
      );
      if (result.code !== 0) {
        return { name, ok: false, list: [], error: errorText(result.stderr) || `tasklist 退出码 ${result.code}` };
      }
      const list = parseTasklistCsv(result.stdout).filter(
        (item) => String(item.name).toLowerCase() === name.toLowerCase(),
      );
      return { name, ok: true, list, error: null };
    }),
  );
  const byName = {};
  let ok = true;
  let error = null;
  for (const item of entries) {
    byName[item.name] = item.list;
    if (!item.ok) {
      ok = false;
      error = error || item.error;
    }
  }
  return { ok, byName, error };
}

/** 局域网 IPv4 地址（排除回环/链路本地）。 */
export function collectLan() {
  const result = [];
  try {
    const interfaces = os.networkInterfaces();
    for (const [name, addresses] of Object.entries(interfaces)) {
      for (const address of addresses ?? []) {
        const family = typeof address.family === 'string' ? address.family : '';
        if (family !== 'IPv4' || address.internal) continue;
        if (/^169\.254\./.test(address.address)) continue;
        const prefixMatch = /\/(\d+)$/.exec(address.cidr ?? '');
        result.push({
          iface: name,
          ip: address.address,
          prefix: prefixMatch ? Number(prefixMatch[1]) : null,
        });
      }
    }
  } catch {
    /* 返回空数组 */
  }
  return result;
}

/**
 * GET <serverUrl>/api/healthz（10s 超时，禁止跟随重定向）。
 * 返回 {reachable, version, latencyMs, checkedAt, error}，不抛错。
 */
export async function probeService(serverUrl, { timeoutMs = 10000 } = {}) {
  const checkedAt = isoNow();
  const empty = (error) => ({ reachable: false, version: null, latencyMs: null, checkedAt, error });
  if (typeof serverUrl !== 'string' || !serverUrl) return empty('未配置服务端地址');
  let base;
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'https:') return empty('服务端地址必须是 https');
    base = serverUrl.replace(/\/+$/, '');
  } catch {
    return empty('服务端地址无效');
  }
  const started = Date.now();
  try {
    const response = await fetch(`${base}/api/healthz`, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Math.round(Date.now() - started);
    if (response.status >= 300 && response.status < 400) {
      return { ...empty('服务返回重定向，未跟随'), latencyMs };
    }
    if (!response.ok) return { ...empty(`服务返回 HTTP ${response.status}`), latencyMs };
    const body = await response.json().catch(() => null);
    if (!body || body.status !== 'ok' || typeof body.version !== 'string' || !body.version.trim()) {
      return { ...empty('响应不是 PocaRemote 健康数据'), latencyMs };
    }
    return { reachable: true, version: body.version.trim(), latencyMs, checkedAt, error: null };
  } catch (error) {
    const name = error?.name ?? '';
    const cause = error?.cause?.code ?? error?.cause?.name ?? '';
    const message =
      name === 'TimeoutError' || name === 'AbortError'
        ? '请求超时'
        : cause
          ? `连接失败（${cause}）`
          : errorText(error) || '请求失败';
    return empty(message);
  }
}

/** 运行 poca-display-guard.exe --probe（3s 超时）。 */
export async function probeGuard(binDir, { timeoutMs = 3000 } = {}) {
  const checkedAt = isoNow();
  if (!IS_WINDOWS) return { ready: false, detail: '仅支持 Windows', checkedAt };
  const exe = path.join(String(binDir ?? ''), 'poca-display-guard.exe');
  if (!binDir || !existsFileSync(exe)) {
    return { ready: false, detail: '未找到 poca-display-guard.exe', checkedAt };
  }
  const result = await runCommand(exe, ['--probe'], { timeout: timeoutMs, cwd: binDir });
  const raw = (result.stdout || result.stderr || '').trim();
  const detail = raw
    ? raw.split(/\r?\n/).slice(0, 4).join(' / ').slice(0, 400)
    : `probe 退出码 ${result.code}${result.timedOut ? '（超时）' : ''}`;
  return { ready: result.code === 0, detail, checkedAt };
}

/**
 * 只读枚举显示器（scripts/monitors.ps1 → JSON 数组）。
 * 返回 {ok, monitors, error}；单条结构：{id,name,width,height,hz,primary,virtual}。
 */
export async function collectMonitors(scriptPath, binDir, { timeoutMs = 8000 } = {}) {
  if (!IS_WINDOWS) return { ok: true, monitors: [], error: null };
  if (!existsFileSync(scriptPath)) {
    return { ok: false, monitors: [], error: '缺少 scripts/monitors.ps1' };
  }
  const result = await runCommand(
    POWERSHELL_EXE,
    ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { timeout: timeoutMs, cwd: binDir || undefined, windowsHide: true },
  );
  if (result.code !== 0) {
    return { ok: false, monitors: [], error: errorText(result.stderr) || `monitors.ps1 退出码 ${result.code}` };
  }
  const text = result.stdout.trim();
  if (!text) return { ok: true, monitors: [], error: null };
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < start) return { ok: false, monitors: [], error: 'monitors.ps1 输出不是 JSON 数组' };
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, monitors: [], error: 'monitors.ps1 输出无法解析' };
  }
  if (!Array.isArray(parsed)) return { ok: false, monitors: [], error: 'monitors.ps1 输出不是数组' };
  const monitors = parsed
    .filter((item) => item && typeof item === 'object')
    .map((item, index) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `display-${index + 1}`,
      name: typeof item.name === 'string' && item.name ? item.name : `显示器 ${index + 1}`,
      width: Number.isFinite(Number(item.width)) && Number(item.width) > 0 ? Number(item.width) : null,
      height: Number.isFinite(Number(item.height)) && Number(item.height) > 0 ? Number(item.height) : null,
      hz: Number.isFinite(Number(item.hz)) && Number(item.hz) > 0 ? Number(item.hz) : null,
      primary: Boolean(item.primary),
      virtual: Boolean(item.virtual),
    }));
  return { ok: true, monitors, error: null };
}

/** 当前文件位置（供调试/测试引用）。 */
export const PROBES_FILE = fileURLToPath(import.meta.url);
