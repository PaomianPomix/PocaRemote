// 启动后自动上线：daemon 就绪（含开机自启/登录自启拉起）后按设置自动执行一次上线，
// 让无人值守的被控端开机后自己出现在主控端设备列表里，不用再手动点「上线」。
//
// 约束：
// - 只读设置，不改设置/注册表；用户关掉 autoOnline 后等待中的一次尝试立即取消；
// - 真实模式下设备未登记或缺少 sunshine.conf 时跳过（没有可上线的身份），只写一条事件；
// - 上线失败有限重试（开机初期登录网络/服务经常还没就绪），重试次数用尽后停在 error，
//   由用户在控制台手动上线；
// - dry-run 同样走这条路径（模拟上线），便于前端联调与自测。
import { errorText, existsFileSync } from './util.mjs';

/** daemon 就绪后等一会儿再上线：开机自启时网络与服务可达性通常在头几秒才稳定。 */
export const DEFAULT_DELAY_MS = 4000;
/** 失败重试间隔。 */
export const DEFAULT_RETRY_MS = 20000;
/** 总尝试次数（首次 + 2 次重试）。 */
export const DEFAULT_ATTEMPTS = 3;

function numberFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export class AutoOnline {
  constructor({ runtime, controller, delayMs, retryMs, attempts } = {}) {
    this.runtime = runtime;
    this.controller = controller;
    this.delayMs = delayMs ?? numberFromEnv('POCA_CONSOLE_AUTO_ONLINE_DELAY_MS', DEFAULT_DELAY_MS);
    this.retryMs = retryMs ?? numberFromEnv('POCA_CONSOLE_AUTO_ONLINE_RETRY_MS', DEFAULT_RETRY_MS);
    this.attempts = Math.max(1, attempts ?? DEFAULT_ATTEMPTS);
    this.timer = null;
    this.attempt = 0;
    this.finished = false;
    this.cancelled = false;
    this.running = false;
  }

  /** 设置开启时挂一次延迟尝试；返回是否已经排期（关闭时返回 false）。 */
  start() {
    if (!this.enabled()) return false;
    this.#schedule(this.delayMs);
    return true;
  }

  /** 关闭设置或 daemon 退出时取消等待中的尝试；正在进行的上线不被打断。 */
  cancel(reason) {
    this.cancelled = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (reason && !this.running && !this.finished) {
      this.runtime.events.add({
        source: 'console',
        level: 'info',
        message: `已取消自动上线（${reason}）`,
      });
    }
  }

  enabled() {
    return this.runtime?.settings?.autoOnline === true;
  }

  #schedule(ms) {
    const delay = Math.max(0, Math.round(ms));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.#run().catch((error) => {
        // run() 内部已记录失败原因；这里只兜住未预料的异常，避免 unhandledRejection。
        this.runtime.events.add({
          source: 'console',
          level: 'error',
          message: `自动上线未完成：${errorText(error)}`,
        });
      });
    }, delay);
    this.timer.unref?.();
  }

  /** 真实模式下缺少身份文件时没有可上线的对象：跳过而不是报错重试。 */
  #skipReason() {
    if (this.runtime.dryRun) return null;
    if (!existsFileSync(this.runtime.paths.deviceFile)) {
      return '设备尚未登记（设置页完成登记后可用）';
    }
    if (!existsFileSync(this.runtime.paths.sunshineConf)) {
      return `缺少 sunshine.conf（${this.runtime.paths.sunshineConf}）`;
    }
    return null;
  }

  async #run() {
    if (this.cancelled || this.finished) return;
    if (!this.enabled()) {
      this.finished = true;
      return;
    }
    const skip = this.#skipReason();
    if (skip) {
      this.finished = true;
      this.runtime.events.add({
        source: 'console',
        level: 'warn',
        message: `启动后自动上线已跳过：${skip}`,
      });
      return;
    }
    if (this.controller?.phase === 'online') {
      this.finished = true;
      return;
    }

    this.attempt += 1;
    this.running = true;
    const label = `第 ${this.attempt}/${this.attempts} 次`;
    this.runtime.events.add({
      source: 'console',
      level: 'info',
      message: `启动后自动上线（${label}）`,
    });

    try {
      // 不传 displayMode：沿用离线时选定的「下次上线」模式（与手动上线一致）。
      await this.controller.start();
      this.finished = true;
      this.runtime.events.add({
        source: 'console',
        level: 'info',
        message: '自动上线完成，等待主控连接',
      });
    } catch (error) {
      const message = errorText(error);
      const canRetry = this.enabled() && !this.cancelled && this.attempt < this.attempts;
      if (!canRetry) {
        this.finished = true;
        this.runtime.events.add({
          source: 'console',
          level: 'error',
          message: `自动上线失败：${message}`,
        });
        return;
      }
      this.runtime.events.add({
        source: 'console',
        level: 'warn',
        message: `自动上线失败（${label}）：${message}；${Math.round(this.retryMs / 1000)}s 后重试`,
      });
      this.#schedule(this.retryMs);
    } finally {
      this.running = false;
    }
  }
}
