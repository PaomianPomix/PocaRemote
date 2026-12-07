// Windows 开机自启：写 HKCU\...\Run 的 PocaConsole 值。
// 优先指向安装根目录的静默启动器 poca-launcher.exe --autostart：GUI 子系统 + CREATE_NO_WINDOW，
// 登录时不会闪 PowerShell 控制台；启动器不存在时回退到 Windows PowerShell 5.1 直接跑脚本
// （旧安装/开发树）。两个入口都带 -NoElevate：登录自启不弹 UAC，保持普通权限。
// P1 的受保护服务化自启（Program Files + 服务/计划任务）尚未实现，这里不创建任务或服务。
// 只动自己的值；读取失败按「未启用」处理，不抛出。--dry-run 下不写注册表。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { runCommand } from './util.mjs';

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'PocaConsole';

function powershellExe() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** 控制台启动脚本的绝对路径（daemon/main.mjs 的上一级目录）。 */
export function launcherScriptPath() {
  return path.resolve(path.dirname(process.argv[1] ?? __filename), '..', 'start-console.ps1');
}

/** 安装根目录的静默启动器：<安装根>\poca-launcher.exe（脚本在它旁边的 poca-console\ 下）。 */
export function launcherExePath() {
  return path.resolve(path.dirname(process.argv[1] ?? __filename), '..', '..', 'poca-launcher.exe');
}

/** 注册表里写入的命令行：优先无控制台窗口的 GUI 启动器，缺失时回退到隐藏的 PowerShell。 */
export function autostartCommand() {
  const launcher = launcherExePath();
  if (existsSync(launcher)) {
    return `"${launcher}" --autostart`;
  }
  const ps = powershellExe();
  const script = launcherScriptPath();
  // 旧安装/开发树没有启动器时才走这里：-NoElevate 保证登录不弹 UAC；需要给原神等
  // requireAdministrator 游戏注入输入时，由用户手动以管理员身份运行一次控制台。
  return `"${ps}" -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${script}" -NoElevate`;
}

/** 读取当前是否已注册（只比较值是否存在，不解析细节）。 */
export async function isAutoStartEnabled() {
  try {
    const result = await runCommand('reg', ['query', RUN_KEY, '/v', RUN_VALUE], { timeout: 5000 });
    return result.code === 0 && /PocaConsole/.test(result.stdout ?? '');
  } catch {
    return false;
  }
}

/**
 * 启用/停用开机自启。
 * dryRun 只返回期望状态，不改注册表（联调与验收不会碰用户的自启项）。
 */
export async function setAutoStart(enabled, { dryRun = false } = {}) {
  if (dryRun) return { ok: true, autoStartActive: false, dryRun: true };
  if (enabled) {
    const command = autostartCommand();
    const result = await runCommand(
      'reg',
      ['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', command, '/f'],
      { timeout: 8000 },
    );
    if (result.code !== 0) {
      throw new Error((result.stderr || 'reg add 失败').trim());
    }
    return { ok: true, autoStartActive: true };
  }
  const result = await runCommand('reg', ['delete', RUN_KEY, '/v', RUN_VALUE, '/f'], {
    timeout: 8000,
  });
  // 值本来就不存在时 reg delete 返回非 0，视为已停用。
  if (result.code !== 0 && !/unable to find|找不到/i.test(`${result.stderr} ${result.stdout}`)) {
    throw new Error((result.stderr || 'reg delete 失败').trim());
  }
  return { ok: true, autoStartActive: false };
}
