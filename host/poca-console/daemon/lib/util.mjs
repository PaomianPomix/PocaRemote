// 基础工具：时间格式化、安全文件读写、子进程执行、日志尾巴。
// 零 npm 依赖，只使用 Node 内建模块。
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const IS_WINDOWS = process.platform === 'win32';

/** 带 HTTP 状态码与稳定 code 的错误，供 server 统一序列化为契约错误体。 */
export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function withTimeout(promise, ms, label = 'timeout') {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

function pad2(n) {
  return String(Math.abs(n)).padStart(2, '0');
}

/** ISO-8601 带本地时区偏移，例如 2026-11-23T19:20:00+08:00（契约要求）。 */
export function isoAt(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `${sign}${pad2(Math.trunc(Math.abs(offset) / 60))}:${pad2(Math.abs(offset) % 60)}`
  );
}

export const isoNow = () => isoAt(new Date());

export function isoFromUnixSeconds(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return isoAt(new Date(seconds * 1000));
}

/** 解析日志时间戳（Sunshine `[2026-11-23 16:18:57.868]` 或 Go `2026/11/23 16:18:06`），返回 ISO。 */
export function parseLogStamp(text) {
  const m = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(String(text ?? ''));
  if (!m) return null;
  const ms = Number(String(m[7] ?? '0').padEnd(3, '0'));
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), ms);
  return Number.isNaN(d.getTime()) ? null : isoAt(d);
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

export async function statSafe(file) {
  try {
    return await fs.stat(file);
  } catch {
    return null;
  }
}

export async function existsFile(file) {
  const st = await statSafe(file);
  return Boolean(st && st.isFile());
}

export async function readTextSafe(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** 原子写入文本（先写临时文件再 rename），用于 console.json。 */
export async function writeFileAtomic(file, text) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
}

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });
let ansiDecoder = null;

function getAnsiDecoder() {
  if (!ansiDecoder) {
    for (const encoding of ['gb18030', 'gbk', 'latin1']) {
      try {
        ansiDecoder = new TextDecoder(encoding);
        break;
      } catch {
        /* 当前运行时没有这个编码，试下一个 */
      }
    }
  }
  return ansiDecoder;
}

/**
 * 解码一行日志字节：整体是合法 UTF-8 就按 UTF-8，否则整行按本机 ANSI 代码页回退。
 *
 * Sunshine 打给日志的 socket 错误文本来自 `boost::system::error_code::message()`，
 * Windows 上按系统 ANSI 代码页编码（zh-CN = GBK，例如「由于目标计算机积极拒绝，无法连接。」），
 * 直接 `toString('utf8')` 会得到一串 U+FFFD 与误判字符，就是控制台日志面板里的乱码。
 * GB18030 是 GBK 的超集，其它代码页机器上仍可能解错，但不会再出现 U+FFFD 替换符。
 */
export function decodeLogBytes(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!buf.length) return '';
  try {
    return UTF8_STRICT.decode(buf);
  } catch {
    return getAnsiDecoder().decode(buf);
  }
}

function stripCr(buf, start, end) {
  let lineEnd = end;
  if (lineEnd > start && buf[lineEnd - 1] === 0x0d) lineEnd -= 1;
  return buf.subarray(start, lineEnd);
}

/**
 * 读取文件尾部若干行（最多 maxBytes 字节），用于 tail 日志。
 * 先按字节切行再逐行解码：UTF-8 与 GBK 的多字节字符都不含 0x0A，按字节切行安全。
 * 永不抛错：文件缺失/不可读返回 []。
 */
export async function readTail(file, maxLines, maxBytes = 512 * 1024) {
  const limit = Math.max(0, Math.min(2000, Number(maxLines) || 0));
  if (!limit) return [];
  let fh = null;
  try {
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    const start = Math.max(0, st.size - maxBytes);
    const length = st.size - start;
    if (length <= 0) return [];
    const buf = Buffer.alloc(length);
    await fh.read(buf, 0, length, start);
    const rawLines = [];
    let lineStart = 0;
    for (let i = 0; i < buf.length; i += 1) {
      if (buf[i] !== 0x0a) continue;
      rawLines.push(stripCr(buf, lineStart, i));
      lineStart = i + 1;
    }
    if (lineStart < buf.length) rawLines.push(stripCr(buf, lineStart, buf.length));
    // start > 0 时第一行可能是被截断的半行，丢弃（含空首行的情况）。
    const complete = start > 0 ? rawLines.slice(1) : rawLines;
    return complete
      .map((line) => decodeLogBytes(line))
      .filter((line) => line.length > 0)
      .slice(-limit);
  } catch {
    return [];
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

/** 解析一行 CSV（tasklist /FO CSV 的引号字段），处理字段内逗号。 */
export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  const text = String(line ?? '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * 清掉子进程环境里会干扰 Windows PowerShell 5.1 的变量。
 *
 * 控制台可能从 PowerShell 7 启动（Windows Terminal 里的 PowerShell 7 配置、或 `pwsh` 直接拉起），
 * 这时继承下来的 `PSModulePath` 里带着 `...\PowerShell\7\Modules`。本机实测：5.1 的模块自动加载会在
 * 那里找到 PowerShell 7 版的 `Microsoft.PowerShell.Security`，加载失败后连 `ConvertTo-SecureString`
 * 都变成 CommandNotFoundException，于是 DPAPI 解密、`monitors.ps1`（Add-Type/Get-CimInstance）全废。
 * 去掉这个变量后 5.1 回到自己的默认路径（`%WINDIR%\System32\WindowsPowerShell\v1.0\Modules`）。
 */
function sanitizeChildEnv(env) {
  const next = { ...env };
  delete next.PSModulePath;
  delete next.PSHOME;
  return next;
}

/**
 * 执行外部命令并收集 stdout/stderr，带超时强杀。
 * 返回值永不 reject：{code, signal, stdout, stderr, timedOut, error}。
 */
export function runCommand(file, args = [], options = {}) {
  const {
    timeout = 5000,
    cwd,
    env,
    maxBuffer = 2 * 1024 * 1024,
    windowsHide = true,
  } = options;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd,
        env: sanitizeChildEnv(env ?? process.env),
        windowsHide,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ code: -1, signal: null, stdout: '', stderr: '', timedOut: false, error });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const cap = (value) => (value.length > maxBuffer ? value.slice(-maxBuffer) : value);
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut, ...payload });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
    }, Math.max(100, timeout));
    child.stdout?.on('data', (chunk) => {
      stdout = cap(stdout + chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk) => {
      stderr = cap(stderr + chunk.toString('utf8'));
    });
    child.once('error', (error) => finish({ code: -1, signal: null, error }));
    child.once('close', (code, signal) => finish({ code: code ?? -1, signal: signal ?? null, error: null }));
  });
}

/** 同步判断文件是否存在（用于构建期状态，避免 async）。 */
export function existsFileSync(file) {
  try {
    return fsSync.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Windows PowerShell 5.1 里加载 `ConvertTo-SecureString` 所属模块的通用前置语句。
 *
 * `runCommand` 已经清掉会带偏模块发现的 `PSModulePath`，这里再按绝对路径显式导入 5.1 自带的
 * `Microsoft.PowerShell.Security`：用户目录下若还留着同名模块副本（`Documents\WindowsPowerShell\Modules`），
 * 自动加载仍会选中坏的副本。导入后仍找不到命令就直接报错，避免再退化成「DPAPI 解密失败」这种无信息的结论。
 */
export const PS_SECURITY_PRELUDE = [
  "$securityModule = Join-Path $env:windir 'System32\\WindowsPowerShell\\v1.0\\Modules\\Microsoft.PowerShell.Security'",
  'if (Test-Path -LiteralPath $securityModule) { Import-Module $securityModule -Force }',
  "if (-not (Get-Command ConvertTo-SecureString -ErrorAction SilentlyContinue)) { throw 'Microsoft.PowerShell.Security 中缺少 ConvertTo-SecureString' }",
];

/** 将错误压缩成一行可展示文本（不泄露令牌：调用方不得把敏感值传入）。 */
export function errorText(error) {
  if (!error) return '';
  const text = typeof error === 'string' ? error : error.message ?? String(error);
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * 把一次 runCommand 的失败压缩成一句可读的原因。
 *
 * 优先给出 spawn 本身的错误与 stderr 的最后一行：DPAPI 的真实原因（密钥不可用、拒绝访问、
 * 文件找不到）都在 stderr 里，只报退出码会让「上线/登记失败」无法定位。调用方负责给出结论文案。
 */
export function describeCommandFailure(result) {
  if (!result) return '没有命令结果';
  if (result.error) return `无法启动进程（${errorText(result.error)}）`;
  if (result.timedOut) return '进程超时未返回';
  const lines = String(result.stderr ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const stderr = lines[lines.length - 1] ?? '';
  if (stderr) return `${stderr}（exit=${result.code}）`;
  if (!String(result.stdout ?? '').trim()) return `没有输出（exit=${result.code}）`;
  return `exit=${result.code}`;
}
