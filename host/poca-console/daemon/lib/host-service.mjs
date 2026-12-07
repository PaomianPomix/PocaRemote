// 受保护主机服务（PocaHostSvc）的本地控制客户端（P1）。
//
// 服务以 LocalSystem 常驻，只在 127.0.0.1 上接受一行 JSON 请求；配置在
// %ProgramData%\PocaRemote\service.json（{port, token[, installDir]}），由提权安装
// 脚本创建并限制 ACL。本模块只做「读配置 → 带 token 发一行 JSON → 解析一行 JSON」，
// 不提供任意命令执行；所有失败都以 {ok:false,error:{code,message}} 返回，绝不把异常
// 抛给 controller（controller 依错误码决定是否回退旧 spawn 模式）。
//
// 环境变量 POCA_HOST_SERVICE_CONFIG 可覆盖配置文件路径，仅供测试/开发（正式部署不设置）。
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const DEFAULT_SERVICE_PORT = 47810;
export const SERVICE_CONFIG_ENV = 'POCA_HOST_SERVICE_CONFIG';
export const SERVICE_VERSION = '0.1.0';

const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MIN_TOKEN_LENGTH = 16;
const MAX_TOKEN_LENGTH = 128;
const DEFAULT_TIMEOUT_MS = 5000;

/** 服务端保留端口（控制台 / Sunshine），配置里出现即视为非法。 */
function reservedPort(port) {
  if (port === 47800) return true;
  return port >= 47984 && port <= 48010;
}

/** 返回一行可展示的错误文本；绝不包含令牌。 */
function cleanMessage(value, fallback) {
  const text = typeof value === 'string' ? value : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 300) || fallback;
}

function failure(code, message) {
  return { ok: false, error: { code, message: cleanMessage(message, code) } };
}

/** 默认 service.json 路径：%ProgramData%\PocaRemote\service.json（测试可用环境变量覆盖）。 */
export function defaultServiceConfigPath() {
  const override = process.env[SERVICE_CONFIG_ENV];
  if (typeof override === 'string' && override.trim()) return path.resolve(override.trim());
  const programData = process.env.ProgramData || process.env.PROGRAMDATA || 'C:\\ProgramData';
  return path.join(programData, 'PocaRemote', 'service.json');
}

/**
 * 校验并规范化配置对象。返回 {ok:true, config} 或 {ok:false, error}；不抛异常。
 * 与 Go 侧 internal/config 的规则保持一致（端口范围/保留端口、token 字符）。
 */
export function normalizeServiceConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return failure('service_config_invalid', 'service.json 必须是 JSON 对象');
  }
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 1030 || port > 65535) {
    return failure('service_config_invalid', 'service.json 的 port 非法');
  }
  if (reservedPort(port)) {
    return failure('service_config_invalid', `service.json 的 port ${port} 与 PocaRemote 控制台/Sunshine 端口冲突`);
  }
  const token = raw.token;
  if (
    typeof token !== 'string' ||
    token.length < MIN_TOKEN_LENGTH ||
    token.length > MAX_TOKEN_LENGTH ||
    /[^\x21-\x7e]/.test(token)
  ) {
    return failure('service_config_invalid', 'service.json 的 token 非法（需要 16..128 个可打印 ASCII 字符）');
  }
  const installDir =
    typeof raw.installDir === 'string' && raw.installDir.trim() && !/[\x00\r\n"]/.test(raw.installDir)
      ? raw.installDir.trim()
      : null;
  return { ok: true, config: { port, token, installDir, path: null } };
}

/**
 * 读取 service.json。文件不存在/不可读/内容非法都返回错误对象（不抛异常）。
 * @param {{configPath?: string}} [options]
 */
export async function loadServiceConfig(options = {}) {
  const configPath = options.configPath ?? defaultServiceConfigPath();
  let text;
  try {
    const stat = await fs.promises.stat(configPath);
    if (!stat.isFile()) return failure('service_config_missing', `服务配置不是普通文件：${configPath}`);
    if (stat.size > MAX_CONFIG_BYTES) return failure('service_config_invalid', 'service.json 超过大小上限');
    text = await fs.promises.readFile(configPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return failure('service_config_missing', `未安装受保护服务：${configPath}`);
    return failure('service_config_invalid', `无法读取 ${configPath}：${error?.code ?? 'IO 错误'}`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return failure('service_config_invalid', 'service.json 不是合法 JSON');
  }
  const normalized = normalizeServiceConfig(raw);
  if (!normalized.ok) return normalized;
  normalized.config.path = configPath;
  return normalized;
}

/**
 * 受保护服务的本地客户端。所有方法都返回结果对象而不是抛异常：
 *   {ok:true, ...服务响应} | {ok:false, error:{code,message}}
 */
export class HostServiceClient {
  /**
   * @param {{port:number, token:string, installDir?:string|null, path?:string|null}} config
   * @param {{timeoutMs?: number}} [options]
   */
  constructor(config, options = {}) {
    const normalized = normalizeServiceConfig(config);
    if (!normalized.ok) throw new Error(normalized.error.message); // 编程错误：调用方须先校验
    this.config = { ...normalized.config, path: config.path ?? null };
    this.timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  }

  get configPath() {
    return this.config.path;
  }

  /**
   * 发送一条命令。command 只用于协议字段，本客户端不接受任意可执行内容。
   * @returns {Promise<{ok:boolean, [key:string]: any}>}
   */
  async request(command, payload = {}, options = {}) {
    const timeoutMs =
      Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : this.timeoutMs;
    let body;
    try {
      body = JSON.stringify({ token: this.config.token, cmd: command, ...payload });
    } catch {
      return failure('service_request_invalid', '请求参数无法序列化');
    }
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) {
      return failure('service_request_invalid', '请求超过大小上限');
    }
    return new Promise((resolve) => {
      let settled = false;
      let buffer = '';
      let bytes = 0;
      let socket = null;
      let timer = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try {
          socket?.destroy();
        } catch {
          /* 已关闭 */
        }
        resolve(result);
      };

      try {
        socket = net.connect({ host: '127.0.0.1', port: this.config.port });
      } catch (error) {
        resolve(failure('service_unavailable', `受保护服务地址无效：${error?.code ?? 'connect 失败'}`));
        return;
      }
      timer = setTimeout(() => {
        finish(failure('service_timeout', `受保护服务请求超时（${timeoutMs}ms）`));
      }, timeoutMs);
      timer.unref?.();

      socket.setNoDelay(true);
      socket.once('connect', () => {
        socket.write(`${body}\n`, (error) => {
          if (error) finish(failure('service_unavailable', `写入受保护服务失败：${error.code ?? 'IO 错误'}`));
        });
      });
      socket.on('data', (chunk) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) {
          finish(failure('service_protocol_error', '受保护服务响应超过大小上限'));
          return;
        }
        buffer += chunk.toString('utf8');
        const newline = buffer.indexOf('\n');
        if (newline < 0) return;
        finish(parseResponse(buffer.slice(0, newline)));
      });
      socket.once('end', () => {
        if (settled) return;
        if (buffer.trim()) {
          finish(parseResponse(buffer.trim()));
          return;
        }
        finish(failure('service_protocol_error', '受保护服务没有返回响应'));
      });
      socket.once('error', (error) => {
        const code = error?.code ?? '';
        if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ENOENT') {
          finish(failure('service_unavailable', '受保护服务不可达（未启动或端口未监听）'));
          return;
        }
        finish(failure('service_unavailable', `连接受保护服务失败：${code || '未知错误'}`));
      });
    });
  }

  /** status 成功且 service:true 才算服务可用。 */
  async isAvailable(options = {}) {
    const result = await this.status(options);
    return Boolean(result.ok && result.service === true);
  }

  async status(options = {}) {
    return this.request('status', {}, options);
  }

  async startSunshine(payload, options = {}) {
    return this.request('start-sunshine', payload, options);
  }

  async stopSunshine(options = {}) {
    return this.request('stop-sunshine', {}, options);
  }

  /** 与其它组件接口对齐；本客户端按请求建连，没有常驻句柄。 */
  close() {}
}

/** 把服务响应帧解析为结果对象；非法帧返回 service_protocol_error。 */
function parseResponse(text) {
  const trimmed = text.trim();
  if (!trimmed) return failure('service_protocol_error', '受保护服务返回空响应');
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return failure('service_protocol_error', '受保护服务返回的不是 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.ok !== 'boolean') {
    return failure('service_protocol_error', '受保护服务响应格式非法');
  }
  if (parsed.ok) return { ...parsed };
  const error = parsed.error && typeof parsed.error === 'object' ? parsed.error : {};
  const code = typeof error.code === 'string' && error.code ? error.code : 'service_error';
  return { ok: false, error: { code, message: cleanMessage(error.message, '受保护服务返回错误') } };
}

/**
 * 读取配置并创建客户端。
 * @returns {Promise<{ok:true, client:HostServiceClient, config:object} | {ok:false, error:{code,message}}>}
 */
export async function findHostService(options = {}) {
  const loaded = await loadServiceConfig(options);
  if (!loaded.ok) return loaded;
  try {
    const client = new HostServiceClient(loaded.config, options);
    return { ok: true, client, config: loaded.config };
  } catch (error) {
    return failure('service_config_invalid', cleanMessage(error?.message, '服务配置无效'));
  }
}

export { MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES };
