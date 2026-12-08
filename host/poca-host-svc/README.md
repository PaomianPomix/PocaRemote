# poca-host-svc —— PocaRemote 受保护主机服务（P1，可选）

`poca-host-svc.exe` 是 PocaRemote Windows 被控端的**可选**保护组件：它以 LocalSystem 常驻，
按本机 poca-console daemon 的请求，把 `sunshine.exe` 以 **SYSTEM 完整性**启动在**活动控制台
会话**的 `winsta0\default` 桌面上。它是 P3（Winlogon 安全桌面采集/输入）能工作的前提，同时
解决受保护游戏（`requireAdministrator`）在 UIPI 下收不到模拟输入的问题。

> 未安装/不可用时控制台**完全回退**旧的 `spawn sunshine.exe` 模式（当前用户权限），行为与
> 以前一致。服务模式是可选增强，不是默认安装项。

## 1. 边界

- 服务只托管受保护组件：`poca-host-svc.exe`、`sunshine.exe`、`poca-display-guard.exe`、
  `assets\`，全部位于 `%ProgramFiles%\PocaRemote`（普通用户不可写）。
- 控制台、daemon、账号代理、Node、Edge 继续留在 `%LOCALAPPDATA%`，以普通用户完整性运行；
  它们只通过本机回环协议控制服务。
- 服务**没有**任意命令执行、文件读写、注册表操作接口，也没有 shell。
- 安装包组件页**默认不勾选**服务；勾选后安装程序会请求一次 UAC，并自动执行
  `tools/install-host-service.ps1` 安装/启动服务；卸载器检测到服务时同样请求一次 UAC
  自动移除。也可以继续手动执行脚本（见 [§5](#5-安装卸载一次管理员授权)）。

## 2. 文件与配置

| 文件 | 位置 | 说明 |
|---|---|---|
| `poca-host-svc.exe` | `%ProgramFiles%\PocaRemote` | LocalSystem 服务 `PocaHostSvc`；支持 `--console` 调试 |
| `sunshine.exe` + `assets\` | `%ProgramFiles%\PocaRemote` | 由服务以 SYSTEM 启动；受保护 |
| `poca-display-guard.exe` | `%ProgramFiles%\PocaRemote` | Sunshine 虚拟屏 helper，必须与 `sunshine.exe` 同目录（`poca_virtual.cpp` 的 `helper()` 按自身 exe 目录解析） |
| `service.json` | `%ProgramData%\PocaRemote` | `{"port":47810,"token":"<32 hex>","installDir":"C:\\Program Files\\PocaRemote"}`；SYSTEM/Administrators 完全控制，Users 只读 |
| `service.log` | `%ProgramData%\PocaRemote` | 服务诊断日志（≤1MB 滚动；服务无控制台） |

`service.json` 由安装脚本创建；服务启动时若文件不存在会自行生成随机 token（权限 0600），
但正式部署应由安装脚本写入并设置 ACL。端口不能是控制台 `47800` 或 Sunshine 端口段
`47984..48010`；默认 `47810`。

## 3. 控制协议（TCP loopback）

`127.0.0.1:<service.json.port>`，每连接**一行 JSON 请求、一行 JSON 响应**后关闭。
所有请求必须带 `"token"`，服务端用常量时间比较；非法 token 返回
`{"ok":false,"error":{"code":"unauthorized"}}`。请求大小上限 64KiB，超长直接拒绝。

```jsonc
// status
{"token":"...","cmd":"status"}
// -> {"ok":true,"service":true,"version":"0.1.0","sessionId":1,
//     "sunshine":{"running":true,"pid":4242,"phase":"running","startedAt":"...","exitCode":null,"sessionId":1}}

// start-sunshine（全部字段必填，见下方校验）
{"token":"...","cmd":"start-sunshine","exe":"C:\\Program Files\\PocaRemote\\sunshine.exe",
 "config":"C:\\Users\\me\\AppData\\Local\\PocaRemote\\AccountHost\\sunshine.conf",
 "cwd":"C:\\Program Files\\PocaRemote",
 "env":{"POCAREMOTE_ACCOUNT_HOST":"1","POCAREMOTE_SESSION_FILE":"...","POCAREMOTE_AUDIO_POLICY":"..."},
 "displayMode":"physical"}
// -> {"ok":true,"pid":4242,"sunshine":{...}}；已在运行则 {"ok":true,"pid":<既有>,"alreadyRunning":true}

// stop-sunshine（先 WM_CLOSE，5s 未退再 TerminateProcess，再等 2s）
{"token":"...","cmd":"stop-sunshine"}
// -> {"ok":true,"stopped":true,"sunshine":{...}}
```

校验规则（严格）：

- `exe` 必须是受保护安装目录顶层、basename 为 `sunshine.exe` 的绝对路径，且文件存在；
- `cwd` 必须是受保护安装目录本身或其子目录且存在；
- `config` 必须是绝对路径、存在、普通文件（≤4MiB）；
- `env` 只允许 `POCAREMOTE_ACCOUNT_HOST`、`POCAREMOTE_SESSION_FILE`、
  `POCAREMOTE_AUDIO_POLICY`、`POCA_DISPLAY_TOOLS`、`POCA_SERVICE_MODE`；值不含 NUL/换行；
- `displayMode` ∈ `physical|virtual|privacy`，且**权威**：`physical` 会清掉
  `POCA_DISPLAY_TOOLS`，`virtual/privacy` 会写入该变量；
- `status`/`stop-sunshine` 携带 `exe/config/cwd/env/displayMode` 视为非法；
- JSON 未知字段、多余内容一律拒绝。

错误响应统一为 `{"ok":false,"error":{"code":"...","message":"..."}}`，`code` 稳定可判。

## 4. SYSTEM 启动流程

1. 目标会话：`WTSGetActiveConsoleSessionId()`；无活动控制台会话（无人登录）返回
   `no_active_session`。
2. 用户环境：`WTSQueryUserToken(session)` → `CreateEnvironmentBlock`，再叠加白名单 env；
   这样 SYSTEM 子进程仍拿到用户的 `%LOCALAPPDATA%` / `%TEMP%` 等。
3. SYSTEM 令牌：`OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE)` →
   `DuplicateTokenEx(TokenPrimary)` → `SetTokenInformation(TokenSessionId, session)`；
   启动前启用 `SeTcbPrivilege` / `SeAssignPrimaryTokenPrivilege` / `SeIncreaseQuotaPrivilege`。
4. `CreateProcessAsUserW`：`lpApplicationName` = 受保护 `sunshine.exe`；命令行
   `"sunshine.exe" "<config>"`；`lpDesktop = winsta0\default`；
   `CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW`；cwd = 受保护安装根；
   Job Object（`KILL_ON_JOB_CLOSE | BREAKAWAY_OK`，失败降级为仍可管理进程句柄）。
5. 后台 `WaitForSingleObject` 记录退出码；意外退出 → `phase=error`，daemon 的状态页会显示。
6. 服务会话注销/控制台断开时停止 Sunshine；服务停止时关闭 listener 并清理 Sunshine。

## 5. 安装/卸载（需要一次管理员授权）

前提：先完成普通 per-user 安装（安装包或便携包），安装根目录含
`poca-host-svc.exe`、`sunshine.exe`、`poca-display-guard.exe`、`assets\`、`tools\install-host-service.ps1`。

**方式 A（推荐）：安装向导组件页勾选**

安装时勾选「受保护服务模式（可选，安装时请求一次 UAC）」即可。安装程序通过
`poca-launcher.exe --install-service` 请求一次 UAC，elevated PowerShell 隐藏执行随包脚本；
取消 UAC 只跳过服务，控制台仍正常安装。卸载程序检测到服务时会自动请求一次 UAC 移除。

**方式 B：手动执行脚本**

```powershell
# 管理员 PowerShell（或普通 PowerShell 里给脚本加 -Elevate，由脚本请求一次 UAC）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\PocaRemote\tools\install-host-service.ps1" -SourceDir "$env:LOCALAPPDATA\Programs\PocaRemote"
```

只看计划、不改系统（不需要管理员）：

```powershell
...\install-host-service.ps1 -SourceDir "$env:LOCALAPPDATA\Programs\PocaRemote" -DryRun
```

卸载（`-KeepConfig` 保留 token，`-RemoveData` 连 ProgramData 目录一起删）：

```powershell
...\install-host-service.ps1 -Uninstall
```

安装脚本会：复制受保护文件（含 `poca-display-guard.exe`，缺失会**明确报错**而不是装出半可用的
虚拟屏）→ 写入 `service.json` 并限制 ACL → `sc create/config` + `sc privs` + `sc start` →
校验服务 RUNNING 与 `service.json` 可读。它不会修改 BCD/Secure Boot/UAC/测试签名，也不触碰
`%LOCALAPPDATA%` 用户数据；但会顺带写入「局域网直连」的 Windows 防火墙入站规则（默认只对
专用网络、只放行本产品的 `sunshine.exe` / `pocahost-agent.exe`），卸载时撤销。不想改防火墙
加 `-NoFirewall`，需要单独补规则时用同一目录的 `tools\host-firewall.ps1 -Install`。

**残留风险（当前未解决）**：自动提权入口（`poca-launcher.exe` 与安装脚本）位于用户可写的
per-user 安装目录，当前没有 Authenticode 签名/机器级安装器证明其未被替换；只有用户勾选
组件或运行卸载器时才会请求 UAC，但恶意程序若能在提权前替换这些文件，仍可能滥用管理员授权。
当前版本未提供签名 + 机器级管理员安装器；如需更严格的防护，请只在受信机器上使用。

另外，`service.json` 当前对 **Users 只读**（daemon 以普通用户读取 token）；在共享/多用户机器上，
其他本地用户也能读取 token 并控制服务。服务只接受固定 `%ProgramFiles%` 下的 sunshine.exe 和
绝对配置路径，并会以 SYSTEM 读取该用户可写的 `sunshine.conf`/`apps.json`；**只建议在受信的
单用户主机启用服务模式**。长期应把 token ACL 限制到控制台用户 SID，或改成命名管道 + 客户端
SID 校验；多用户/共享主机暂不应安装 P1 服务。

## 6. 开发与自测

```powershell
# 单元测试/静态检查（不需要管理员或真实服务）
cd host\poca-host-svc
go vet ./...
go test ./...

# 构建 exe
go build -trimpath -ldflags '-s -w' -o poca-host-svc.exe .\cmd\poca-host-svc
```

`--console` 前台模式运行同一套协议（不安装服务、不改 ProgramData；配置可指向临时文件）：

```powershell
# 真实启动路径（非 SYSTEM 时 start-sunshine 返回明确错误，status/协议仍可测）
.\poca-host-svc.exe --console --config "$env:TEMP\poca-test\service.json" --install-dir "$env:TEMP\poca-test"

# 模拟 Sunshine 进程（协议/状态全链自测，不会启动任何真实进程）
.\poca-host-svc.exe --console --dry-run --config "$env:TEMP\poca-test\service.json" --install-dir "$env:TEMP\poca-test"
```

daemon 侧客户端在 `host/poca-console/daemon/lib/host-service.mjs`；Node 测试见
`host/poca-console/daemon/scripts/host-service.test.mjs`，daemon 冒烟见
`host/poca-console/daemon/scripts/host-service-smoke.mjs`（服务未安装 → 旧模式回退）。

## 7. 尚未验证 / 边界

- 本机当前会话不是 SYSTEM，**真实 SYSTEM 启动、Winlogon 采集、UAC 串流尚未验证**；需要
  测试机按验收清单执行：安装服务 → 管理员/用户登录 → 控制台上线 → 触发 UAC → 客户端观察。
- **P3 已随 Sunshine 0056 补丁实现**：服务启动 Sunshine 时会强制 `POCA_SERVICE_MODE=1`，
  Sunshine 在输入桌面为 `Winlogon` 时切 GDI 采集、输入线程 attach 当前输入桌面后再
  `SendInput`；GameStream 协议与 Android 客户端不变。详见 host/poca-console/README.md
  与 docs/host-quickstart.md 第 8 步。
- 多用户快速切换、锁屏、远程桌面会话、无活动控制台会话等场景需要在测试机覆盖。
- Job Object 分配失败时降级为仅按 PID 管理（仍在 stop 时 WM_CLOSE/TerminateProcess）。
- 服务日志只写 `%ProgramData%\PocaRemote\service.log`（≤1MB），不写 Windows 事件日志。

## 8. 目录

```text
host/poca-host-svc/
├─ cmd/poca-host-svc/         入口：服务模式（SCM）/--console 前台模式
├─ internal/config/           service.json 读取/生成/校验
├─ internal/protocol/         一行 JSON 协议与严格输入校验
├─ internal/sunshine/         子进程监督 + Windows SYSTEM 启动器 + 模拟启动器
├─ internal/control/          回环 TCP 服务端（token、status/start/stop）
├─ go.mod / go.sum
└─ README.md
```
