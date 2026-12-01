# 控制台 · 服务端管理（管理员）

更新：2026-12-01。Windows 被控端控制台（`host/poca-console`）的「服务管理」页面：管理员在本地控制台登录账号服务，管理服务端用户 / 设备 / 分组 / 能力权限 / 审计 / 活跃会话，不依赖网页版管理面板。契约见 [host-console-api.md §3](host-console-api.md#3-服务端管理管理员)，页面设计见 [host-console-design.md](host-console-design.md)。

## 1. 状态

| 项 | 状态 |
|---|---|
| daemon 管理员会话（登录 / 登出 / 会话摘要 / DPAPI「记住登录」/ 服务地址变更失效） | 已实现 |
| daemon 管理代理端点（用户 / 分组 / 设备 / 能力 / 审计 / 活跃会话）+ 超时/401/403/404/409/网络错误中文映射 | 已实现 |
| SPA 服务管理页（登录卡 + 六个页签 + `?demo=` 离线演示数据） | 已实现 |
| 自动化验证（隔离端口本地 mock 账号服务；真实服务端/真实管理员账号未验证） | 已工程验证（见 §6） |
| `native_pen_touch = true` 写入控制台生成的 `sunshine.conf` | 已实现并断言 |
| 修改服务端 / Android 端 | **未做**（本任务只消费既有 API） |

## 2. 能力

| 区域 | 能力 |
|---|---|
| 登录 | 管理员账号 + 密码登录；daemon 先 `POST /api/auth/login` 拿令牌，再 `GET /api/me` 复核 `role=admin`，非管理员 403 `not_admin` 并注销短期令牌 |
| 凭据 | 令牌只存 daemon 内存；「记住登录」才用当前 Windows 用户 DPAPI 保护后落盘；密码只用于一次登录请求，不保存 |
| 用户 | 列表（角色 / 分组 / 禁用态）、新建、改角色、分配分组、重置密码、禁用/启用、删除 |
| 设备 | 列表（在线 / 授权 / 待审批）、审批通过、撤销授权、删除；「待审批」筛选覆盖 pending 状态 |
| 分组 | 列表（父组 / 成员数）、新建、改名/改父组、删除 |
| 能力权限 | 按对象类型（用户/分组/设备）选对象 → 服务端 Registry 按 `category`（capture/input/data/power/resource）分组表格 → 逐项 默认/允许/拒绝 三态 + 「清除覆盖」 |
| 审计 | 最近 50/100/200/500 条；动作与操作者/目标筛选；客户端分页（服务端审计 API 无 offset） |
| 活跃会话 | 会话号、用户、主机/客户端设备、能力范围（允许/拒绝项）、创建与到期时间（只读） |
| 演示 | `?demo=idle&admin=login#/admin` 登录卡；其它 `?demo=` 组合以 `demo-admin` 已登录进入管理页，数据在 `web/src/lib/demo.ts` |

交互参考 Android 原生「服务管理」（`poca-patches/0007-android-native-admin-panel.patch` 的 `AdminPanelActivity.java`），字段命名沿用服务端（snake_case），做到两端对同一套 API 的一致消费。

## 3. 登录与凭据存储

### 3.1 登录流程

1. 页面显示登录卡：服务端地址（预填设置里的 `serverUrl` 或当前 `state.host.service.url`）、管理员账号、密码、「记住登录」开关。
2. `POST /api/admin/login` → daemon 调账号服务 `POST /api/auth/login`。
3. daemon 用返回的令牌调 `GET /api/me`；`role` 不是 `admin` → `403 not_admin`（并向服务端注销该令牌）。
4. 成功：令牌写入 daemon 私有字段；SPA 只收到会话摘要（`loggedIn/name/role/service/expiresAt/remember/error/lastCheckedAt`），**没有令牌**。
5. 登录成功后前端立即清空密码输入框。

生产（真实模式）只允许 https 服务端地址；`--dry-run` 额外允许本机回环 `http://127.0.0.1` / `http://localhost` 便于本地 mock 联调（不会放行任意 http 地址）。服务端地址变更（`PUT /api/settings` 的 `serverUrl`）与已登录地址不一致时，会话立即失效并提示重新登录。

### 3.2 令牌存储

| 模式 | 存储 | 生命周期 |
|---|---|---|
| 默认（不勾「记住登录」） | 仅 daemon 进程内存 | daemon 退出即失效；重启后需重新登录 |
| 记住登录 | `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json`，内容为 `{version,service,name,expires_at,saved_at,protected_token}`；`protected_token` 是当前 Windows 用户 DPAPI 保护的密文（`ConvertFrom-SecureString`） | 文件只能在同机同用户下解密；daemon 重启后首次访问服务管理时懒恢复（DPAPI 解密 + `GET /api/me` 复核），失败则提示重新登录 |

安全边界：

- 管理员**密码**只出现在一次登录 HTTP 请求体里，不写内存快照、不写日志/事件、不进 `/api/state`、不落盘。
- 服务端 Bearer **令牌**不进 SPA 响应、不进事件流、不进命令行；DPAPI 加解密只经子进程环境变量与 stdout（与设备令牌同一套 PowerShell 5.1 + `PS_SECURITY_PRELUDE` 约定）。
- 文件位于用户本地配置目录，不在仓库工作区；事件日志只记录「管理员登录成功（名称）」「管理员已登出」「登录已过期」等不含敏感值的文案。
- 该文件使用 DPAPI 绑定当前 Windows 用户；换用户/换机器无法解密，只会提示重新登录。

### 3.3 清除方式

- 控制台页面右上角「退出登录」：注销服务端令牌并删除 `admin-session.json`。
- 手动删除：关闭控制台后删除 `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json`，下次启动即为未登录。
- 令牌过期（服务端返回 401）或 `serverUrl` 变更：daemon 自动清理内存会话与落盘文件。

## 4. 页面说明

侧栏新增「服务端」分组，入口「服务管理」（`#/admin`，`Shield` 图标）。

- **未登录**：登录卡（服务端地址 / 管理员账号 / 密码 / 记住登录）。登录失败、daemon 不可达、恢复失败都显示中文原因；`remember=true` 且恢复失败时提供「重试恢复登录」。
- **已登录**：页头显示管理员名 + `管理员` 标签、`已记住登录`、服务端地址、令牌到期时间、`退出登录`；下方六个页签：
  - **用户**：表格（用户 / 角色 / 分组 / 状态 / 操作）；新建用户对话框（用户名、初始密码、角色、分组）；行内改角色、改分组（下拉即保存）、改密码对话框、禁用/启用、删除（两段式确认）。
  - **设备**：表格（设备 / 所有者 / 平台 / 在线 / 授权 / 最近在线 / 操作）；`全部 / 待审批 / 已授权` 分段筛选；待审批行给「审批通过」，已授权行给「撤销」；删除两段式确认。审批/撤销/删除的服务端 409 冲突会显示中文提示。
  - **分组**：表格（分组 / 父组 / 成员 / 操作）；新建与改名/改父组对话框；删除两段式确认。
  - **能力权限**：对象类型分段控件（用户/分组/设备）+ 对象下拉 → 18 项 Registry 按 category 分组；每行显示能力说明、键、状态（默认/允许/拒绝）、来源层、生效；设置用三态分段控件，显式覆盖时出现「清除覆盖」。覆盖优先级 `device > group > user`、`默认` 即清除该层覆盖——这两条规则写在本节，界面只在 `来源` / `生效` 列给结果。
  - **审计**：最近 N 条（50/100/200/500），动作/操作者/目标筛选，客户端分页（每页 20 条）。
  - **活跃会话**：会话号、用户、主机/客户端设备、能力范围（允许项数 + 拒绝键名）、创建/到期时间。
- 复用现有令牌与组件（`design/tokens.json`、`components/ui.tsx`、`components/PageParts.tsx`）；未引入新依赖。
- `?demo=` 离线演示同样覆盖本页（见 §2）。

## 5. `native_pen_touch = true`（跨任务小需求）

Windows 原生触摸依赖 Sunshine 配置 `native_pen_touch = true`。控制台侧两条路径都处理：

1. **生成模板**：`daemon/lib/bootstrap.mjs` 的 `ensureSunshineConf` 在缺 `sunshine.conf` 时写出的模板包含 `native_pen_touch = true`（登记设备后触发；真实模式）。
2. **拉起前补齐**：`daemon/lib/controller.mjs` 在真实模式下启动 Sunshine 前调用 `ensureSunshinePenTouch`，若老配置缺该行则原子追加 `native_pen_touch = true`（保留原文件内容与顺序、不产生重复行；已有该行——包括显式 `false`——视为用户配置不动），并在事件流记录「已为 sunshine.conf 补充 native_pen_touch = true」。
3. `tools/start-account-host.ps1` 生成的另一份配置由被控端启动脚本负责，两边不冲突。

边界：只补缺失行，不强制覆盖用户显式 `native_pen_touch = false`；`--dry-run` 不读写真实状态目录。

## 6. 验证范围

工程验证在本地隔离端口 + mock 账号服务上完成，未连接真实线上服务：

| 范围 | 覆盖 |
|---|---|
| daemon 自测（`cd host\poca-console; node daemon/scripts/smoke.mjs`） | 服务管理登录、代理、权限、审计、「记住登录」与令牌不外泄的整链断言 |
| 前端构建与静态检查（`pnpm build`、`pnpm exec oxlint`） | 构建通过；仅有不阻塞构建的 lint 建议项 |
| 服务管理页走查（`node web/scripts/admin-ui.mjs <地址> <截图目录>`） | 登录卡、六页签、设备待审批筛选、能力三态/清除覆盖、审计分页与筛选、活跃会话 |
| 全站界面审计（`node web/scripts/audit-all.mjs <地址>`） | 8 条路由 × 2 视口：无溢出、无胶囊圆角、无解释型文案、无 console error |

smoke 的服务管理用例在隔离端口起一个**本地 mock 账号服务**（node `http`，实现 `/api/auth/login`、`/api/me`、`/api/users`、`/api/groups`、`/api/devices`、`/api/capabilities`、`/api/audit`、`/api/sessions/active` 的子集与错误分支），覆盖：

- 登录：缺字段 400、密码错误 401、非管理员 403、非 https/非回环 400、成功返回摘要；
- 代理：用户列表/创建/改角色/禁用/改密码/删除、重名 409、最后一个管理员 409、不能删自己 400、404；
- 分组：列表/创建/改名/重名 409/删除；
- 设备：pending 列表、审批、撤销、删除、404、错误方法 405；
- 能力：18 项矩阵 + 五个 category、允许/拒绝/清除三态、非法参数 400、未知能力键 400、对象不存在 404；
- 审计与会话：limit 上限校验、字段投影（无 `password_hash`/`token_hash`）；
- 安全：`Origin` 跨站 403、未登录 401、上游 403 中文映射且会话保留、上游 401 使本地会话失效；
- 「记住登录」：DPAPI 落盘（文件不含明文令牌/密码）→ daemon 重启后恢复 → 登出清理落盘文件；
- `PUT /api/settings` 改 `serverUrl` 后管理员会话失效；
- **令牌/密码不出现在 `/api/state`、SSE 事件流、事件文件、daemon 输出与错误响应**（smoke 对 MOCK 令牌与密码做全链字符串扫描）。

## 7. 边界与未验证

- **未对真实线上服务与真实管理员账号验证**：所有接口路径、字段与错误分支来自对 `server/internal/api/api.go` 的只读审阅 + 本地 mock；未登录真实服务，也未发起过管理写操作。
- 未修改服务端，也未在本地编译/测试 `server/**`。若服务端字段变化，控制台按「字段只增不改」兼容，新增字段会被 daemon 投影过滤（不会透传给 SPA），需要时同步更新投影与文档。
- 设备创建（一次性 `device_token`）不在控制台承接；审计无服务端分页（客户端分页）；活跃会话只读（服务端没有踢会话/结束会话的管理端点）。
- Android 端「服务管理」与 Web 端字段/交互已对齐，但未做两端联调验收。
- 「记住登录」DPAPI 恢复只在当前 Windows 用户下验证；换用户/换机器、域漫游配置未验证。
- 未做真实浏览器 + 真实 daemon + 真实服务端的三方联调；UI 走查使用 `?demo=` 演示数据 + Vite preview。

## 8. 故障排查

| 现象 | 原因与处理 |
|---|---|
| 登录卡提示「无法连接账号服务」 | 服务端地址错误/网络不可达/证书不受信；确认 `https` 地址可访问，`--dry-run` 才允许本机回环 http |
| 登录返回「该账号不是管理员」 | 账号服务里该账号不是管理员（`role≠admin`），或账号被禁用；用管理员账号登录 |
| 「管理员登录已过期，请重新登录」 | 服务端令牌过期/被注销（401）；重新登录。若勾了「记住登录」，daemon 已清掉落盘文件 |
| 「服务端地址已变更为 …，请重新登录管理员账号」 | 设置里改了 `serverUrl`；重新登录（旧令牌不会发往新地址） |
| 用户/设备操作返回 409 中文提示 | 服务端状态冲突（最后一个管理员、重名、设备已移除等）；按提示刷新后重试 |
| 重启 daemon 后仍未恢复登录 | 「记住登录」未勾选、文件被删除/换 Windows 用户、或服务端不可达；检查 `%LOCALAPPDATA%\PocaRemote\Console\admin-session.json` 是否存在，必要时重新登录 |
| 页面显示「控制台未连接」 | daemon 未启动或端口不一致；先启动控制台守护 |
