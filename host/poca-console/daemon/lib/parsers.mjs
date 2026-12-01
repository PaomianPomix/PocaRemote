// 纯解析函数：netstat / tasklist / device.json / sunshine.conf / 组件日志。
// 全部无副作用、永不抛错，便于 smoke 直接做单元断言。
import { isoNow, parseCsvLine, parseLogStamp } from './util.mjs';

/**
 * 只提取 device.json 的 service 与 id。
 * 刻意不 JSON.parse：protected_token 既不被解析，也不进入任何返回值/日志。
 */
export function parseDeviceIdentity(text) {
  const raw = String(text ?? '');
  const service = /"service"\s*:\s*"([^"]+)"/.exec(raw)?.[1] ?? null;
  const idMatch = /"id"\s*:\s*(?:"([^"]+)"|(\d+))/.exec(raw);
  const id = idMatch ? idMatch[1] ?? idMatch[2] : null;
  return { service: service || null, id: id || null };
}

/** 解析 sunshine.conf（key = value；忽略 # 注释与未知键）。 */
export function parseSunshineConf(text) {
  const conf = {
    port: null,
    cert: null,
    pkey: null,
    logPath: null,
    statePath: null,
    appsPath: null,
    originWebUiAllowed: null,
  };
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    switch (key) {
      case 'port': {
        const n = Number(value);
        if (Number.isInteger(n) && n >= 1 && n <= 65535) conf.port = n;
        break;
      }
      case 'cert':
        conf.cert = value || null;
        break;
      case 'pkey':
        conf.pkey = value || null;
        break;
      case 'log_path':
        conf.logPath = value || null;
        break;
      case 'file_state':
        conf.statePath = value || null;
        break;
      case 'file_apps':
        conf.appsPath = value || null;
        break;
      case 'origin_web_ui_allowed':
        conf.originWebUiAllowed = value || null;
        break;
      default:
        break;
    }
  }
  return conf;
}

function localPortOf(address) {
  const text = String(address ?? '');
  const idx = text.lastIndexOf(':');
  if (idx < 0) return NaN;
  const tail = text.slice(idx + 1).replace(/[^\d]/g, '');
  return /^\d+$/.test(tail) ? Number(tail) : NaN;
}

function localIpOf(address) {
  const text = String(address ?? '');
  const idx = text.lastIndexOf(':');
  if (idx < 0) return '';
  return text.slice(0, idx).replace(/^\[|\]$/g, '');
}

/**
 * 解析 `netstat -ano` 输出。
 * 返回 {entries, tcpListen, udpBind}；无法识别的行直接忽略。
 */
export function parseNetstatOutput(text) {
  const entries = [];
  const tcpListen = [];
  const udpBind = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 4) continue;
    const proto = parts[0].toUpperCase();
    if (proto !== 'TCP' && proto !== 'UDP') continue;
    const port = localPortOf(parts[1]);
    if (!Number.isInteger(port)) continue;
    const isTcp = proto === 'TCP';
    const state = isTcp ? parts[3] ?? null : null;
    const pidRaw = isTcp ? parts[4] : parts[3];
    const pid = Number(pidRaw);
    const entry = {
      proto,
      localIp: localIpOf(parts[1]),
      port,
      remote: parts[2] ?? '',
      state,
      pid: Number.isInteger(pid) ? pid : null,
    };
    entries.push(entry);
    if (isTcp && state && /LISTEN/i.test(state)) tcpListen.push(entry);
    if (!isTcp) udpBind.push(entry);
  }
  return { entries, tcpListen, udpBind };
}

/** 解析 `tasklist /FO CSV /NH` 输出。 */
export function parseTasklistCsv(text) {
  const out = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^INFO:/i.test(line)) continue;
    const fields = parseCsvLine(line);
    if (fields.length < 2) continue;
    const pid = Number(fields[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    out.push({ name: fields[0], pid, mem: fields[4] ?? null });
  }
  return out;
}

export function classifyLevel(text) {
  const value = String(text ?? '');
  if (/(^|[\s:[(])(error|fatal|failed|failure)\b/i.test(value) || /错误|失败/.test(value)) return 'error';
  if (/(^|[\s:[(])(warn|warning)\b/i.test(value) || /警告/.test(value)) return 'warn';
  if (/(^|[\s:[(])debug\b/i.test(value)) return 'debug';
  return 'info';
}

/** 把一行日志解析成契约里的 {ts, level, text}；解析不出时间时用 fallbackTs。 */
export function parseLogLine(line, source = 'agent', fallbackTs = null) {
  const raw = String(line ?? '').trim();
  if (!raw) return null;
  if (source === 'sunshine') {
    const m = /^\[([^\]]+)\]:\s?(.*)$/.exec(raw);
    if (m) {
      return { ts: parseLogStamp(m[1]) ?? fallbackTs ?? null, level: classifyLevel(m[2]), text: m[2] };
    }
    return { ts: parseLogStamp(raw) ?? fallbackTs ?? null, level: classifyLevel(raw), text: raw };
  }
  // agent / guard：Go log 前缀 `2026/11/23 16:18:06 `
  const m = /^(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s+(.*)$/.exec(raw);
  if (m) {
    return { ts: parseLogStamp(m[1]) ?? fallbackTs ?? null, level: classifyLevel(m[2]), text: m[2] };
  }
  return { ts: parseLogStamp(raw) ?? fallbackTs ?? null, level: classifyLevel(raw), text: raw };
}

const AGENT_PATH_RE = /^\[p2p\]\s+id=(\d+)\s+path=([\w-]+)\s+ready\b/;
const AGENT_ENDED_RE = /^\[p2p\]\s+id=(\d+)\s+ended\b/;
const AGENT_NAT_RE = /^\[p2p\]\s+id=(\d+)\s+local-nat=(\S+)/;
const AGENT_PEER_RE = /^\[p2p\]\s+id=(\d+)\s+peer-check=(\S+)/;
const AGENT_INSTALLED_RE = /^\[session\]\s+installed\s+id=(\d+)/;
const AGENT_CLEARED_RE = /^\[session\]\s+cleared\b/;
const AGENT_CONNECTED_RE = /^\[conn\]\s+connected to\s+(\S+)/;
const AGENT_STUN_RE = /^\[stun\]\s+local\s+\S+\s+->\s+public\s+([^\s(]+)/;

/** agent 日志里的 path 原始值映射为契约枚举 lan | p2p-direct | relay | null。 */
export function mapAgentPath(rawPath, peerCheck) {
  const path = String(rawPath ?? '').toLowerCase();
  if (path.includes('relay')) return 'relay';
  if (path.includes('direct')) return 'p2p-direct';
  if (path.includes('lan')) return 'lan';
  const check = String(peerCheck ?? '').toLowerCase();
  if (check === 'relay') return 'relay';
  return null;
}

/**
 * 顺序解析 agent.log 的 [session]/[p2p] 行。
 * 按文件顺序维护当前会话，避免跨天日志时间戳误差影响“会话是否已结束”。
 */
export function parseAgentLogLines(lines) {
  const result = {
    connectedAt: null,
    publicIp: null,
    localNat: null,
    natAt: null,
    peerCheck: null,
    peerCheckAt: null,
    session: null,
    lastTs: null,
  };
  let session = null;
  for (const raw of lines ?? []) {
    const line = String(raw ?? '');
    const ts = parseLogStamp(line);
    if (ts) result.lastTs = ts;
    // Go log 前缀（时间戳）剥离后再匹配 [session]/[p2p] 行。
    const message = line.trim().replace(/^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+/, '');
    let m = AGENT_CONNECTED_RE.exec(message);
    if (m) {
      result.connectedAt = ts;
      continue;
    }
    m = AGENT_INSTALLED_RE.exec(message);
    if (m) {
      session = { id: Number(m[1]), since: ts, ended: false, endedAt: null, path: null, pathAt: null };
      continue;
    }
    m = AGENT_CLEARED_RE.exec(message);
    if (m) {
      if (session) {
        session.ended = true;
        session.endedAt = ts;
        session.path = null;
      }
      continue;
    }
    m = AGENT_PATH_RE.exec(message);
    if (m) {
      const id = Number(m[1]);
      if (session && session.id === id) {
        session.path = mapAgentPath(m[2], result.peerCheck);
        session.pathAt = ts;
      }
      continue;
    }
    m = AGENT_ENDED_RE.exec(message);
    if (m) {
      const id = Number(m[1]);
      if (session && session.id === id) {
        session.ended = true;
        session.endedAt = ts;
        session.path = null;
      }
      continue;
    }
    m = AGENT_NAT_RE.exec(message);
    if (m) {
      result.localNat = m[2];
      result.natAt = ts;
      continue;
    }
    m = AGENT_PEER_RE.exec(message);
    if (m) {
      result.peerCheck = m[2];
      result.peerCheckAt = ts;
      continue;
    }
    m = AGENT_STUN_RE.exec(message);
    if (m) {
      const addr = m[1];
      const idx = addr.lastIndexOf(':');
      result.publicIp = idx > 0 ? addr.slice(0, idx).replace(/^\[|\]$/g, '') : addr;
    }
  }
  result.session = session;
  return result;
}

/**
 * 解析 sunshine.log 里的版本、客户端连接标记与本场会话的编码参数。
 * 码率行是 Sunshine 的 `config.bitrate * 1000`（bit/s），这里换算成 kbps；
 * 帧率取 `Requested frame rate [...]` 的实际 fps 整数。
 */
export function parseSunshineLogLines(lines) {
  const result = {
    version: null,
    sessionStartedAt: null,
    clientConnectedAt: null,
    clientDisconnectedAt: null,
    bitrateKbps: null,
    fps: null,
  };
  // Sunshine 启动时会探测编码器并打印同样的码率/帧率行，只有会话开始后的才属于本次会话。
  let sessionOpen = false;
  for (const raw of lines ?? []) {
    const line = String(raw ?? '');
    const ts = parseLogStamp(line);
    const version = /Sunshine version:\s*([^\s]+)/.exec(line);
    if (version) {
      result.version = version[1];
      continue;
    }
    if (/New streaming session started/i.test(line)) {
      result.sessionStartedAt = ts;
      sessionOpen = true;
      // 新会话从零开始：等本场的编码参数行，避免把上一场当成这一场。
      result.bitrateKbps = null;
      result.fps = null;
      continue;
    }
    if (/CLIENT DISCONNECTED/i.test(line)) {
      result.clientDisconnectedAt = ts;
      sessionOpen = false;
      result.bitrateKbps = null;
      result.fps = null;
      continue;
    }
    if (/CLIENT CONNECTED/i.test(line)) {
      result.clientConnectedAt = ts;
      continue;
    }
    if (!sessionOpen) continue;
    const bitrate = /Streaming bitrate is\s+(\d+)/i.exec(line);
    if (bitrate) {
      const bitsPerSecond = Number(bitrate[1]);
      if (Number.isFinite(bitsPerSecond) && bitsPerSecond > 0) {
        result.bitrateKbps = Math.round(bitsPerSecond / 1000);
      }
      continue;
    }
    const exact = /Requested frame rate \[(\d+)\/(\d+) exactly ([\d.]+) fps\]/i.exec(line);
    if (exact) {
      result.fps = Math.round(Number(exact[3]));
      continue;
    }
    const plain = /Requested frame rate \[([\d.]+)fps\]/i.exec(line);
    if (plain) result.fps = Math.round(Number(plain[1]));
  }
  return result;
}

/**
 * 从 poca-session.json（票据）中只取出 session_id 与 expires_at。
 * 不解析、不返回、不记录 token 字段。
 */
export function extractGrantMeta(text) {
  const raw = String(text ?? '');
  const sid = /"session_id"\s*:\s*(\d+)/.exec(raw);
  const exp = /"expires_at"\s*:\s*(\d+)/.exec(raw);
  return {
    sessionId: sid ? Number(sid[1]) : null,
    expiresAt: exp ? Number(exp[1]) : null,
  };
}

/** 契约的 ports 期望值：Sunshine 常规端口 + agent 打洞端口段基准。 */
export function expectedPorts(port) {
  const base = Number.isInteger(port) && port >= 1030 && port <= 65514 ? port : 47989;
  return {
    tcp: [base - 5, base, base + 1],
    udp: [base + 9, base + 10, base + 11, 41200],
  };
}

/**
 * 只把目标端口段附近的监听端口作为展示值（47984-48010 / 41200 段），
 * 其它监听端口只计数，不逐个返回。
 */
export function summarizePorts(netstat, port) {
  const ports = expectedPorts(port);
  const tcpSet = new Set((netstat?.tcpListen ?? []).map((e) => e.port));
  const udpSet = new Set((netstat?.udpBind ?? []).map((e) => e.port));
  const listening = {
    tcp: ports.tcp.filter((p) => tcpSet.has(p)),
    udp: ports.udp.filter((p) => udpSet.has(p)),
  };
  const targetTcp = new Set(ports.tcp);
  const targetUdp = new Set(ports.udp);
  const otherListening = {
    tcp: (netstat?.tcpListen ?? []).filter((e) => !targetTcp.has(e.port)).length,
    udp: (netstat?.udpBind ?? []).filter((e) => !targetUdp.has(e.port)).length,
  };
  return { ports, listening, otherListening };
}

/** 兜底事件的时间戳（日志行解析不出时间时）。 */
export function logFallbackTs() {
  return isoNow();
}
