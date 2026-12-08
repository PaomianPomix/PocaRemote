# poca-console daemon（被控端本地控制守护）

PocaRemote Windows 被控端的本地控制守护进程：托管控制台 SPA，把 `start-account-host.ps1` 的启动编排收成一个本地 HTTP 服务（`http://127.0.0.1:47800`），并持续采集 Sunshine / 账号代理 / 虚拟屏驱动 / 会话 / 网络状态；负责虚拟屏驱动（MttVDD）的下载 / 安装 / 启用 / 禁用，并为通知区托盘提供 `/api/console/quit` 优雅退出入口。

实现依据：`docs/host-console-api.md`（契约）、`docs/host-console-design.md`（页面消费方式）与 `docs/host-console-driver.md`（驱动管理流程与运维）。零 npm 运行时依赖，只使用 Node 24 内建模块（`http/fs/child_process/os/net/path/url/crypto` + 全局 `fetch`）。

## 启动

在 `host/poca-console/daemon/` 下执行：

```powershell
# 真实控制（会拉起 sunshine.exe / pocahost-agent.exe）
node main.mjs

# 模拟模式（不启动/不杀真实进程，输出模拟状态与指标，供前端联调与视觉 QA）
node main.mjs --dry-run
node main.mjs --dry-run --port 47800

# 开发模式（前端用 Vite 跑在 5173，daemon 允许其 CORS 跨域）
node main.mjs --dev
```

启动后打开 `http://127.0.0.1:47800`；既可用普通浏览器窗口，也可用 Edge `--app=http://127.0.0.1:47800` 做成独立窗口。

### 命令行参数

| 参数 | 说明 |
|---|---|
| `--port <n>` | 控制台端口，默认 `47800`；`0` 表示随机端口（仅测试用） |
| `--dry-run` | 模拟模式，同环境变量 `POCA_CONSOLE_DRY_RUN=1` |
| `--dev` | 开发模式，CORS 允许 `http://127.0.0.1:5173`，同 `POCA_CONSOLE_DEV=1` |
| `--state-dir <d>` | 覆盖被控端状态目录（默认 `%LOCALAPPDATA%\PocaRemote\AccountHost`） |
| `--data-dir <d>` | 覆盖控制台数据目录（默认 `%LOCALAPPDATA%\PocaRemote\Console`） |
| `--dist <d>` | 覆盖前端静态资源目录（默认 `host/poca-console/web/dist`） |
| `--bin-dir <d>` | 覆盖二进制目录（默认仓库 `dist/m1/PocaRemote-Windows-Host-326`） |
| `--help` | 帮助 |

同名环境变量：`POCA_CONSOLE_DRY_RUN` / `POCA_CONSOLE_DEV` / `POCA_CONSOLE_PORT` / `POCA_CONSOLE_STATE_DIR` / `POCA_CONSOLE_DATA_DIR` / `POCA_CONSOLE_DIST_DIR` / `POCA_CONSOLE_BIN_DIR`。

## 目录与路径约定

| 路径 | 说明 |
|---|---|
| `stateDir` = `%LOCALAPPDATA%\PocaRemote\AccountHost` | 被控端状态目录。默认只读复用：`device.json`（只取 `service`/`id`，绝不解密或回传 `protected_token`）、`sunshine.conf`（port/cert/日志路径）、`stream-cert.pem`、`sunshine.log`、`agent.log`、`poca-session.json`（只读 `session_id`/`expires_at`）。**例外**：用户主动「登记」时原子写 `device.json`（DPAPI 令牌），缺 `sunshine.conf` 时写一份模板；上线前补齐 `native_pen_touch`；按「音频接管」设置原子写 `host-audio` 策略文件（daemon 启动、上线前与设置变更时） |
| `dataDir` = `%LOCALAPPDATA%\PocaRemote\Console` | daemon 自己的数据：`console.json`（设置，尽力收紧 ACL）、`events.jsonl`（事件，超过 1MB 滚动为 `.1`）、`admin-session.json`（可选：管理员「记住登录」的 DPAPI 密文令牌，退出登录/失效时删除）、`driver\`（驱动管理：`<release>\<arch>\*.zip` 与 `.meta.json`、`tool\nefcon-<version>\`、`stage\`、`logs\`）；托盘同目录写 `tray.log` / `tray.pid` / `tray.out.log` / `tray.err.log` 与 `edge-profile\` |
| `binDir` | 发行二进制目录：`sunshine.exe`、`pocahost-agent.exe`、`poca-display-guard.exe`、`assets\apps.json` |
| `dist` = `host/poca-console/web/dist` | 前端构建产物；缺失时 daemon 返回提示页，不崩溃 |

设置文件 `console.json` 字段：`serverUrl`、`deviceName`、`port`、`binDir`、`consolePort`、`autoStart`、`autoOnline`、`audioTakeover`、`driverSource`、`driverMirror`。默认值从 `device.json` / `sunshine.conf` 推导（服务地址、Sunshine 端口）；`autoStart` 与 `autoOnline` 默认 `false`（自启后不自动上线，需用户在设置页显式开启），`audioTakeover` 默认 `true`（沿用上游：串流时接管默认播放设备），`driverSource` 默认 `auto`，`driverMirror` 默认 `null`。注意：`port` 只保存为用户设置，daemon 不写 `sunshine.conf`；实际拉起的 Sunshine 端口以 `sunshine.conf` 为准，两者应保持一致。

## 日志解码

日志 tail 先按字节切行、再逐行解码：整行是合法 UTF-8 就保持 UTF-8，否则整行按 ANSI 代码页回退（GB18030 → GBK → latin1）。原因是 Sunshine 的 socket 错误文本来自 `boost::system::error_code::message()`，中文 Windows 下是 GBK 字节（例如 `由于目标计算机积极拒绝，无法连接。`），整文件按 UTF-8 读会得到一串 U+FFFD，也就是日志面板里的乱码。`/api/logs` 与 `/api/state.events` 走同一路径，历史日志同样按此规则解码。非中文代码页的系统上回退仍可能解错，但不会再出现替换符。

## API 一览

读接口（`GET`）：

| 端点 | 说明 |
|---|---|
| `/api/healthz` | `{status, version, uptimeSec}` |
| `/api/state` | 整包状态（host/components/display/network/session/events） |
| `/api/logs?source=sunshine\|agent\|guard\|console&lines=200` | 日志 tail（lines 1..2000，逐行容错解码，见「日志解码」） |
| `/api/events` | SSE：`text/event-stream`，每 1s 一条 `event: state` + 整包 state，15s 心跳注释 |
| `/api/settings` | 读取设置（含注册表实测的 `autoStartActive`、`autoOnline`、`audioTakeover`、`driverSource`、`driverMirror`） |
| `/api/account` | 本机登记身份（不含令牌） |
| `/api/driver` | 虚拟屏驱动管理快照（`state.driver` 同源），轮询操作进度用 |
| `/api/admin/session` | 管理员会话摘要（是否登录、名称/角色/服务地址/到期/错误；**不含令牌**）；`?retry=1` 重试「记住登录」恢复 |
| `/api/admin/users` / `/api/admin/groups` / `/api/admin/devices` | 管理员代理：账号服务用户/分组/设备列表（业务字段投影） |
| `/api/admin/capabilities?kind=user\|group\|device&id=<n>` | 管理员代理：能力权限矩阵（18 项 × 三态 × 生效值） |
| `/api/admin/audit?limit=100` | 管理员代理：审计（`limit` 1..500，无 offset） |
| `/api/admin/sessions` | 管理员代理：活跃会话 |

写接口（`POST`/`PUT`）：

| 端点 | 说明 |
|---|---|
| `POST /api/console/quit` | 托盘「退出程序」/ `start-console.ps1 -Stop` 的优雅退出：先返回 `{"ok":true}`，再停本守护拉起的 Sunshine/账号代理、关服务并以 0 退出；调用方以 `/api/healthz` 不可达或进程退出为完成 |
| `POST /api/host/start` | 上线，body 可选 `{"displayMode":"physical\|virtual\|privacy"}`；不传则沿用上次选择；忙时 409 `host_busy`；虚拟屏驱动操作进行中 409 `driver_busy` |
| `POST /api/host/stop` | 下线，幂等；先 agent 后 Sunshine |
| `POST /api/guard/probe` | 虚拟屏驱动 `--probe`（3s 超时） |
| `POST /api/display/mode` | 物理/虚拟/隐私：离线记录「下次上线生效」，在线重启 Sunshine 生效（短暂断流） |
| `POST /api/driver/download` | 驱动/nefcon 下载，body 可选 `{force,source}`；缓存命中返回 `{cached:true}`，否则异步 operation |
| `POST /api/driver/install` | 下载（可选）→ 暂存校验 → UAC 提权安装 `Root\MttVDD` → 回读；已存在设备 409 `already_installed` |
| `POST /api/driver/enable` / `disable` | UAC 提权 `pnputil /enable-device` / `/disable-device`，回读状态；要求被控端离线 |
| `POST /api/driver/refresh` | 强制重新检测驱动包/设备并重读缓存 |
| `POST /api/driver/simulate` | 仅 `--dry-run`：切换驱动模拟状态，供 UI 验收与截图 |
| `POST /api/account/enroll` | 登录一次并登记本机为被控设备（DPAPI 令牌写 `device.json`） |
| `POST /api/service/check` | 请求 `<serverUrl>/api/healthz`（10s 超时） |
| `POST /api/session/disconnect` | 删除票据 `poca-session.json`（Sunshine 断开依赖上游能力） |
| `PUT /api/settings` | 校验并保存设置；`autoStart` 变化时同步 HKCU Run；`autoOnline` 关闭时撤销还在等待中的自动上线（开启在下次启动生效）；`audioTakeover` 变化时原子写 `host-audio` 策略（Sunshine 在每次新串流开始时读取）；`serverUrl` 变化会使已登录/已保存的管理员会话失效 |
| `POST /api/admin/login` | 管理员登录（body `{serverUrl?, name, password, remember?}`）：调账号服务 `/api/auth/login` + `/api/me` 校验 `role=admin`；非管理员 403 `not_admin`；令牌只存内存，`remember:true` 才 DPAPI 落盘 |
| `POST /api/admin/logout` | 注销服务端令牌并清理内存/落盘令牌，幂等 |
| `POST/PATCH/PUT/DELETE /api/admin/*` | 管理代理：用户创建/改角色/禁用/改密码/删除、分组创建/改名/删除、设备审批/撤销/删除、能力 `allow/deny/null` 三态设置 |

错误统一为 `{"error":{"code","message"}}`；未知 API 路径 404 `not_found`。常用：`invalid_mode`/`invalid_server_url`/`invalid_audio_takeover`/`invalid_auto_start`/`invalid_auto_online` 400、`invalid_credentials` 401、`host_busy`/`external_process`/`already_enrolled`/`different_service` 409、`stop_failed`/`autostart_failed`/`audio_policy_failed` 500、`service_unreachable` 502。驱动端点另有 `invalid_source`/`invalid_state`/`invalid_package`/`unsupported_platform` 400，`driver_busy`/`host_online`/`already_installed`/`already_enabled`/`already_disabled`/`not_installed`/`package_missing`/`driver_state_unknown` 409；异步失败只看 `state.driver.operation.error`。管理端点错误为中文映射：`not_admin`/`admin_forbidden`/`admin_required`/`admin_session_expired`/`last_admin`/`user_exists`/`group_exists`/`cannot_delete_self`/`admin_timeout`/`service_unreachable` 等，契约见 [docs/host-console-api.md §3](../../../docs/host-console-api.md#3-服务端管理管理员)。

## 启动后自动上线

`autoOnline=true` 时，daemon 在服务监听成功后 4s 自动执行一次上线（与 `POST /api/host/start` 同一套 `HostController.start()`，沿用「下次上线」的显示模式），用于开机自启/登录自启后无人值守上线：

- 真实模式下先检查 `device.json` 与 `sunshine.conf`：缺任一项写一条 `warn` 事件后跳过（没有可上线的身份），不重试；
- 失败重试 2 次（间隔 20s，覆盖开机初期网络/账号服务尚未就绪），用尽后停在 `error` 并写 `error` 事件，由用户手动上线；
- 等待期间用户关掉 `autoOnline` 会撤消这次尝试；控制台退出时也会取消，不打断正在进行的上线；
- `--dry-run` 同样排期（模拟上线），并可用 `POCA_CONSOLE_AUTO_ONLINE_DELAY_MS` / `POCA_CONSOLE_AUTO_ONLINE_RETRY_MS` 加速自测。

## 虚拟屏驱动管理

复用两个成熟项目：驱动 [VirtualDrivers/Virtual-Display-Driver](https://github.com/VirtualDrivers/Virtual-Display-Driver) `25.7.23` 的 Driver.Only 包（MIT），安装工具 [nefarius/nefcon](https://github.com/nefarius/nefcon) `1.14.0`（MIT）。固定版本、SHA-256、签名者与完整流程见 [`docs/host-console-driver.md`](../../../docs/host-console-driver.md)，这里只列 daemon 侧要点：

| 项 | 实现 |
|---|---|
| 清单 | `driver-manifest.json`：x64 132118 B / `e2421069…`，ARM64 129547 B / `dcd48716…`，nefcon 2085480 B / `a15557da…`；设备 `Root\MttVDD`，Display 类 GUID `{4d36e968-…}` |
| 下载 | 直连 GitHub → 自定义镜像 → 内置 `gh-proxy.com` / `ghfast.top` / `ghproxy.net`（`auto`）；`mirror` 镜像优先、直连兜底；`source:"mirror:<id>"` 只试指定镜像。逐文件大小 + SHA-256 校验，`*.part-*` 临时文件成功后才改名 |
| 缓存 | `<dataDir>\driver\<release>\<arch>\<zip>`、`<dataDir>\driver\tool\nefcon-<version>\`；`.meta.json` 记录来源 |
| 安装 | 解包到 `stage\install-*` → 复核 INF/DLL/CAT 哈希 → 提权 `driver-install.ps1` → Authenticode（SignPath `3CF8CF26…` / Nefarius `FF0CCF31…`）→ 未受信时导入 `.cat` 证书 → `nefconc.exe install Root\MttVDD` → 回读设备 |
| 启用/禁用 | 提权 `driver-device.ps1` → `pnputil /enable-device` / `/disable-device`（失败回退 `Enable-/Disable-PnpDevice`）→ 回读设备状态 |
| 状态 | `pnputil /enum-drivers` 找 `mttvdd.inf`，`pnputil /enum-devices /class {guid}` 找设备；推导 `not-installed` / `staged` / `installed-disabled` / `installed-enabled`，`Started` 且无 ProblemCode 才算启用；其他虚拟适配器只读展示 |
| 安全 | 一次一个操作；安装/启用/禁用要求被控端离线；已存在设备拒绝重复安装；检测失败拒绝改动；提权只经 UAC（可取消）；不卸载、不重启、不改 Secure Boot / 测试签名 / GPO / 显示拓扑 |
| 日志 | 安装/启用/禁用日志归档到 `<dataDir>\driver\logs\`（成功、失败都归档）；每次 UAC 启动器写 `elevation-*.log`；暂存目录操作结束后删除，daemon 启动时清理超过 24 小时的残留 |
| dry-run | 默认模拟 `installed-enabled` + 包/工具已缓存；`/api/driver/simulate` 可切 5 种状态；下载/安装/启用/禁用只走模拟延时，不改系统 |

## 启动/停止流程（真实模式）

1. 解密 `device.json` 的 `protected_token`（`powershell.exe` + DPAPI），令牌只在内存与子进程环境变量 `POCA_DEVICE_TOKEN` 中。
2. 用 `sunshine.conf` 拉起 `sunshine.exe`（env：`POCAREMOTE_ACCOUNT_HOST=1`、`POCAREMOTE_SESSION_FILE=<stateDir>\poca-session.json`），等 `stream-cert.pem` 就绪（≤30s）。拉起前若 `sunshine.conf` 缺少 `native_pen_touch` 行，会原子追加 `native_pen_touch = true`（Windows 原生触摸；老配置补齐、不重复行、已有该行不动）并记录事件。
3. 拉起 `pocahost-agent.exe`：`--server wss://<service>/api/ws --state <stateDir> --stream-cert <cert> --stream-port <conf port> --launcher-pid <daemon pid>`；agent 日志追加到 `agent.log`。
4. 下线：先 `taskkill /PID <agent>` 再 `taskkill /PID <sunshine>`（不带 `/F`），各等 5s 仍未退再 `/F`。
5. 只管理本 daemon 拉起的进程；启动前发现同名外部进程会拒绝上线（409 `external_process`），外部进程只读展示，绝不 kill。

## dry-run 模式

- 不启动、不结束任何真实进程，不读取真实日志；`POST /api/host/start` 后约 1.2s 内 `idle → starting → online`，`components` 变 `running`，出现模拟会话（`client=Pixel 8 Pro`、`path=p2p-direct`、2 小时票据、每秒采样码率/延迟/帧率）。
- `POST /api/host/stop` 约 0.5s 回到 `idle`；`/api/logs` 返回模拟日志；`guard/probe`、`service/check` 返回模拟可达。
- 驱动管理默认模拟 `installed-enabled` + 驱动包/nefcon 已缓存；`POST /api/driver/simulate {"state":"not-installed|staged|installed-disabled|installed-enabled|update-available","package":"cached|absent"}` 切换状态（同步到显示页驱动卡、guard 组件与 `display.guardReady`）；下载/安装/启用/禁用只走模拟延时与进度，不联网、不写缓存、不改系统。真实模式调用 simulate 返回 404 `not_available`。
- 显示模式三态、设备登记、开机自启在 dry-run 下只改内存/返回模拟值：不写 `device.json`、不联网、不碰注册表。
- 静态资源仍托管真实 `web/dist`（不存在时返回提示页），适合前端联调与视觉 QA 截图。

## 故障排查

| 现象 | 原因与处理 |
|---|---|
| 启动即退出，提示端口已被占用 | 一次只允许一个 daemon。先关闭旧实例（或结束占用 47800 的进程）再启动；`--port` 可换端口 |
| `GET /api/state` 里 `guard.state=not-ready` / `display.guardReady=false` | 虚拟屏驱动未就绪：查 `UPDATE-3xx.txt` 与驱动安装；控制台仍可正常上线普通被控 |
| `POST /api/host/start` 返回 `start_failed`，message 含 `DPAPI` | `device.json` 不属于当前 Windows 用户（换用户/换机器）或令牌损坏；用 `start-account-host.ps1` 重新登记设备 |
| agent 退出码 `23` | 账号服务拒绝了设备凭据（device token 被吊销/过期）：重新登录登记设备 |
| agent 退出码 `24` | 另一个 agent 已持有该状态目录的信令锁：先退出旧的启动器/agent，再上线；daemon 不会抢锁或清理票据 |
| `stream-cert.pem` 等待超时 | 看 `<stateDir>\sunshine.log` 的端口冲突/证书错误；确认 47984-48010 未被占用 |
| `GET /api/state` 提示外部进程 | 上次异常退出残留 `sunshine.exe`/`pocahost-agent.exe`：手动关闭后重启 daemon（daemon 不接管外部进程） |
| 打开页面是“前端尚未构建”提示页 | 先构建前端：`cd host/poca-console/web && pnpm install && pnpm build` |
| 托盘图标没有出现 / 退出程序无反应 | 看 `<dataDir>\tray.log` 与 `tray.err.log`；确认 `start-console.ps1` 未带 `-NoTray`、Windows PowerShell 5.1 可用、`tray.ps1` 保存为 UTF-8 with BOM。旧版本 daemon 没有 `/api/console/quit` 时，托盘会先调 `/api/host/stop` 再结束进程 |
| `POST /api/driver/download` 返回 `download_failed` | 无网络、GitHub 不可达或镜像全失败 | 看 `operation.error.message`/`detail`；换 `source`（`auto`/`mirror`/`direct`）或配置可用的 `driverMirror`；`force` 重试 |
| 安装/启用/禁用返回 `409 host_online` | 被控端正在上线/下线流程中 | 先「下线」再操作驱动 |
| 安装返回 `409 already_installed` | 本机已有 `ROOT\MttVDD` 设备 | 控制台不重复安装、不卸载；需要重装时在系统层处理 |
| 操作显示 `elevation_cancelled` / `elevation_unavailable` / `elevation_timeout` | UAC 被取消、无法提权或等待超时 | 重新操作并在 UAC 选「是」；看 `driver\logs\elevation-*.log`；确认当前账户可提权 |
| 安装失败/设备未出现 | INF 安装失败、签名未受信或需要重启 | 看 `<dataDir>\driver\logs\install-<时间戳>.log`（失败日志已归档）与 `driver\logs\elevation-*.log`；重启后重试 |
| `driver_state_unknown` | `pnputil` 枚举失败，无法确认驱动状态 | 点「刷新」或 `POST /api/driver/refresh` 重试；仍失败看 daemon stderr |
| `package_invalid` | 缓存 zip 被篡改/不完整 | `POST /api/driver/download {"force":true}` 重新下载，不要手工改缓存文件 |

## 安全边界

- 仅绑定 `127.0.0.1`；控制台端口被占用即退出（单实例）。
- 动作接口做 CSRF 校验：`Origin` 缺失放行，存在必须是本控制台来源（`--dev` 额外允许 `http://127.0.0.1:5173`）；带 `Sec-Fetch-Site` 时只接受 `same-origin`/`none`。驱动端点同样适用。
- 设备令牌只经 DPAPI 解密到内存，仅通过子进程环境变量 `POCA_DEVICE_TOKEN` 传递，绝不进命令行、日志、`/api/state`、`/api/settings` 或事件文件。
- 服务端管理：管理员密码只在登录请求体里使用一次，不写内存快照/日志/事件/state，不落盘；Bearer 令牌用私有字段保存，不进命令行/日志/事件/HTTP 响应。默认仅内存；「记住登录」才用当前 Windows 用户 DPAPI 保护后写 `Console\admin-session.json`，退出登录、401 失效或 `serverUrl` 变更时删除。管理代理只转发固定端点、只允许 `role=admin` 会话。
- 默认只读复用 `AccountHost`；只有用户主动登记才写 `device.json`（先写临时文件再原子重命名，令牌 DPAPI 保护），缺 `sunshine.conf` 时写模板，不写证书与组件日志。
- 虚拟屏驱动：安装/启用/禁用要求被控端离线；一次只允许一个操作；已存在设备拒绝重复安装；检测失败拒绝改动；提权只经 UAC（可取消）；安装前固定 SHA-256 + Authenticode 双验，签名未受信时只从驱动包 `.cat` 导入必需证书；只管理 ROOT 枚举的 MttVDD；不卸载、不重启、不改 Secure Boot / 测试签名 / GPO / 显示拓扑。
- 注册表只碰自己的自启值：`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `PocaConsole`；其余键只读查询。
- 事件文件与设置文件写入 `%LOCALAPPDATA%\PocaRemote\Console`，事件超过 1MB 滚动；`console.json` 尽力用 `icacls` 限制为当前用户可访问。

## 自测

```powershell
# 语法检查（全部文件）
Get-ChildItem -Recurse -Filter *.mjs | ForEach-Object { node --check $_.FullName }

# 全链 smoke：解析器单测 + 临时目录/随机端口下起 dry-run 服务并断言全部契约端点（58/58，含托盘自检、退出端点、服务端管理 mock 整链与 native_pen_touch 断言）
node scripts/smoke.mjs

# 驱动管理纯逻辑：清单/镜像顺序/CSV 解析/状态推导/设置校验/解包暂存/篡改拒绝（14/14，不联网、不请求管理员）
node scripts/check-driver.mjs

# 驱动安装自检（非提权、不改系统）：缓存包 SHA-256 + Authenticode、driver-install.ps1 -CheckOnly、设备只读回读
node scripts/driver-selftest.mjs --data-dir "$env:LOCALAPPDATA\PocaRemote\Console"
# 缓存缺失时可加 --download 先下载（直连 + 镜像回退）；--keep 保留暂存目录

# 真实会话指标：用真实 sunshine.log 与夹具校验解析/采样（不启动被控端）
node scripts/check-metrics.mjs

# 日志解码：GBK/UTF-8 混排、tail 截断边界，以及真实 sunshine.log 不含 U+FFFD
node scripts/check-log-encoding.mjs
```

smoke 使用临时 `stateDir`/`dataDir` 与随机端口，不启动真实组件、不读写真实 `AccountHost`，退出码非 0 表示失败。`driver-selftest.mjs` 是唯一会接触本机真实驱动缓存的脚本，但它只读缓存、只做只读设备回读，不请求管理员。

## 已知限制

- `session.metrics` 真实值为 `bitrateKbps`/`fps`（来自 `sunshine.log` 本场编码参数）；`rttMs` 没有本地来源，恒为 `null`。`metricsHistory` 每 2s 采样、最多 120 点、换会话清零。
- 显示模式三态均可用；虚拟/隐私在线切换需要重启 Sunshine，会短暂断流。
- 虚拟屏驱动管理只覆盖 MttVDD 的安装 / 启用 / 禁用；驱动卸载、驱动库清理、重装或版本回退由系统工具处理；首次安装创建新设备与证书未受信导入 `TrustedPublisher` 两条分支尚未在无驱动测试机真机验收（详见 `docs/host-console-driver.md` §9.1）；其他驱动/显卡组合与 ARM64 未实测。
- `POST /api/session/disconnect` 只能清理本地票据；主动踢掉 Sunshine 会话依赖上游能力。
- 服务端管理（`/api/admin/*`）只对本地 mock 账号服务验证过，未连接真实线上服务、未使用真实管理员账号；设备创建（一次性 `device_token`）不在控制台承接，审计无服务端分页（前端在 ≤500 条窗口内客户端分页）。
- daemon 被强制结束后，`--launcher-pid` 会让 agent 自行退出；残留的 `sunshine.exe` 作为外部进程只读展示，不会自动清理。
- 设置里的 `consolePort` 修改需重启 daemon 才生效。
