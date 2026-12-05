// 账号登记后补 Sunshine 运行配置：只有缺文件时才写，绝不覆盖用户已调好的配置。
// 另外在启动 Sunshine 前把本次需要的主机配置项（native_pen_touch）合并进老配置：
// 只补缺失的行，不重排、不删除；已有同名字段（含显式 false）保持用户设置。
import fs from 'node:fs/promises';
import { existsFileSync, readTextSafe, writeFileAtomic } from './util.mjs';

/** Windows 原生触摸注入（T4）：Sunshine 需要 native_pen_touch = true 才接收 pen/touch 事件。 */
export const NATIVE_PEN_TOUCH_LINE = 'native_pen_touch = true';

function hasKey(text, key) {
  const re = new RegExp(`^\\s*${key}\\s*=`, 'i');
  return String(text ?? '')
    .split(/\r?\n/)
    .some((line) => re.test(line));
}

export async function ensureSunshineConf(paths, settings) {
  if (existsFileSync(paths.sunshineConf)) return false;
  const port = Number(settings.port) || 47989;
  const lines = [
    `port = ${port}`,
    'origin_web_ui_allowed = pc',
    // T4（Windows 原生触摸）依赖该项；新生成的配置默认开启。
    NATIVE_PEN_TOUCH_LINE,
    `cert = ${paths.streamCert}`,
    `pkey = ${paths.streamKey}`,
    `file_state = ${paths.stateDir}\\sunshine-state.json`,
    `file_apps = ${paths.stateDir}\\apps.json`,
    `log_path = ${paths.sunshineLog}`,
  ];
  await fs.mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(paths.sunshineConf, `${lines.join('\n')}\n`, 'utf8');
  return true;
}

/**
 * 写入主机音频接管策略：`1` = 串流时接管音频输出（上游默认），`0` = 保留本机播放设备。
 * Sunshine 在每次新串流开始时读取该文件；先写临时文件再原子重命名，避免读到半个值。
 * 写入失败抛错，由调用方决定是否阻塞上线或保存。
 */
export async function writeAudioTakeoverPolicy(file, takeover) {
  await writeFileAtomic(file, `${takeover === false ? '0' : '1'}\n`);
}

/**
 * 启动 Sunshine 前确保老配置里存在 native_pen_touch = true。
 * 只追加缺失的行（保留原文件所有内容与顺序），已有同名字段时不动（显式 false 视为用户选择）；
 * 配置文件不存在时什么都不做（由 ensureSunshineConf 负责生成模板）。
 * 返回 {changed, detail}；写入失败抛错，由调用方决定是否阻塞上线。
 */
export async function ensureSunshinePenTouch(paths) {
  if (!existsFileSync(paths.sunshineConf)) return { changed: false, detail: 'missing_conf' };
  // 读失败必须报错：这里会把原内容追加一行后原子重写，读不到内容却继续写会清空配置。
  const text = await readTextSafe(paths.sunshineConf);
  if (text === null || text === undefined) {
    throw new Error(`无法读取 sunshine.conf（${paths.sunshineConf}）；未修改配置`);
  }
  if (hasKey(text, 'native_pen_touch')) return { changed: false, detail: 'present' };
  const body = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`;
  // 先写临时文件再原子重命名，避免 Sunshine 读到半行配置。
  await writeFileAtomic(paths.sunshineConf, `${body}${NATIVE_PEN_TOUCH_LINE}\n`);
  return { changed: true, detail: 'appended' };
}
