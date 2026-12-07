#!/usr/bin/env node
// poca-console daemon 入口。
// 用法：node main.mjs [--dry-run] [--dev] [--port 47800] [--state-dir ...] [--data-dir ...] [--dist ...] [--bin-dir ...]
// 只绑定 127.0.0.1；控制台端口被占用时退出（单实例）。
import path from 'node:path';
import { EventStore } from './lib/events.mjs';
import { AdminSession } from './lib/admin.mjs';
import { AutoOnline } from './lib/autoonline.mjs';
import { DryRunController } from './lib/dry.mjs';
import { HostController } from './lib/controller.mjs';
import { writeAudioTakeoverPolicy } from './lib/bootstrap.mjs';
import { DriverManager } from './lib/driver.mjs';
import { StateCollector } from './lib/state.mjs';
import { createConsoleServer } from './lib/server.mjs';
import { DEFAULT_PROBE_PATH, SecureDesktopMonitor } from './lib/secure-desktop.mjs';
import {
  DAEMON_VERSION,
  DEFAULT_CONSOLE_PORT,
  defaultDataDir,
  loadSettings,
  makePaths,
} from './lib/settings.mjs';
import { errorText, existsFileSync, withTimeout } from './lib/util.mjs';

const BIND_HOST = '127.0.0.1';

function envValue(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseArgs(argv) {
  const options = {};
  const takeValue = (name, inline, index) => {
    if (inline !== undefined) return inline;
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) throw new Error(`参数 --${name} 缺少值`);
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`未知参数：${arg}`);
    const body = arg.slice(2);
    const eq = body.indexOf('=');
    const name = eq >= 0 ? body.slice(0, eq) : body;
    const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
    switch (name) {
      case 'help':
      case 'h':
        options.help = true;
        break;
      case 'dry-run':
      case 'dryrun':
        options.dryRun = true;
        break;
      case 'dev':
        options.dev = true;
        break;
      case 'port':
        options.port = takeValue(name, inline, i);
        if (inline === undefined) i += 1;
        break;
      case 'state-dir':
        options.stateDir = takeValue(name, inline, i);
        if (inline === undefined) i += 1;
        break;
      case 'data-dir':
        options.dataDir = takeValue(name, inline, i);
        if (inline === undefined) i += 1;
        break;
      case 'dist':
        options.distDir = takeValue(name, inline, i);
        if (inline === undefined) i += 1;
        break;
      case 'bin-dir':
        options.binDir = takeValue(name, inline, i);
        if (inline === undefined) i += 1;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function printHelp() {
  process.stdout.write(
    [
      'poca-console daemon —— Windows 被控端本地控制守护（零 npm 依赖）',
      '',
      '用法：node main.mjs [选项]',
      '',
      '  --port <n>        控制台端口（默认 47800；0 = 随机端口，仅供测试）',
      '  --dev             开发模式：CORS 允许 http://127.0.0.1:5173（Vite）',
      '  --dry-run         模拟模式：不启动/不杀真实进程，输出模拟状态与指标',
      '  --state-dir <d>   覆盖被控端状态目录（默认 %LOCALAPPDATA%\\PocaRemote\\AccountHost）',
      '  --data-dir <d>    覆盖控制台数据目录（默认 %LOCALAPPDATA%\\PocaRemote\\Console）',
      '  --dist <d>        覆盖静态资源目录（默认 host/poca-console/web/dist）',
      '  --bin-dir <d>     覆盖二进制目录（默认仓库 dist/m1/PocaRemote-Windows-Host-326）',
      '  --help            显示帮助',
      '',
      '环境变量：POCA_CONSOLE_DRY_RUN=1 / POCA_CONSOLE_PORT / POCA_CONSOLE_STATE_DIR /',
      '          POCA_CONSOLE_DATA_DIR / POCA_CONSOLE_DIST_DIR / POCA_CONSOLE_BIN_DIR',
      '',
    ].join('\n'),
  );
}

function resolvePort(cli, env, settings) {
  const raw = cli.port ?? envValue('POCA_CONSOLE_PORT') ?? settings.consolePort ?? String(DEFAULT_CONSOLE_PORT);
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`控制台端口无效：${raw}`);
  return port;
}

async function main() {
  let cli;
  try {
    cli = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[console] ${errorText(error)}\n`);
    printHelp();
    process.exit(2);
  }
  if (cli.help) {
    printHelp();
    return;
  }

  const dryRun = Boolean(cli.dryRun) || envValue('POCA_CONSOLE_DRY_RUN') === '1';
  const devMode = Boolean(cli.dev) || envValue('POCA_CONSOLE_DEV') === '1';

  const paths = makePaths({
    stateDir: cli.stateDir ?? envValue('POCA_CONSOLE_STATE_DIR'),
    dataDir: cli.dataDir ?? envValue('POCA_CONSOLE_DATA_DIR'),
    distDir: cli.distDir ?? envValue('POCA_CONSOLE_DIST_DIR'),
    binDir: cli.binDir ?? envValue('POCA_CONSOLE_BIN_DIR'),
  });
  const settings = await loadSettings(paths, {
    binDirOverride: cli.binDir ?? envValue('POCA_CONSOLE_BIN_DIR') ?? null,
  });

  const runtime = {
    version: DAEMON_VERSION,
    paths,
    settings,
    events: null,
    startedAt: Date.now(),
    dryRun,
    devMode,
    consolePort: 0,
    collector: null,
    controller: null,
    driver: null,
    displayMode: null,
    autoOnline: null,
    secureDesktop: null,
  };

  // 开机自启注册表是本机事实：设置里开启但没有注册项时补写，关闭时移除。
  // 只有默认数据目录才代表“本机控制台”；--data-dir 临时目录（测试/联调）不能拿
  // 自己的默认 autoStart=false 去删用户真实的 HKCU Run 值。
  try {
    const usingDefaultDataDir = path.resolve(paths.dataDir) === path.resolve(defaultDataDir());
    if (usingDefaultDataDir) {
      const { isAutoStartEnabled, setAutoStart } = await import('./lib/autostart.mjs');
      const active = await isAutoStartEnabled();
      if (Boolean(settings.autoStart) !== active && !dryRun) {
        await setAutoStart(Boolean(settings.autoStart), { dryRun });
      }
    }
  } catch {
    /* 自启是可选能力，失败不阻塞控制台启动 */
  }

  // 让状态目录里的音频策略与 console.json 对齐；上线前 controller 会再写一次。
  try {
    await writeAudioTakeoverPolicy(paths.audioPolicyFile, settings.audioTakeover !== false);
  } catch (error) {
    process.stderr.write(`[console] 写入音频接管策略失败：${errorText(error)}\n`);
  }

  const events = new EventStore({ file: paths.eventsFile });
  await events.init();
  runtime.events = events;

  // 管理员会话：启动时只读「记住登录」的元信息，令牌解密与 /api/me 校验推迟到首次访问服务管理。
  runtime.admin = new AdminSession(runtime);
  try {
    const adminState = await runtime.admin.init();
    if (adminState.pendingRestore) {
      process.stdout.write('[console] 管理会话：检测到「记住登录」，首次打开服务管理时恢复\n');
    }
  } catch {
    /* 管理员功能是可选能力，初始化失败不阻塞控制台启动 */
  }

  const controller = dryRun ? new DryRunController(runtime) : new HostController(runtime);
  runtime.controller = controller;
  try {
    const driver = new DriverManager({ runtime, dryRun });
    runtime.driver = driver;
    await driver.init();
  } catch (error) {
    // 驱动管理初始化失败（例如清单损坏）不影响控制台其余功能；/api/driver 会返回 driver_unavailable。
    runtime.driver = null;
    const message = `虚拟屏驱动管理初始化失败（该功能不可用）：${errorText(error)}`;
    process.stderr.write(`[console] ${message}\n`);
    events.add({ source: 'console', level: 'error', message });
  }
  const collector = new StateCollector({ runtime, controller });
  runtime.collector = collector;
  await collector.init();

  // 安全桌面（UAC/锁屏）检测（P2）：只读 PowerShell 探针 + 两样本去抖。
  // 只把 active 暴露给状态与事件流，用于本机控制台提示；不做 SYSTEM helper、
  // GDI 采集、输入注入或 HID（P3/P4 待定）。探针缺失/失败只降级，不影响启动。
  const secureDesktop = new SecureDesktopMonitor({
    probePath: DEFAULT_PROBE_PATH,
    eventStore: events,
    logger: (detail) => process.stderr.write(`[console] 安全桌面检测降级：${detail}\n`),
  });
  runtime.secureDesktop = secureDesktop;
  if (!dryRun) secureDesktop.start();

  const server = createConsoleServer({ runtime, collector, controller });
  let port;
  try {
    port = resolvePort(cli, process.env, settings);
  } catch (error) {
    process.stderr.write(`[console] ${errorText(error)}\n`);
    secureDesktop.stop();
    collector.stop();
    events.close();
    process.exit(2);
  }

  await new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error?.code === 'EADDRINUSE') {
        process.stderr.write(
          `[console] 无法监听 ${BIND_HOST}:${port}：端口已被占用。` +
            '可能已有 poca-console 实例在运行（一次只允许一个 daemon），请先关闭旧实例。\n',
        );
        secureDesktop.stop();
        collector.stop();
        events.close();
        process.exit(3);
      }
      reject(error);
    });
    server.listen(port, BIND_HOST, resolve);
  }).catch((error) => {
    process.stderr.write(`[console] 监听失败：${errorText(error)}\n`);
    secureDesktop.stop();
    collector.stop();
    events.close();
    process.exit(1);
  });

  const actualPort = server.address()?.port ?? port;
  runtime.consolePort = actualPort;

  const distReady = existsFileSync(`${paths.distDir}/index.html`);
  const lines = [
    `[console] PocaRemote 控制台守护 v${DAEMON_VERSION}`,
    `[console] 监听 http://${BIND_HOST}:${actualPort}（仅回环）`,
    `[console] 模式：${dryRun ? 'dry-run（模拟状态，不启动真实进程）' : '真实控制'}${devMode ? ' + dev（CORS 允许 5173）' : ''}`,
    `[console] 状态目录：${paths.stateDir}`,
    `[console] 数据目录：${paths.dataDir}`,
    `[console] 静态资源：${distReady ? paths.distDir : `${paths.distDir}（未构建，将返回提示页）`}`,
    `[console] 服务端：${settings.serverUrl ?? '未配置'}${settings.serverUrl ? '' : '（等待设置或设备登记）'}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);

  // 启动后自动上线：开机自启/登录自启把控制台拉起来后，按设置自动上线一次，
  // 不需要用户再点「上线」。设置关闭时不排期；设备未登记时只写事件并跳过。
  const autoOnline = new AutoOnline({ runtime, controller });
  runtime.autoOnline = autoOnline;
  if (autoOnline.start()) {
    process.stdout.write('[console] 自动上线：已排期（autoOnline 开启）\n');
  }

  let shuttingDown = false;
  async function shutdown(reason) {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`[console] 收到 ${reason}，正在清理...\n`);
    autoOnline.cancel('控制台退出');
    try {
      runtime.secureDesktop?.stop?.();
    } catch {
      /* 探针清理失败不影响退出 */
    }
    collector.stop();
    try {
      await runtime.driver?.shutdown?.();
    } catch (error) {
      process.stderr.write(`[console] 驱动操作清理未完成：${errorText(error)}\n`);
    }
    try {
      await withTimeout(controller.shutdown(), 12000, 'shutdown timeout');
    } catch (error) {
      process.stderr.write(`[console] 清理未完成：${errorText(error)}\n`);
    }
    try {
      controller.close?.();
    } catch {
      /* ignore */
    }
    try {
      events.close();
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 2000).unref?.();
    });
    process.exit(0);
  }

  // POST /api/console/quit（托盘「退出程序」/ start-console.ps1 -Stop）复用同一套优雅退出：
  // 先停自己拉起的 Sunshine 与账号代理，再关闭事件与服务，不做强制杀进程。
  runtime.requestShutdown = shutdown;

  process.on('SIGINT', () => {
    shutdown('SIGINT').catch(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM').catch(() => process.exit(0));
  });
  process.on('uncaughtException', (error) => {
    process.stderr.write(`[console] 未捕获异常：${errorText(error)}\n`);
    if (!server.listening) process.exit(1);
  });
  process.on('unhandledRejection', (error) => {
    process.stderr.write(`[console] 未处理的 Promise 拒绝：${errorText(error)}\n`);
  });
  // 兜底：任何退出路径（含未捕获异常）都回收探针子进程，避免留下隐藏的 powershell。
  process.on('exit', () => {
    try {
      runtime.secureDesktop?.stop?.();
    } catch {
      /* ignore */
    }
  });
}

main().catch((error) => {
  process.stderr.write(`[console] 启动失败：${errorText(error)}\n`);
  process.exit(1);
});
