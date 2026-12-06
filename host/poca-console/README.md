# PocaRemote 被控端控制台

Windows 被控端的本地控制台：把原来靠 PowerShell 交互脚本完成的「登录 → 注册设备 → 拉起 Sunshine 与账号代理 → 准备虚拟屏驱动 → 探测虚拟屏」收敛成一个本地窗口。

```
host/poca-console/
├─ web/                 Vite + React 19 + Tailwind v4 的 SPA（构建产物由守护进程托管）
├─ daemon/              零 npm 依赖的 Node 控制守护（127.0.0.1:47800）
├─ design/tokens.json   「泳池水青」设计令牌（Web 与 Android 共用）
├─ tray.ps1             通知区托盘（打开主界面 / 状态速览 / 退出程序）
├─ console-window.ps1   主界面窗口的打开、激活与关闭（start-console 与托盘共用）
└─ start-console.ps1    一键启动：构建前端 → 起守护 → 起托盘 → 打开 Edge 应用窗口
```

设计规范见 [docs/host-console-design.md](../../docs/host-console-design.md)，本地 API 契约见 [docs/host-console-api.md](../../docs/host-console-api.md)，虚拟屏驱动管理（下载/安装/启用/禁用、固定哈希、故障排查）见 [docs/host-console-driver.md](../../docs/host-console-driver.md)，服务端管理（管理员登录与用户/设备/权限/审计）见 [docs/host-console-server-admin.md](../../docs/host-console-server-admin.md)。

## 运行

```powershell
# 生产用法：构建前端 + 启动守护与托盘 + 打开窗口
.\start-console.ps1

# 模拟状态（不启动真实 Sunshine/账号代理；用于演示与 UI 验收）
.\start-console.ps1 -DryRun

# 只起守护与托盘，不打开窗口（之后可从托盘打开主界面）
.\start-console.ps1 -NoWindow

# 不启动托盘（例如只做后台守护；关闭窗口后需重新运行脚本或手动打开地址）
.\start-console.ps1 -NoTray

# 停止守护、托盘与窗口（先请求优雅退出，下线 Sunshine/账号代理）
.\start-console.ps1 -Stop

# 不请求管理员权限（默认会请求；见下方「管理员权限与受保护游戏」）
.\start-console.ps1 -NoElevate
```

**管理员权限与受保护游戏**：Sunshine 由本脚本拉起，`start-console.ps1` 默认请求管理员权限（UAC），让 Sunshine 以高完整性运行。原神等声明 `requireAdministrator` 的游戏运行在高完整性级别，Windows UIPI 会丢弃中完整性进程的 `SendInput`——表现为「桌面/记事本能输入，游戏内键鼠无响应」。以管理员启动控制台后即正常；不需要时可加 `-NoElevate`。开机自启使用 `-NoElevate` 保持普通权限（登录不弹 UAC，桌面远程可用；受保护游戏请手动以管理员身份运行一次控制台）。`-DryRun` 不启动真实被控端，也不请求提权。

托盘图标常驻通知区：左键打开/激活主界面；右键菜单为「打开主界面 / 状态速览 / 退出程序」。关闭主界面窗口不会停止守护，托盘仍在；「退出程序」会请求守护优雅退出（下线被控端），随后关闭窗口并退出托盘。守护异常消失时，托盘会关闭窗口并自行退出，不留下点不动的图标。

开发模式（两个终端）：

```powershell
# 终端 1：控制守护（CORS 允许 5173）
node daemon/main.mjs --dev --dry-run
# 终端 2：Vite
cd web; pnpm dev
# 打开 http://127.0.0.1:5173/?demo=session#/overview
```

`?demo=idle|online|session` 是前端内置的离线演示数据源，仅在显式带上该参数时启用；正常使用时前端只读守护进程的 `/api/state`。

## 本轮能力

| 区域 | 已实现 | 说明 |
|---|---|---|
| 状态聚合 | 被控端状态机、Sunshine/账号代理/虚拟屏驱动三项组件状态、服务端可达性与延迟、局域网地址、NAT 类别、会话与链路指标 | 复用 `%LOCALAPPDATA%\PocaRemote\AccountHost` 的既有登记、配置与日志 |
| 一键上下线 | `POST /api/host/start\|stop` 拉起/回收 Sunshine 与账号代理，幂等、带状态机 | 只管理自己拉起的进程；外部同名进程只读展示 |
| 账号 | 设备登记：填账号密码登录一次即登记本机为被控设备（DPAPI 保护令牌，写 `device.json`），已登记时显示设备身份 | 不保存账号密码；不提供注销/换账号，换服务需先移除旧身份 |
| 开机自启 | 注册/移除 HKCU Run 的 `PocaConsole`，指向 `start-console.ps1`（登录后自动打开控制台窗口）；界面标签显示注册表实测状态；同一张卡片的「启动后自动上线」让控制台被自启拉起后自动拉起 Sunshine 与账号代理（失败重试两次，未登记设备时跳过） | 不接管计划任务，不做提权自启 |
| 托盘 | 通知区图标按状态着色；左键打开/激活主界面；右键「打开主界面 / 状态速览 / 退出程序」；状态速览六行（被控端、设备、会话、服务端、虚拟屏、控制台）；退出确认后优雅下线并关闭窗口；守护失联自动退出 | 仅 Windows（Windows PowerShell 5.1 + WinForms）；关闭窗口不退出；自启仍会打开窗口 |
| 虚拟屏驱动管理 | 显示页驱动卡：MttVDD 下载/安装/启用/禁用，按状态给按钮与确认条；固定 `25.7.23` 驱动包 + `nefcon 1.14.0` 的 SHA-256 与 Authenticode 校验；直连 + 内置/自定义镜像回退；UAC 提权安装与设备启停，操作进度/失败重试 | 不卸载、不重启、不改安全策略/显示拓扑；只管理 `Root\MttVDD`；首次安装需在无驱动测试机验收 |
| 虚拟屏 | 驱动 `--probe` 探测与就绪状态；显示模式（物理/虚拟/隐私）可离线预设、在线切换（重启 Sunshine，短暂断流） | 驱动 attach/detach 仍由 Sunshine 完成；控制台负责驱动的获取与启用/禁用 |
| 日志 | 组件日志只读 tail、事件流、级别过滤 | 不写、不滚动组件日志 |
| 服务端管理 | 侧栏「服务端 → 服务管理」：管理员登录账号服务后管理用户（建/改角色/改分组/改密码/禁用/删除）、设备（审批/撤销/删除，带待审批筛选）、分组、能力权限（按 Registry 分类的默认/允许/拒绝三态与清除覆盖）、审计（筛选/客户端分页）、活跃会话 | 只消费账号服务既有管理 API（`/api/admin/*` 由 daemon 代理）；令牌由 daemon 保管，密码不保存；「记住登录」用 DPAPI 保护后存 `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json`；不承接设备创建（一次性 device_token 不落盘） |
| 设置 | 服务端地址、设备名、端口、控制台端口、二进制目录、开机自启、启动后自动上线、音频接管（关闭后串流保留本机扬声器，下次串流生效）、虚拟屏驱动下载源（自动/直连/镜像 + 自定义前缀） | 写入 `%LOCALAPPDATA%\PocaRemote\Console\console.json`；音频策略另写状态目录 `host-audio` 供 Sunshine 每次串流读取 |

未完成（后续轮次）：真实 RTT 采样（需 agent 落日志或读服务端）、虚拟屏驱动首次安装在无驱动测试机上的真机验收（含证书未受信导入分支）、安装包与服务化常驻。托盘的高 DPI/多显示器与通知区折叠未单独验收。

### 托盘

`tray.ps1` 由 `start-console.ps1` 以隐藏窗口启动（`powershell.exe -NoProfile -STA`），每 2s 从 `/api/state` 读取状态，不读令牌。图标是品牌方标 `brand\poca-tray-32.png`（与 Web favicon 同一枚图标，由 `tools/generate-icons.py` 生成），右下状态点：绿＝在线，琥珀＝服务不可达/在线不可用/中继会话，青＝启动中/停止中，红＝错误，灰＝离线或守护未连接。

- 打开主界面：已有窗口时激活并前置，不重复开窗；没有窗口时用独立 `edge-profile` 起一个 Edge 应用窗口。
- 状态速览：只读六行（被控端、设备、会话、服务端、虚拟屏、控制台）+「刷新状态」。
- 退出程序：在线或有会话时先确认后果；确认后调用 `POST /api/console/quit`，被控端下线后关闭窗口并退出托盘。旧守护没有该端点时退回 `/api/host/stop` 再结束进程。
- 诊断日志：`%LOCALAPPDATA%\PocaRemote\Console\tray.log`（≤512KB 滚动）；`tray.out.log` / `tray.err.log` 为宿主重定向输出。

```powershell
# 无窗口自检：状态视图、图标与菜单（不创建托盘图标）
powershell -NoProfile -STA -File .\tray.ps1 -SelfTest

# 从运行中的守护读取一次状态，输出 JSON（守护未运行返回 1）
powershell -NoProfile -STA -File .\tray.ps1 -Probe -Port 47800
```

托盘脚本必须保存为 **UTF-8 with BOM**：Windows PowerShell 5.1 会按 ANSI 读取无 BOM 的 UTF-8，中文会变乱码。

## 安全边界

- 守护只绑定 `127.0.0.1`，动作接口校验 `Origin` / `Sec-Fetch-Site`。
- 设备令牌经 DPAPI 解密后只存在于子进程环境变量，不出现在命令行、日志或 API 响应里。
- 服务端管理：管理员密码只在一次登录请求里使用，不保存；服务端 Bearer 令牌只存 daemon 内存，只有「记住登录」才经当前 Windows 用户 DPAPI 保护后落盘（`Console\admin-session.json`，退出登录/失效/服务地址变更即删除）；令牌不进 SPA 响应、事件流或 `/api/state`。
- 默认不删除、不改写被控端状态目录中的登记与票据；只有用户主动登记时写 `device.json`，上线时补齐 `sunshine.conf` 的 `native_pen_touch`，以及按「音频接管」设置原子写 `host-audio` 策略文件；自启只写自己的 `HKCU\...\Run\PocaConsole` 值。
- 虚拟屏驱动管理：安装/启用/禁用要求被控端离线，一次只允许一个操作，已存在设备拒绝重复安装，检测失败拒绝改动；提权只经 UAC 弹窗（可取消）；只管理 ROOT 枚举的 MttVDD；不卸载、不重启、不改 Secure Boot / 测试签名 / GPO / 显示拓扑。
- 详见 [API 契约 · 安全边界](../../docs/host-console-api.md#4-安全边界) 与 [驱动管理 · 安全边界](../../docs/host-console-driver.md#8-安全边界)。
