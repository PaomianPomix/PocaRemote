// Windows 开机自启：写 HKCU\...\Run 的 PocaConsole 值，指向控制台启动脚本。
// 只动自己的值；读取失败按「未启用」处理，不抛出。--dry-run 下不写注册表。
import { spawn } from 'node:child_process';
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

/** 注册表里写入的命令行：隐藏窗口启动同一控制台，不重复构建。 */
export function autostartCommand() {
  const ps = powershellExe();
  const script = launcherScriptPath();
  // 登录自启不弹 UAC：用 -NoElevate 保持普通权限（桌面远程可用）。需要给原神等
  // requireAdministrator 游戏注入输入时，由用户手动以管理员身份运行 start-console.ps1。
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
