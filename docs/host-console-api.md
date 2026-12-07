# 控制台本地 API 契约（poca-console daemon）

更新：2026-12-07。实现与消费方都必须以此文为准；字段只增不改，破坏性变更需升 `version`。虚拟屏驱动管理（下载/安装/启用/禁用）的完整流程与运维说明见 [host-console-driver.md](host-console-driver.md)；服务端管理（管理员登录与账号服务代理）见 [host-console-server-admin.md](host-console-server-admin.md)。

- 监听：`http://127.0.0.1:47800`（默认，可由 `console.json` / `--port` 覆盖），仅绑定回环。
- 静态资源：`web/dist` 由 daemon 直接托管（SPA fallback 到 `index.html`）。
- 开发模式：`--dev` 时 CORS 允许 `http://127.0.0.1:5173`，前端由 Vite 提供。
- 传输：JSON UTF-8。所有动作 `POST`，读 `GET`。
- 时间：ISO-8601 带本地时区偏移（例：`2026-11-23T19:20:00+08:00`）。
- 错误：HTTP 4xx/5xx，body `{"error":{"code":"...","message":"..."}}`；`code` 稳定可判，`message` 面向人。

## 1. 读接口

### `GET /api/healthz`
```json
{"status":"ok","version":"0.1.0","uptimeSec":42}
```

### `GET /api/state`
一次拿全量状态；前端 1s 轮询，SSE 可用时以 `events` 推送增量（字段同 `state`，整包）。

```json
{
  "updatedAt": "2026-11-23T19:20:00+08:00",
  "console": {"version": "0.1.0", "startedAt": "2026-11-23T19:10:00+08:00", "pid": 1234, "serviceMode": false},
  "host": {
    "name": "DESKTOP-EXAMPLE",
    "phase": "idle",
    "online": false,
    "service": {"url": "https://poca.example.org", "reachable": true, "latencyMs": 38, "version": "0.1.0", "checkedAt": "..."},
    "enrolled": {"deviceId": "dev_01H...", "name": "DESKTOP-EXAMPLE", "service": "https://poca.example.org"},
    "port": 47989
  },
  "components": [
    {"id": "sunshine", "label": "Sunshine", "state": "stopped", "version": "v0.23.1-poca", "pid": null, "port": 47989, "detail": null},
    {"id": "agent", "label": "账号代理", "state": "stopped", "version": "pocahost-agent/0.1.0", "pid": null, "port": null, "detail": null},
    {"id": "guard", "label": "虚拟屏驱动", "state": "ready", "version": null, "pid": null, "port": null, "detail": "one dedicated detached Amyuni usbmmIdd/MttVDD target; attach/detach only"}
  ],
  "display": {
    "mode": "physical",
    "guardReady": true,
    "monitors": [
      {"id": "\\\\?\\DISPLAY#...", "name": "GENERIC-MONITOR", "width": 2560, "height": 1440, "hz": 165, "primary": true, "virtual": false}
    ]
  },
  "driver": {
    "id": "mttvdd",
    "name": "Virtual Display Driver",
    "project": "VirtualDrivers/Virtual-Display-Driver",
    "projectUrl": "https://github.com/VirtualDrivers/Virtual-Display-Driver",
    "license": "MIT",
    "version": "25.7.23",
    "publishedAt": "2025-07-23T15:50:20Z",
    "platform": {"os": "win32", "arch": "x64", "packageArch": "x64", "supported": true},
    "installed": true,
    "installedVersion": "12/24/2024 11.30.4.434",
    "updateAvailable": false,
    "state": "installed-enabled",
    "device": {"instanceId": "ROOT\\DISPLAY\\0001", "description": "Virtual Display Driver", "provider": "MikeTheTech", "status": "started", "problemCode": null, "enabled": true},
    "ready": true,
    "readyDetail": "READY: one dedicated detached Amyuni usbmmIdd/MttVDD target; attach/detach only. No displays changed.",
    "package": {
      "arch": "x64", "version": "25.7.23",
      "path": "C:\\Users\\me\\AppData\\Local\\PocaRemote\\Console\\driver\\25.7.23\\x64\\VirtualDisplayDriver-x86.Driver.Only.zip",
      "sizeBytes": 132118,
      "sha256": "e24210692b442b39af763536330ce78b423f19342b7a7792c26de3944e418b3a",
      "verified": true, "downloadedAt": "2026-11-25T15:30:31+08:00", "source": "direct"
    },
    "nefcon": {"version": "1.14.0", "project": "nefarius/nefcon", "cached": true, "zipVerified": true, "sha256": "a15557da24a9efca203158de3b43b0eaf982db231f0194031f1ed428bc13e669", "source": "direct"},
    "source": {"mode": "auto", "customMirror": null, "effectiveMirror": "gh-proxy.com"},
    "mirrors": [
      {"id": "gh-proxy.com", "name": "gh-proxy.com", "url": "https://gh-proxy.com/{url}"},
      {"id": "ghfast.top", "name": "ghfast.top", "url": "https://ghfast.top/{url}"},
      {"id": "ghproxy.net", "name": "ghproxy.net", "url": "https://ghproxy.net/{url}"}
    ],
    "otherVirtualAdapters": [
      {"instanceId": "ROOT\\DISPLAY\\0000", "description": "GameViewer Virtual Display Adapter", "provider": "GameViewer", "status": "started"}
    ],
    "detail": null,
    "operation": {"kind": null, "phase": "idle", "progress": null, "message": null, "asset": null, "startedAt": null, "finishedAt": null, "error": null}
  },
  "network": {
    "lan": [{"iface": "以太网", "ip": "192.168.1.23", "prefix": 24}],
    "publicIp": "1.2.3.4",
    "nat": {"class": "edm-linear", "checkedAt": "...", "source": "agent.log"},
    "listening": {"tcp": [47984, 47989, 47990], "udp": [47998, 47999, 48000]},
    "ports": {"tcp": [47984, 47989, 47990], "udp": [47998, 47999, 48000, 41200]}
  },
  "session": {
    "active": false, "id": null, "client": null, "path": null, "since": null,
    "expiresAt": null,
    "metrics": {"bitrateKbps": null, "rttMs": null, "fps": null},
    "metricsHistory": [
      {"t": "2026-11-23T19:19:57+08:00", "bitrateKbps": 6200, "rttMs": 33, "fps": 60}
    ]
  },
  "secureDesktop": {
    "active": false, "desktop": "Default", "reason": "default",
    "since": null, "checkedAt": "2026-11-23T19:20:00+08:00", "error": 0
  },
  "admin": {"loggedIn": false, "name": null, "role": null},
  "events": [
    {"ts": "2026-11-23T19:19:58+08:00", "level": "info", "source": "agent", "message": "[p2p] id=86 path=udp-quic-relay ready"}
  ]
}
```

字段约定：

| 字段 | 取值 | 说明 |
|---|---|---|
| `host.phase` | `idle` `starting` `online` `stopping` `error` | 控制台自身状态机；`online` 需要 agent 进程在 + 服务可达 |
| `components[].state` | `stopped` `starting` `running` `stopping` `error` `ready` `unknown` | `guard` 用 `ready` / `not-ready`，取值跟随 `state.driver.ready` |
| `display.mode` | `physical` `virtual` `privacy` | 在线时为实际启动模式；离线时为下次上线将使用的模式（前端显示「待启动」） |
| `display.guardReady` | boolean | 虚拟屏驱动是否就绪；真实模式跟随 `state.driver.ready`，未知时为 `false` |
| `state.driver` | object \| null | 虚拟屏驱动管理快照；字段见 [`state.driver`](#statedriver) |
| `state.secureDesktop` | object \| null | 安全桌面（UAC/锁屏）检测快照；本机控制台提示用，旧 daemon 可能缺省 |
| `session.path` | `lan` `p2p-direct` `relay` `null` | 由 agent 日志解析；解析不到为 `null` |
| `session.metrics.*` | number \| null | 没有样本时为 `null`，前端显示 `—`；真实 RTT 恒为 `null` |
| `session.metricsHistory[]` | `{t, bitrateKbps, rttMs, fps}`，`t` 为 ISO 时间 | 旧点淘汰；时间字段固定为 `t`，前端兼容 `ts` |
| `admin` | `{loggedIn, name, role}` | 非敏感管理会话摘要；未登录时 `name/role` 为 `null`。**不含令牌**，详见 [§3](#3-服务端管理管理员) |
| `events` | 最近 100 条，倒序 | 来源：daemon 事件 + 组件日志解析 |

扩展字段（前端按可选消费）：

| 字段 | 取值 | 说明 |
|---|---|---|
| `console.dryRun` | boolean | true 表示模拟模式，`src/lib/demo.ts` 与 daemon `--dry-run` 共用同一套渲染 |
| `console.serviceMode` | boolean | true = Sunshine 由可选受保护服务 `PocaHostSvc` 以 SYSTEM 托管（P1）；false = 旧模式（控制台以当前用户权限 spawn sunshine.exe） |
| `components[].managed` | boolean | true = 本控制台拉起/托管；false = 外部进程，只读 |
| `network.otherListening` | `{tcp, udp}` | 目标端口之外的监听数量（不枚举端口） |
| `network.nat` | `{class, checkedAt, source}` \| null | `class` 来自 agent 日志的 NAT 探测结果 |

真实模式下 `session.metrics` 的 `bitrateKbps`/`fps` 取自 `sunshine.log` 本场会话的编码参数行（`Streaming bitrate is <bit/s>` 除以 1000；`Requested frame rate [...]`），`metricsHistory` 每 2s 采一点、最多 120 点、换会话清零；`rttMs` 与 `client` 没有本地来源，保持 `null`（前端显示 `—`）。Sunshine 启动时探测编码器也会打印同样的行，解析器只统计 `New streaming session started` 之后、`CLIENT DISCONNECTED` 之前的值。

### `state.driver`

`state.driver` 是显示页「虚拟屏驱动」卡与设置页下载源卡的唯一数据源；含驱动检测、缓存包、安装工具、下载源偏好和最近一次操作。驱动管理流程见 [host-console-driver.md](host-console-driver.md)。

| 字段 | 类型 / 取值 | 说明 |
|---|---|---|
| `id` / `name` | string | `mttvdd` / `Virtual Display Driver` |
| `project` / `projectUrl` | string | 上游仓库 `VirtualDrivers/Virtual-Display-Driver` 及其地址 |
| `license` | string | `MIT` |
| `version` | string \| null | 清单固定的 Release 版本（如 `25.7.23`，显示页「可用版本」） |
| `publishedAt` | ISO string \| null | 该 Release 发布时间 |
| `platform` | `{os, arch, packageArch, supported}` | 当前进程平台；`supported` 仅在 Windows x64/ARM64 为 `true` |
| `installed` | boolean | 驱动库里有 MttVDD 驱动包或设备 |
| `installedVersion` | string \| null | 驱动库中 MttVDD 的 INF DriverVer（如 `12/24/2024 11.30.4.434`，显示页只取版本部分） |
| `updateAvailable` | boolean | 已安装版本与清单固定版本不一致（只提示，不自动升级） |
| `state` | `not-installed` `staged` `installed-disabled` `installed-enabled` `unknown` | 安装状态机；`staged` = 有驱动包但无设备 |
| `device` | object \| null | MttVDD 设备：`instanceId`、`description`、`provider`、`status`（`started`/`disabled`/`problem`/`stopped`/`unknown`）、`problemCode`、`enabled` |
| `ready` | boolean \| null | 虚拟屏探针是否就绪（来自 `guard` 探针；dry-run 由模拟状态决定） |
| `readyDetail` | string \| null | 探针原始说明（`READY: ...` / `UNAVAILABLE: ...`） |
| `package` | object \| null | 已缓存驱动包：`arch`、`version`、`path`、`sizeBytes`、`sha256`、`verified`、`downloadedAt`、`source`（`direct`/`mirror:<id>`/`mirror:custom`） |
| `nefcon` | object \| null | 安装工具：`version`、`project`、`cached`、`zipVerified`、`sha256`、`source` |
| `source` | `{mode, customMirror, effectiveMirror}` | 下载源设置：`mode` = `auto`/`direct`/`mirror`；`customMirror` = 自定义前缀或 `null`；`effectiveMirror` = 实际会优先使用的镜像名（自定义前缀时为它的 host） |
| `mirrors` | `[{id, name, url}]` | 内置镜像表；`url` 是含 `{url}` 占位符的模板 |
| `otherVirtualAdapters` | `[{instanceId, description, provider, status}]` | 本机其他虚拟显示适配器（如 GameViewer），只读提示 |
| `detail` | string \| null | 驱动检测失败原因；非 `null` 时安装/启用/禁用返回 409 `driver_state_unknown` |
| `operation` | object | 最近一次驱动操作：`kind`（`download`/`install`/`enable`/`disable`\|null）、`phase`（`idle`/`running`/`waiting-elevation`/`succeeded`/`failed`/`cancelled`）、`progress`（0..100 \| null）、`message`、`asset`（`driver`/`nefcon`\|null）、`startedAt`、`finishedAt`、`error`（`{code, message, detail?}`\|null） |

`state.driver.operation` 的进度语义：下载阶段 `progress` 为 0..99，完成后 100；安装/启用/禁用处于 `waiting-elevation` 或其它非下载阶段时 `progress` 为 `null`（界面画不确定进度）；`failed`/`cancelled` 时也为 `null`。异步失败只写进 `operation.error`，不会改变同步 HTTP 状态码。

### `state.secureDesktop`

安全桌面（UAC / 锁屏）检测快照，供本机控制台显示全局提示条；旧 daemon 可能没有该字段，前端按缺省降级。

| 字段 | 取值 | 说明 |
|---|---|---|
| `active` | boolean | true = 当前输入桌面不是 `Default`（通常为 UAC 或锁屏安全桌面） |
| `desktop` | `Default` `Winlogon` \| null | 探针读到的桌面名；`access-denied`、探针不可用或未检测时为 `null` |
| `reason` | `default` `winlogon` `access-denied` `unknown` `unavailable` | 判定依据；`unknown` 不改变上一状态，`unavailable` 表示探针不可用 |
| `since` | ISO 时间 \| null | 当前状态开始时间；未激活时为 `null` |
| `checkedAt` | ISO 时间 \| null | 最近一次有效样本时间 |
| `error` | number \| null | Win32 错误码（如 `access-denied` 为 5） |

检测只做本机提示，不改变串流采集/输入；Winlogon 画面 GDI 采集与输入桌面同步由 P3/0056 在服务模式下完成（Android 协议不变），HID 增强输入仍 pending。检测探针无提权、无窗口；`access-denied` 是安全桌面的强提示，但不是 100% 证明。

### `GET /api/driver`

```json
{"ok": true, "driver": { /* 与 state.driver 相同 */ }}
```

返回状态采集器最近一次组装的 `state.driver`（与 `GET /api/state` 的 `driver` 字段同源，包含 `guard` 探针结果）。下载/安装/启用/禁用是异步操作，返回后通过轮询本端点或 `GET /api/state` 的 `state.driver.operation` 取进度。

### `GET /api/logs?source=sunshine|agent|guard|console&lines=200`
```json
{"source":"agent","lines":[{"ts":"2026-11-23T19:18:02+08:00","level":"info","text":"[p2p] id=86 peer-check=relay"}]}
```
- `lines` 1..2000，默认 200。只读 tail，不写日志文件。
- `text` 统一按 UTF-8 返回：tail 逐行解码，整行合法 UTF-8 原样保留，否则整行按 ANSI 代码页回退（GB18030/GBK）。Sunshine 的 socket 错误文本来自 `boost::system::error_code::message()`，中文 Windows 下是 GBK 字节，不回退就会在面板里显示 U+FFFD 乱码。

### `GET /api/events`（SSE）
`text/event-stream`，每 1s 一条 `data: <state json>`；连接断开前端自动降级为轮询。

## 2. 写接口

### `POST /api/console/quit`
托盘「退出程序」与 `start-console.ps1 -Stop` 的优雅退出入口。body 为空；成功先返回 `{"ok":true}`，随后 daemon 走与 SIGINT/SIGTERM 相同的清理路径：停止自己拉起的 Sunshine 与账号代理（不触碰外部进程）、关闭事件文件与本地服务，以 `0` 退出，不做强制杀进程。返回只表示**已受理**，调用方以 `/api/healthz` 不可达或进程退出为完成信号。

- 退出路径尚未就绪（启动早期）：`503 shutdown_unavailable`。
- 非 `POST`：`405 method_not_allowed`；跨站 `Origin`：`403 forbidden_origin`（动作接口通用校验）。
- 旧版本守护没有该端点时，托盘与启动脚本会退回调用 `POST /api/host/stop` 让被控端先下线，再结束 daemon 进程。

### `POST /api/host/start`
body 可选：`{"displayMode":"physical"|"virtual"|"privacy"}`；不传时沿用上一次选定的模式（旧字段 `{"allowPrivacy":true}` 等价于 `privacy`）。行为：
1. 幂等：`phase != idle/error` 时返回 `409 host_busy`；未知模式返回 `400 invalid_mode`。
2. 先探测可选的受保护服务（P1，见 [§2.1](#21-受保护服务模式可选-p1)）。服务可用时由服务以 SYSTEM 在活动控制台会话拉起 Sunshine，控制台用服务 status 维护组件 PID/状态并置 `state.console.serviceMode=true`；服务未安装、不可达或 `start-sunshine` 失败时**自动回退旧 spawn 模式**（写 `warn` 事件并在组件 detail 说明），旧部署行为不变。
3. 用已注册设备（状态目录 `device.json`）解密令牌（DPAPI，子进程 `powershell.exe -NoProfile -NonInteractive -Command`，令牌走 `POCA_DEVICE_FILE`/stdout，不进命令行），按 `sunshine.conf` 拉起 `sunshine.exe`，等 `stream-cert.pem` 就绪（≤30s）。拉起前会检查 `sunshine.conf`：**缺少 `native_pen_touch` 行时追加 `native_pen_touch = true`**（Windows 原生触摸依赖；老配置也补齐，只追加缺失行、不重排；已有该行（含显式 `false`）保持用户配置），`ensureSunshineConf` 新生成的模板默认包含该行。虚拟屏/隐私屏通过子进程环境变量 `POCA_DISPLAY_TOOLS=virtual|privacy` 生效（物理模式不带该变量）。失败文案带 `powershell.exe` 的退出码与 stderr 最后一行（`describeCommandFailure`），不再只给「请确认 device.json 属于当前 Windows 用户」。**控制台可以从任意终端启动**：`runCommand` 会先清掉子进程的 `PSModulePath`/`PSHOME`，否则从 PowerShell 7 启动时 5.1 会选中 PS 7 的 `Microsoft.PowerShell.Security` 并让 `ConvertTo-SecureString` 消失。
4. 拉起 `pocahost-agent.exe`：`--server wss://<service>/api/ws --state <state> --stream-cert <cert> --stream-port 47989 --launcher-pid <daemon pid>`，令牌走 `POCA_DEVICE_TOKEN` 环境变量，不进命令行。
5. 返回 `{"ok":true,"phase":"online"}`；失败 `{"error":{"code":"start_failed","message":"..."}}`。

### 2.1 受保护服务模式（可选 P1）

默认不启用。安装向导组件页勾选服务后，安装程序请求一次 UAC 并自动执行 `tools/install-host-service.ps1`，把受保护组件复制到 `%ProgramFiles%\PocaRemote`，创建 LocalSystem 服务 `PocaHostSvc`，并写 `%ProgramData%\PocaRemote\service.json`（`{port,token,installDir}`，Users 只读）；取消 UAC 只跳过服务，控制台仍正常安装。卸载器检测到服务时同样请求一次 UAC 自动移除。手动执行脚本的方式仍保留。

daemon 侧 `lib/host-service.mjs` 的探测与回退：

- 读取 `%ProgramData%\PocaRemote\service.json`（测试可用 `POCA_HOST_SERVICE_CONFIG` 覆盖路径）；文件缺失/不可读/非法 → 服务不可用，静默保持旧模式（`console.serviceMode=false`）。
- `status` 成功且 `service:true` 才视为可用；每次上线前探测，不阻塞超过约 1.5s。
- 服务模式 start 请求：`{exe:"%ProgramFiles%\\PocaRemote\\sunshine.exe", config:<绝对 sunshine.conf>, cwd:"%ProgramFiles%\\PocaRemote", env:{白名单}, displayMode}`；stop 请求：`stop-sunshine`。服务返回的稳定错误码（`no_active_session`、`user_token_unavailable`、`create_process_failed`、`sunshine_busy`、`service_unavailable`、`service_timeout` 等）只用于回退与事件说明，不会把异常抛给上层 HTTP。
- 服务模式等待 `stream-cert.pem`：直接轮询服务 `status`，Sunshine 退出立即失败（不等满 30s）。
- 服务模式下 `state.components[sunshine].pid/detail` 与 `state.console.serviceMode` 来自服务状态；服务模式失败回退后 `legacyFallback=true` 只出现在 controller snapshot/事件中，不改变 HTTP 契约。
- `POCA_CONSOLE_DISABLE_SERVICE=1` 可强制旧模式（诊断用）。

### `POST /api/host/stop`
幂等。先 `agent` 后 `sunshine`：`taskkill /PID <pid>`（不带 `/F`），5s 未退再 `/F`。返回 `{"ok":true,"phase":"idle"}`；清理失败返回 `500 stop_failed`，`host.phase` 转为 `error` 而不是卡在 `stopping`。

### `POST /api/guard/probe`
运行 `poca-display-guard.exe --probe`（3s 超时），返回 `{"ok":true,"ready":true,"detail":"READY: ..."}`。

### `POST /api/display/mode`
body `{"mode":"physical"|"virtual"|"privacy"}`。

- **离线**：只记录「下次上线使用的模式」，返回 `{"ok":true,"mode":...,"applied":false}`；`state.display.mode` 立即反映该选择。
- **在线**：虚拟屏/隐私屏由 Sunshine 启动参数决定，无法热插拔；切换会先下线再以新模式上线（短暂断流），返回 `{"ok":true,"mode":...,"applied":true}`。动作进行中返回 `409 host_busy`，未知模式返回 `400 invalid_mode`。
- `state.display.monitors` 在虚拟/隐私模式上线后包含一台 `virtual:true` 的显示器；物理模式只有物理屏。

### 虚拟屏驱动管理（`/api/driver/*`）

驱动下载/安装/启用/禁用的完整流程、固定哈希、UAC 与证书处理见 [host-console-driver.md](host-console-driver.md)。共性约定：

- 请求体均为 JSON 对象（可为空或省略）；参数类型不对返回 `400 bad_request`。
- 这些动作都会改变本机状态（下载写缓存、安装/启用/禁用改系统设备），因此都过动作接口的 Origin / `Sec-Fetch-Site` 校验。
- 异步操作：`POST /api/driver/download|install|enable|disable` 在操作**受理**后立即返回 `{ok:true, operation}`（`operation.phase` 通常已是 `running`）；后续进度与结果只通过 `GET /api/driver` 或 `GET /api/state` 的 `state.driver.operation` 获取。同步前置校验失败返回 4xx `{"error":{"code","message"}}`，异步失败只写 `operation.error`。
- 同一时刻只允许一个驱动操作；第二个请求返回 `409 driver_busy`。驱动操作进行中时 `POST /api/host/start` 同样返回 `409 driver_busy`，避免提权后的驱动变更作用到在线会话。

#### `POST /api/driver/download`

body 可选：`{"force":false,"source":"auto"|"direct"|"mirror"|"mirror:<id>"}`。

- `force`：默认 `false`；`true` 时忽略缓存，重下驱动包与 nefcon 工具包。类型不是布尔值 → `400 bad_request`。
- `source`：本次下载的源策略，缺省沿用设置 `driverSource`。`auto` / `direct` / `mirror` 的源顺序见 [host-console-driver.md §3.1](host-console-driver.md#31-源顺序)；`mirror:<id>` 只尝试指定内置镜像（`id` 取自 `driver.mirrors`），未知 `id` → `400 invalid_source`。
- 缓存命中（不带 `force`、驱动包与工具都已下载且校验通过）：返回 `{"ok":true,"cached":true,"driver":{...}}`，不发起网络请求。
- 未命中：返回 `{"ok":true,"cached":false,"operation":{...}}`，开始后台下载；`operation.asset` 指示当前下载的是 `driver` 还是 `nefcon`。

#### `POST /api/driver/install`

body 可选：`{"download":true}`；`download` 默认 `true`（包/工具未就绪时先下载再安装）；显式 `false` 且包未下载 → `409 package_missing`。返回 `{"ok":true,"operation":{...}}`。

同步拒绝：

- 被控端 `host.phase` 不是 `idle`/`error` → `409 host_online`（安装会改显示设备，必须先下线）。
- 已检测到 MttVDD 设备 → `409 already_installed`（控制台不重复安装、不卸载）。
- 驱动检测失败（`state.driver.detail` 非空）→ `409 driver_state_unknown`。
- 平台不是 Windows x64/ARM64 → `400 unsupported_platform`。

#### `POST /api/driver/enable` / `POST /api/driver/disable`

body 为空或 `{}`；返回 `{"ok":true,"operation":{...}}`。同步拒绝：`409 driver_busy`、`409 host_online`、`409 driver_state_unknown`、`409 not_installed`、`409 already_enabled` / `already_disabled`、`400 unsupported_platform`。提权脚本执行 `pnputil /enable-device` / `/disable-device`，失败回退 `Enable-PnpDevice` / `Disable-PnpDevice`，之后回读设备状态。

#### `POST /api/driver/refresh`

body 为空或 `{}`；强制重新检测驱动包与设备并重读缓存，返回 `{"ok":true,"driver":{...}}`（同步完成）。检测失败不报错，失败原因写入 `driver.detail`。

#### `POST /api/driver/simulate`（仅 `--dry-run`）

body `{"state":"not-installed"|"staged"|"installed-disabled"|"installed-enabled"|"update-available","package":"cached"|"absent"}`；`package` 默认 `not-installed` 为 `absent`、其余为 `cached`。返回 `{"ok":true,"driver":{...}}` 并把状态同步到 `guard` 组件与 `display.guardReady`，供 UI 验收遍历状态。

- 真实模式返回 `404 not_available`；`state` 非法 → `400 invalid_state`；`package` 非法 → `400 invalid_package`。
- 该端点只改内存模拟状态，不下载、不安装、不改系统。

#### driver 端点错误码

| HTTP | `error.code` | 触发 |
|---|---|---|
| 400 | `invalid_source` | `source` 不是 `auto`/`direct`/`mirror`/合法 `mirror:<id>` |
| 400 | `invalid_state` / `invalid_package` | `/api/driver/simulate` 参数非法 |
| 400 | `unsupported_platform` | 平台不是 Windows x64/ARM64 |
| 400 | `bad_request` | 请求体不是对象、`force`/`download` 不是布尔值 |
| 404 | `not_available` | 真实模式调用 `/api/driver/simulate` |
| 409 | `driver_busy` | 已有驱动操作进行中 |
| 409 | `host_online` | 被控端非 `idle`/`error` 时安装/启用/禁用 |
| 409 | `already_installed` | 已存在 MttVDD 设备时再次安装 |
| 409 | `already_enabled` / `already_disabled` | 目标状态与当前一致 |
| 409 | `not_installed` | 没有 MttVDD 设备时启用/禁用 |
| 409 | `package_missing` | `install` 显式 `download:false` 但包/工具未就绪 |
| 409 | `driver_state_unknown` | 驱动检测失败，拒绝安装/启用/禁用 |

异步失败只出现在 `operation.error`：`download_failed`、`package_invalid`、`package_missing`、`elevation_cancelled`、`elevation_unavailable`、`elevation_timeout`、`install_failed`、`device_change_failed`、`signature_missing`、`signature_invalid`、`signature_unexpected`、`signature_untrusted`、`elevation_required`、`operation_failed`、以及脚本内部错误（`invalid_request`、`invalid_action`、`invalid_instance`、`device_query_failed`）。`operation.error.detail` 可选，含脚本日志片段或逐源错误。

### `POST /api/service/check`
请求 `GET <service>/api/healthz`（10s 超时），返回 `{"ok":true,"reachable":true,"version":"0.1.0","latencyMs":38}`。

### `POST /api/session/disconnect`
结束当前会话：删除状态目录 `poca-session.json`（票据）并要求 Sunshine 断开（依赖上游能力）。返回 `{"ok":true}`。

### `GET /api/account`
返回本机账号身份（不返回令牌）：`{"enrolled":true,"device":{"id":"42","service":"https://…","name":"DESKTOP-…"}}`；未登记时 `{"enrolled":false,"device":null}`。`--dry-run` 使用内存里的模拟登记。

### `POST /api/account/enroll`
body `{"serviceUrl":"https://…","account":"用户名","password":"…","deviceName":"可选"}`。登录一次 → 登记本机为 Windows 被控设备 → 用当前 Windows 用户 DPAPI 保护设备令牌 → 原子写入状态目录 `device.json` → 注销短期登录令牌；缺少 `sunshine.conf` 时写一份默认模板（模板包含 `native_pen_touch = true`，供 Windows 原生触摸使用）。

- 已登记且服务相同：`409 already_enrolled`；已登记到其他服务：`409 different_service`（不覆盖旧身份）。
- 账号密码被拒：`401 invalid_credentials`；服务不可达：`502 service_unreachable`；响应体异常：`502 invalid_login_response` / `invalid_enroll_response`。
- 口令只出现在一次登录请求体里，不落盘、不进日志；令牌只经子进程环境变量交给 DPAPI，不进命令行。
- 成功返回 `{"ok":true,"device":{"id":"42","service":"https://…","name":"…"},"wroteSunshineConf":false}`；`--dry-run` 返回 `{"ok":true,"virtual":true,...}` 且不写状态目录、不联网。

### `GET/PUT /api/settings`
```json
{"serverUrl":"https://poca.example.org","deviceName":"DESKTOP-EXAMPLE","port":47989,"binDir":"C:\\Program Files\\PocaRemote\\bin","consolePort":47800,"autoStart":false,"autoOnline":false,"autoStartActive":false,"audioTakeover":true,"driverSource":"auto","driverMirror":null}
```
`PUT` 校验：`serverUrl` 必须 https 且无 userinfo/query；`port` 1030..65514；`binDir` 必须存在 `sunshine.exe`；`audioTakeover` 必须是布尔值。保存到 `%LOCALAPPDATA%\PocaRemote\Console\console.json`（0600 等效 ACL）。`PUT` 为**合并语义**：只校验并更新请求体里出现的字段，未出现的保持原值。

- `autoStart`：PUT 时真实注册/移除 HKCU Run 的 `PocaConsole`（指向 `start-console.ps1`（登录后打开窗口并常驻托盘）），daemon 启动时按设置对齐；失败返回 `500 autostart_failed`。
- `autoStartActive`：注册表里当前是否真有该值（只读实测；`--dry-run` 恒为 false）。
- `autoOnline`：daemon 启动后是否自动上线，默认 `false`（非法值 → `400 invalid_auto_online`）。开启时 daemon 就绪 4s 后自动执行一次与 `POST /api/host/start` 相同的上线流程（含有限重试，见下）；真实模式下设备未登记或缺 `sunshine.conf` 时跳过并写一条 `warn` 事件，不会反复报错。只在启动时排期：`PUT` 打开要等下次启动控制台生效；`PUT` 关闭会立即撤销还在等待中的那次尝试。与 `autoStart` 组合即成「开机登录后自动上线」。`--dry-run` 走同一路径（模拟上线），便于联调与自测。
- 自动上线的事件：`启动后自动上线（第 n/m 次）`、`自动上线完成，等待主控连接`、`启动后自动上线已跳过：…`、`自动上线失败：…`；失败重试 2 次（间隔 20s），用尽后停在 `error` 由用户手动上线。
- `audioTakeover`：串流时是否把系统默认播放设备切到虚拟声卡，默认 `true`（上游行为）。`false` 时策略文件写 `0`，Sunshine 不再切默认设备，而是从当前默认输出回采，本机扬声器继续发声（采集声道格式需被本机默认设备支持）；值在每次新串流开始时读取，保存后不需要重启 Sunshine，当前会话要重连才生效。非法值 → `400 invalid_audio_takeover`；策略文件写入失败 → `500 audio_policy_failed`（设置不保存，避免界面与串流行为不一致）。
- `driverSource`：`auto` / `direct` / `mirror`，默认 `auto`；非法值 → `400 invalid_driver_source`。只影响之后的下载/安装，不触发下载。
- `driverMirror`：自定义镜像前缀，`null` 表示未配置。必须是 `http/https`、不能含 userinfo/query/hash，保存时规范化为带尾斜杠的前缀（如 `https://gh-proxy.com` → `https://gh-proxy.com/`）；非法值 → `400 invalid_driver_mirror`。`driverMirror` 只在 `driverSource=mirror` 或 `auto` 的回退链里优先尝试，`source:"mirror:<id>"` 的单次请求不使用它。

## 3. 服务端管理（管理员）

控制台消费账号服务**既有**的管理 API（`server/internal/api/api.go`，本任务不修改服务端），让 Windows 被控端控制台可以登录管理员账号并管理服务端（用户 / 设备 / 分组 / 能力权限 / 审计 / 活跃会话），不依赖网页版管理面板。管理员登录后由 daemon 持有 Bearer 令牌并代理管理请求；SPA 只看到业务字段与中文错误，**任何响应、`/api/state`、事件流都不含令牌**。页面与凭据存储说明见 [host-console-server-admin.md](host-console-server-admin.md)。

### 3.1 会话端点

#### `POST /api/admin/login`

```json
{"serverUrl":"https://poca.example.org","name":"admin","password":"…","remember":false}
```

- `serverUrl` 可选；缺省取 `PUT /api/settings` 的 `serverUrl`（两者都没有 → `400 server_url_required`）。生产（真实模式）只接受 https；`--dry-run` 额外允许本机回环 `http://127.0.0.1` / `http://localhost`，供本地 mock 联调。
- `name` / `password` 必须是非空字符串（`400 invalid_name` / `invalid_password`）；`remember` 必须是布尔值（`400 bad_request`）。
- `remember=false`（默认）：令牌只存 daemon 内存，daemon 退出即失效。
- `remember=true`：用当前 Windows 用户 DPAPI 保护令牌后写 `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json`（不在仓库工作区）；daemon 重启后**懒恢复**（第一次访问管理能力时才 DPAPI 解密并 `GET /api/me` 复核）。
- 登录流程：`POST /api/auth/login` 拿令牌 → `GET /api/me` 校验 `role=admin`；非管理员 `403 not_admin`，并立即向服务端注销该短期令牌。
- 成功返回 `{"ok":true,"admin":{…}}`（字段见下方会话摘要）；响应不含令牌。
- 「记住登录」保存失败不会导致登录失败：降级为内存会话，`admin.remember=false`、`admin.error` 给中文原因。

#### `POST /api/admin/logout`

注销服务端令牌（best effort）→ 清空内存会话 → 删除落盘令牌文件。幂等；未登录时调用也返回成功。响应 `{"ok":true,"admin":{…,"loggedIn":false}}`。

#### `GET /api/admin/session[?retry=1]`

```json
{"ok":true,"admin":{"loggedIn":true,"name":"admin","role":"admin","service":"https://poca.example.org","expiresAt":"2026-11-29T21:46:00+08:00","remember":false,"error":null,"lastCheckedAt":"2026-11-29T19:45:00+08:00"}}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `loggedIn` | boolean | 是否有可用的管理员令牌 |
| `name` / `role` | string \| null | 管理员名 / 固定 `admin`；未登录为 `null` |
| `service` | string \| null | 登录时的账号服务地址（未登录时可能是已保存记录里的地址） |
| `expiresAt` | ISO string \| null | 服务端令牌过期时间（来自 `/api/auth/login` 的 `expires_at`） |
| `remember` | boolean | 是否「记住登录」 |
| `error` | string \| null | 最近一次恢复/失效的中文原因（如 `服务端地址已变更…`、`管理员登录已过期…`） |
| `lastCheckedAt` | ISO string \| null | 最近一次 `/api/me` 校验成功时间 |

- `?retry=1`：存在「记住登录」但上次恢复失败（网络/超时）时重试恢复。
- 设置里的 `serverUrl` 变更且与已登录/已保存的服务地址不一致时，会话立即失效（`admin.error` 提示重新登录），避免把管理员令牌发往新地址。
- 该响应在任何情况下都不含令牌。

### 3.2 管理代理端点

daemon 把以下端点转发到登录时的账号服务地址（与 `PUT /api/settings` 的 `serverUrl` 无关，避免把令牌发往未登录的服务），自动带 `Authorization: Bearer`。成功响应统一为 `{"ok":true, …}`，业务字段沿用 PocaServer 命名（snake_case）；列表端点只投影 UI 需要的字段（不转发设备 `capabilities`/`candidates` 等大对象）。

| 方法 | 控制台端点 | 转发到 | 成功响应 |
|---|---|---|---|
| GET | `/api/admin/users` | `GET /api/users` | `{ok,users:[{id,name,role,group_id,group_name,disabled,created_at}]}` |
| POST | `/api/admin/users` | `POST /api/users` | `{ok,user:{id,name,role}}`；body `{name,password,role?,group_id?}` |
| PATCH | `/api/admin/users/{id}` | `PATCH /api/users/{id}` | `{ok}`；body 任意组合 `{role,group_id,disabled,password}` |
| DELETE | `/api/admin/users/{id}` | `DELETE /api/users/{id}` | `{ok}` |
| GET | `/api/admin/groups` | `GET /api/groups` | `{ok,groups:[{id,name,parent_id,user_count}]}` |
| POST | `/api/admin/groups` | `POST /api/groups` | `{ok,group:{id,name}}`；body `{name,parent_id?}` |
| PATCH | `/api/admin/groups/{id}` | `PATCH /api/groups/{id}` | `{ok}`；body `{name?,parent_id?}` |
| DELETE | `/api/admin/groups/{id}` | `DELETE /api/groups/{id}` | `{ok}` |
| GET | `/api/admin/devices` | `GET /api/devices` | `{ok,devices:[{id,owner_user_id,owner_name,name,platform,agent_version,last_seen_at,approved,online,created_at}]}` |
| POST | `/api/admin/devices/{id}/approve` | `POST /api/devices/{id}/approve` | `{ok,device:{id,approved:true}}` |
| POST | `/api/admin/devices/{id}/revoke` | `POST /api/devices/{id}/revoke` | `{ok,device:{id,approved:false}}` |
| DELETE | `/api/admin/devices/{id}` | `DELETE /api/devices/{id}` | `{ok}` |
| GET | `/api/admin/capabilities?kind=user\|group\|device&id=<n>` | `GET /api/capabilities` | `{ok,capabilities:{subject_kind,subject_id,entries:[{key,category,desc,state,source,effective}]}}` |
| PUT | `/api/admin/capabilities/{kind}/{id}/{capKey}` | `PUT /api/capabilities/{kind}/{id}/{capKey}` | `{ok,state:"allow"\|"deny"\|"default"}`；body `{allow:true\|false\|null}` |
| GET | `/api/admin/audit?limit=100` | `GET /api/audit` | `{ok,audit:[{id,ts,actor_user_id,actor_name,action,target,detail}]}`；`limit` 1..500 |
| GET | `/api/admin/sessions` | `GET /api/sessions/active` | `{ok,sessions:[{id,user_id,user_name,client_device_id,host_device_id,scope,expires_at,created_at,ended_at,end_reason}]}` |

约定与边界：

- 设备 `approved=false` 表示「待审批 / 已撤销」（服务端没有独立的 pending 字段）；批准/撤销只改 `approved` 并断开被撤销设备的信令连接（服务端行为）。
- 能力权限三态：`default` = 无覆盖记录（默认放开），`allow`/`deny` = 该层显式覆盖；解析优先级 device > group > user（服务端 `caps.Evaluate`）。`PUT` 的 `allow:null` 清除该层覆盖，回到 `default`。
- 审计分页：服务端审计 API 只有 `limit`（无 `offset`），控制台前端在已取窗口（≤500 条）内做客户端分页与筛选；需要更早记录时调大 `limit`。
- 设备创建（服务端 `POST /api/devices` 会返回一次性 `device_token`）**不在控制台承接**：控制台不显示、不落盘设备令牌；新增设备走 Android 端或命令行流程。
- 所有非 GET 管理端点同样经过动作接口的 `Origin` / `Sec-Fetch-Site` 校验（CSRF）；未登录调用返回 `401 admin_required`。
- 成功响应不含 `password_hash` / `token_hash` / 设备令牌等敏感字段（daemon 侧显式投影业务字段）。

### 3.3 错误映射

账号服务的错误（`{"error":"…"}`）在 daemon 侧统一映射为中文 `message` 与稳定 `code`，SPA 直接展示：

| HTTP | `error.code` | 触发 |
|---|---|---|
| 400 | `invalid_server_url` | 登录服务端地址非 https / 含 userinfo、query、hash |
| 400 | `invalid_name` / `invalid_password` / `invalid_user` / `invalid_role` / `invalid_group` | 登录或用户/分组参数不合法 |
| 400 | `invalid_kind` / `invalid_id` / `invalid_capability` / `bad_request` | 能力/用户/分组端点参数不合法 |
| 400 | `cannot_delete_self` | 删除当前登录的管理员账号 |
| 401 | `invalid_credentials` | 管理员账号或密码被账号服务拒绝 |
| 401 | `admin_required` | 未登录（或令牌已失效）调用管理端点 |
| 401 | `admin_session_expired` | 账号服务返回 401：本地会话随即失效并清掉落盘令牌 |
| 403 | `not_admin` | 登录成功但账号 `role≠admin` |
| 403 | `admin_forbidden` | 账号服务返回 403（非管理员/被拒绝） |
| 404 | `user_not_found` / `device_not_found` / `subject_not_found` / `admin_not_found` | 目标不存在 |
| 409 | `last_admin` | 降级/禁用/删除最后一个管理员（服务端保护） |
| 409 | `user_exists` / `group_exists` | 用户名/分组名重复 |
| 409 | `admin_conflict` | 其它上游 409（状态冲突，提示刷新后重试） |
| 502 | `service_unreachable` / `service_error` | 账号服务不可达 / 返回 5xx 或异常状态 |
| 504 | `admin_timeout` | 账号服务 15s 超时 |

控制台通用错误仍为 `403 forbidden_origin`（CSRF）、`404 not_found`、`405 method_not_allowed`。

## 4. 安全边界

- 只绑定 `127.0.0.1`；无跨域写（除 `--dev` 的 5173）。
- 不读取、不回传、不记录设备令牌与私钥；令牌只在内存与子进程环境变量中。
- 动作接口校验 `Origin`（若存在必须为 `http://127.0.0.1:47800` 或 dev 地址）与 `Sec-Fetch-Site: same-origin`，防本机其它网页 CSRF；驱动端点同样适用。
- 默认只探测，不改变系统状态；改变状态的端点：`/api/host/start|stop`、`/api/console/quit`、`/api/display/mode`、`/api/session/disconnect`、`/api/settings`、`/api/driver/download|install|enable|disable`（`refresh` 只重新检测，`simulate` 仅 dry-run）。
- 驱动管理：一次只允许一个操作（409 `driver_busy`）；安装/启用/禁用要求被控端离线（409 `host_online`）；已存在设备拒绝重复安装（409 `already_installed`）；检测失败拒绝改动（409 `driver_state_unknown`）；提权只经 UAC 弹窗，用户可取消（`elevation_cancelled`）；只管理 `ROOT` 枚举的 MttVDD 设备实例。
- 不卸载驱动/设备、不重启、不改 Secure Boot / 测试签名 / GPO / 显示拓扑；证书只在驱动签名未受信时从驱动包 `.cat` 导入必需项到本机存储。
- 注册表只写自己的自启值（`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\PocaConsole`），其余只读；不接管非本控制台拉起的进程（外部 sunshine/agent 只读展示，不杀）。
- 受保护服务（可选 P1）：只监听 `127.0.0.1`，所有请求常量时间校验 `service.json` 中的 token；只接受 `status` / `start-sunshine` / `stop-sunshine`，`exe` 必须是 `%ProgramFiles%\PocaRemote\sunshine.exe`、`cwd` 必须在该受保护目录内，无任意命令/文件/注册表接口。服务安装/卸载只在用户勾选组件或运行卸载器时请求一次 UAC 自动执行 `tools/install-host-service.ps1`；也保留手动脚本（脚本/启动器位于用户可写目录的残留风险见 [host/poca-host-svc/README.md](../host/poca-host-svc/README.md)）。
- 服务端管理：管理员密码只在登录请求体里使用一次（不写内存快照、不写日志/事件/`/api/state`、不落盘）；服务端 Bearer 令牌只存 daemon 私有字段，默认仅在内存，只有显式「记住登录」才用当前 Windows 用户 DPAPI 保护后写 `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json`。令牌不进 SPA 响应、不进事件流、不进命令行；DPAPI 加解密只经子进程环境变量与 stdout。退出登录、令牌失效或 `serverUrl` 变更都会清理该文件。
- 管理代理只允许 `role=admin` 的账号会话（登录时 `/api/me` 复核），且只能访问固定管理端点，不提供任意 URL 转发。
- 一次只允许一个 daemon 实例：控制台端口被占用即退出并提示。

## 5. 配置与目录

| 路径 | 内容 |
|---|---|
| `%LOCALAPPDATA%\PocaRemote\AccountHost\` | 现有被控端状态目录（device.json / sunshine.conf / `host-audio` 音频接管策略 / 证书 / 日志），控制台只读复用（仅在登记、上线补齐配置与切换音频接管时按契约写入） |
| `%LOCALAPPDATA%\PocaRemote\Console\console.json` | 控制台设置（含 `audioTakeover` / `driverSource` / `driverMirror`） |
| `%LOCALAPPDATA%\PocaRemote\Console\events.jsonl` | 控制台事件（≤1MB 滚动） |
| `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json` | 可选：管理员「记住登录」令牌（DPAPI 密文，仅当前 Windows 用户可解密）；退出登录或令牌失效时删除 |
| `%LOCALAPPDATA%\PocaRemote\Console\tray.log` / `tray.pid` | 托盘诊断日志（≤512KB 滚动）与托盘 PID；`tray.out.log` / `tray.err.log` 为宿主 stdout/stderr 重定向 |
| `%LOCALAPPDATA%\PocaRemote\Console\edge-profile\` | 主界面专用 Edge profile（与用户日常浏览器隔离） |
| `%LOCALAPPDATA%\PocaRemote\Console\driver\` | 驱动缓存：`<release>\<arch>\*.zip`、`tool\nefcon-1.14.0\`、`stage\`、`logs\`；明细见 [host-console-driver.md §7](host-console-driver.md#7-缓存日志与文件位置) |
| `%ProgramFiles%\PocaRemote\` | 可选 P1 受保护服务组件：`poca-host-svc.exe`、`sunshine.exe`、`poca-display-guard.exe`、`assets\`（普通用户不可写） |
| `%ProgramData%\PocaRemote\service.json` | 可选 P1 服务控制配置 `{port,token,installDir}`（SYSTEM/Administrators 完全控制，Users 只读）；`service.log` 为服务日志（≤1MB） |

## 6. 前端消费约定

- `state.host.phase` 决定主按钮（`idle/error` → 上线；`starting` → 进行中禁用；`online` → 下线；`stopping` → 进行中禁用）。
- 组件状态色：`running/ready` → `signal.ok`；`starting/stopping` → `water.2` 呼吸；`error` → `signal.danger`；`stopped/unknown` → `signal.idle`。
- `session.path`：`p2p-direct` → ok 绿；`relay` → warn 琥珀；`lan` → `water.3`；`null` → idle。
- `state.driver.state` 决定显示页驱动卡短词与按钮：`not-installed` → 未安装 /「下载并安装」；`staged` → 已下载 /「安装」；`installed-disabled` → 已安装未启用 /「启用」；`installed-enabled` → 已启用 /「禁用」+「重新下载」；`updateAvailable` 时短词为「需更新」并加「有新版本」标签。`operation.phase` 为 `running`/`waiting-elevation` 时按钮禁用并画进度条；`failed` 显示 `operation.error.message` 与重试；`cancelled` 显示「已取消」。
- `driver.source.mode` 驱动显示页下载源分段控件的选中项；`driver.source.effectiveMirror` / `customMirror` 用于显示当前镜像名（自定义前缀显示 host）。
- 服务管理页（`#/admin`）以 `GET /api/admin/session` 决定登录卡或管理界面；`state.admin.loggedIn` 只用于侧栏摘要（不触发恢复、不联网）。未登录时展示登录卡；登录失败/失效显示 daemon 的中文 `error.message`，`remember=true` 且恢复失败时提供「重试恢复」（`?retry=1`）。六个页签：用户 / 设备 / 分组 / 能力权限 / 审计 / 活跃会话；设备页有「待审批」筛选；能力权限按 Registry `category`（capture/input/data/power/resource）分组，逐项三态（默认/允许/拒绝）并可「清除覆盖」。
- `?demo=` 离线演示数据同样覆盖服务管理：`?demo=idle&admin=login#/admin` 直接看登录卡，其余组合默认以 `demo-admin` 已登录进入管理页，数据来自 `web/src/lib/demo.ts`。
- 任何 `null` 数据显示 `—`，不写"暂无数据"。
