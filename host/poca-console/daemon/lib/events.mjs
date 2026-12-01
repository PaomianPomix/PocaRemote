// 控制台事件：内存最近 N 条 + %LOCALAPPDATA%\PocaRemote\Console\events.jsonl 追加。
// 文件超过 1MB 时滚动为 events.jsonl.1；写失败不影响主流程。
import fs from 'node:fs';
import path from 'node:path';
import { EVENTS_MAX_BYTES } from './settings.mjs';
import { isoNow, readTail } from './util.mjs';

const MAX_MEMORY = 200;

export class EventStore {
  constructor({ file, maxBytes = EVENTS_MAX_BYTES, maxMemory = MAX_MEMORY }) {
    this.file = file;
    this.rotatedFile = `${file}.1`;
    this.maxBytes = maxBytes;
    this.maxMemory = maxMemory;
    this.recent = [];
    this.handle = null;
    this.size = 0;
  }

  async init() {
    try {
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      const st = await fs.promises.stat(this.file).catch(() => null);
      this.size = st?.size ?? 0;
      const lines = await readTail(this.file, this.maxMemory, 256 * 1024);
      for (const line of lines) {
        try {
          const value = JSON.parse(line);
          if (value && typeof value.ts === 'string' && typeof value.message === 'string') {
            this.recent.push({
              ts: value.ts,
              level: typeof value.level === 'string' ? value.level : 'info',
              source: typeof value.source === 'string' ? value.source : 'console',
              message: value.message,
            });
          }
        } catch {
          /* 跳过损坏行 */
        }
      }
      if (this.recent.length > this.maxMemory) this.recent = this.recent.slice(-this.maxMemory);
    } catch {
      /* 事件日志不可写时仍提供内存事件 */
    }
  }

  /** 追加一条事件；返回写入的事件对象。永不抛错。 */
  add({ level = 'info', source = 'console', message = '', ts = null } = {}) {
    const event = {
      ts: ts || isoNow(),
      level: String(level || 'info'),
      source: String(source || 'console'),
      message: String(message ?? '').slice(0, 1000),
    };
    this.recent.push(event);
    if (this.recent.length > this.maxMemory) this.recent = this.recent.slice(-this.maxMemory);
    this.persist(event);
    return event;
  }

  persist(event) {
    try {
      const line = `${JSON.stringify(event)}\n`;
      const bytes = Buffer.byteLength(line);
      if (this.size + bytes > this.maxBytes) this.rotate();
      if (!this.handle) this.handle = fs.openSync(this.file, 'a');
      fs.writeSync(this.handle, line);
      this.size += bytes;
    } catch {
      /* 事件持久化失败不影响控制台 */
    }
  }

  rotate() {
    try {
      if (this.handle !== null) {
        fs.closeSync(this.handle);
        this.handle = null;
      }
      try {
        fs.unlinkSync(this.rotatedFile);
      } catch {
        /* 不存在 */
      }
      fs.renameSync(this.file, this.rotatedFile);
      this.size = 0;
    } catch {
      /* 滚动失败就继续追加到原文件 */
    }
  }

  /** 最近 limit 条，倒序（最新在前）。 */
  list(limit = 100) {
    const n = Math.max(1, Math.min(200, Number(limit) || 100));
    return this.recent.slice(-n).reverse();
  }

  close() {
    try {
      if (this.handle !== null) fs.closeSync(this.handle);
    } catch {
      /* ignore */
    }
    this.handle = null;
  }
}
