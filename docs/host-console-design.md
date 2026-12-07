# PocaRemote 被控端控制台 · 设计规范

更新：2026-12-06。适用范围：`host/poca-console/web`（Windows 被控端本地控制台）与 `tray.ps1`（Windows 通知区托盘），以及 Android 主控端的视觉基础。视觉规范见 [`design/bento/UI-SPEC.md`](../design/bento/UI-SPEC.md)，令牌唯一来源为 [`host/poca-console/design/tokens.json`](../host/poca-console/design/tokens.json)（Bento 2.0）。本文只写控制台的页面落地。

## 1. 定位

被控端原来由 `start-display-host.ps1` / `start-account-host.ps1` 这类交互式脚本启动：登录、注册设备、拉起 Sunshine 与账号代理、探测虚拟屏，全靠控制台窗口。控制台 GUI 把这些收敛成**一个本地窗口**：状态是可见的，上线/下线是两个动作，虚拟屏与显示模式是可切换的对象。

- 形态：本地 Web 应用（Node 控制守护 `127.0.0.1:47800` + 静态 SPA），以 Edge `--app` 窗口打开。
- 布局：Bento 12 列网格（侧栏 208px + 顶栏 52px + 全宽内容区，gutter 24px，gap 16px，行高为内容最小高度）。窄屏按 `design/bento/UI-SPEC.md` §4.3 重排，不做等比缩小。
- 主色：七阶「泳池水青」`#F3F8F9 → #E0EEF0 → #C0DCE2 → #98C5D2 → #6CA6BC → #4C819A → #3A5B6E`（浅端偏青绿、深端偏青蓝）。
- 强调：文字/主按钮用 `accent #3E6D84`；状态用 `signal` 五色（ok / warn / danger / info / idle），全部通过 WCAG AA。
- 容器：白底卡片 14px 圆角 + 极轻阴影；主状态卡用同色系青绿 → 青蓝渐变（`118deg`，`grad-light #BEF7F7 → grad-mid #75D8E8 44% → grad-dark #5AC3E0`）加左侧 3px 状态条建立层级，**禁止整块深色卡**。深端压暗后卡内文字改用渐变卡专用深色 `gradient.ink / gradient.dim`（见 §4）。
- 层级：面积即层级（主状态用唯一一张主卡承载），不靠字号堆叠。

## 2. 不可妥协的四条

控制台侧的落地判据：

1. **UI 即功能。** 状态、层级、归属、关系由结构 / 颜色 / 形状 / 动效表达。能把一个状态做成一个形状，就不要写成一句话。
2. **圆角按层级。** `chip 6 / control 10 / card 14 / panel 18`，卡片不超过 14。禁止胶囊按钮与胶囊标签；`50%` 只留给状态点、开关轨道 / 滑块与收起态圆钮。
3. **没有解释型文案。** 不出现"这里展示…""数据来自…""本面板用于…""覆盖优先级是…""令牌经…保护"这类句子。标题就是名字（`会话`、`虚拟屏`、`传输路径`），值是数据，空值是 `—`，空态是一条虚线。唯一允许的说明是**操作后果**（如"将断开当前会话"），且只在触发动作处出现。
4. **一屏一个主动作。** 离线时主动作是「上线」，在线时是「下线」；其它动作降级为次要按钮/行内操作。

## 3. 信息架构

```
侧栏（208px）            顶栏（52px）                         内容（12 列 Bento，全宽，gutter 24）
概览       /            标题 + 当前状态点 + 路由动作          
会话       /session     ─────────────────────────────────────────────────
显示       /display
网络       /network
日志       /logs
[服务端]
服务管理   /admin
设置       /settings
```

| 路由 | 内容 | 主对象 |
|---|---|---|
| `/` 概览 | 主状态卡（状态词、阶段轨、服务延迟、设备身份）、虚拟屏卡、4 个数据块（会话 / 路径 / 码率 / 延迟）、链路趋势、事件流、组件表 | 上线 / 下线 |
| `/session` 会话 | 会话主卡（会话号、主控、路径、已持续、票据倒计时与剩余比例）、路径与 NAT 详情、4 个数据块（码率 / 延迟 / 帧率 / 丢包）、链路趋势、路径证据 | 断开 |
| `/display` 显示 | 虚拟屏驱动管理卡（状态短词、驱动/可用版本、探针、下载包、其他虚拟适配器、下载源分段控件、下载/安装/启用/禁用按钮与确认条、操作进度）、显示模式分段控件（离线选择为「待启动」，在线切换重启 Sunshine 并短暂断流）、显示拓扑（监视器 → Sunshine，虚拟槽位可点接入）、显示器列表 | 驱动安装/启用；切换模式 |
| `/network` 网络 | 服务端可达性与延迟、局域网地址与公网、NAT、传输路径拓扑（主控 → 打洞 → 本机）、端口表 | 重新探测 |
| `/logs` 日志 | 工具条（来源 / 级别 / 折叠重复 / 自动刷新 / 暂停）+ 深色终端面板；工具条直接落在画布、面板铺满剩余高度，作为控制台特例。折叠重复把相邻且完全相同的行合并成一条并标注 ×N，避免一次刷屏把有效日志挤出 tail | 暂停 / 继续 |
| `/admin` 服务管理 | 未登录时登录卡（服务端地址 / 管理员账号 / 密码 / 记住登录）；已登录后页头（管理员、角色、服务地址、令牌到期、退出登录）与六个页签：用户 / 设备 / 分组 / 能力权限 / 审计 / 活跃会话。设备页带 `待审批` 筛选；能力权限按 Registry category 分组、三态设置并可清除覆盖，表格的 `来源` / `生效` 两列直接给出覆盖结果（优先级规则写在文档，不写在界面）；审计为客户端分页与筛选。侧栏「服务端」分组下的入口 | 登录；审批设备；设置能力覆盖 |
| `/settings` 设置 | 账号服务：未登记时地址/设备名/账号/密码四格 + 「登记」，已登记后转只读身份（服务、设备名、设备 ID、状态点）；串流端口与「音频接管」开关（关闭后保留本机扬声器，下次串流生效）；控制台端口、二进制目录；虚拟屏驱动下载源（自动/直连/镜像 + 自定义镜像前缀，非法前缀行内提示并禁用保存）；开机自启带「已注册/未注册」标签（注册表实测），同一张卡片里的「启动后自动上线」决定控制台被自启拉起后是否自动上线（下次启动生效）；保存动作在最后一张卡的 footer | 登记设备、保存 |

排版约定：页面不设内容区大标题（顶栏标题唯一），动作按钮要么在顶栏（上线 / 下线），要么在所属卡片的 head 或 footer。12 列网格每行 span 之和必须为 12。

## 4. 设计令牌

以 [`host/poca-console/design/tokens.json`](../host/poca-console/design/tokens.json)（Bento 2.0）为唯一来源；参考实现见 [`design/bento/tokens.css`](../design/bento/tokens.css)。Web 端映射为 Tailwind `@theme` / CSS 变量（`web/src/index.css`），Android 端映射为 `PocaTokens` 与 `PocaUi`。

| 组 | 令牌 | 值 | 用途 |
|---|---|---|---|
| 画布 | `surface.canvas` | `#F0FAFC` | 页面底色 |
| 卡片 | `surface.card` | `#FFFFFF` | 内容容器 |
| 次级底 | `surface.subtle` / `surface.sunken` | `#F7FBFD` / `#E8F3F7` | 卡片内次级区块；分段槽、表头、进度槽 |
| 描边 | `line.hairline` / `line.strong` | `#DEEBF1` / `#C4DEE7` | 分隔线；次要按钮描边、滚动条 |
| 主题阶 | `water.0…6` | `#F3F8F9` `#E0EEF0` `#C0DCE2` `#98C5D2` `#6CA6BC` `#4C819A` `#3A5B6E` | 图表、开关、进度、选中文字 |
| 强调 | `accent` / `accent-soft` | `#3E6D84` / `#41738B` | 主按钮、文字强调、busy |
| 渐变卡 | `gradient.light/mid/dark` | `#BEF7F7` / `#75D8E8` / `#5AC3E0` | 唯一主状态卡的同色系渐变（`118deg`，`0% / 44% / 100%`） |
| 渐变卡文字 | `gradient.ink` / `gradient.dim` | `#203137` / `#2B434C` | 渐变卡专用深色文字；深端 `#5AC3E0` 上 6.6 / 5.1:1（全局 `text.dim` / `text.muted` 在该底只有 2.8 / 2.4:1） |
| 文字 | `text.ink` / `body` / `dim` / `muted` | `#203137` / `#495D65` / `#576970` / `#63757E` | 四级文字，全部过 AA（12.7 / 6.5 / 5.4 / 4.5） |
| 成功 | `signal.ok` `#2B7365`（底 `#E6F2EE`） | | 在线、就绪、路径直连 |
| 警告 | `signal.warn` `#7C561D`（底 `#F8F0DF`） | | 中继、降级、票据将过期、待审批 |
| 危险 | `signal.danger` `#993833`（底 `#F9EAE8`） | | 错误、不可用、断开、已撤销 |
| 提示 | `signal.info` `#3E6D84`（底 `#E7F0F3`） | | 提示、选中、busy 底 |
| 空闲 | `signal.idle` `#73848C`（底 `#EEF4F6`） | | 未启动、离线、无对象 |
| 数据序列 | `dataviz.series-1…4` | `#98C5D2` `#4C819A` `#C08D3C` `#3D8F7C`；网格 `#E8F1F5`；阈值 `#993833` | 图表与迷你走势 |
| 圆角 | `radius.chip/control/card/panel` | `6 / 10 / 14 / 18` | 标签 / 控件 / 卡片 / 抽屉与浮层 |
| 字号 | `type.scale` | display 30、title 20、heading 15、body 13、small 13、caption 12、tiny 11（mono-data 12–13） | 600 用于 display/title/heading，其余 400/500 |
| 动效 | `motion` | 120ms / 180ms / 240ms，`cubic-bezier(.2,.7,.3,1)` | 交互反馈 / 状态切换 / 面板展开 |
| 反相底 | `surface.inverse` | `#144D5C` | 深色底场景（托盘图标、反相块）；主状态卡不用它 |
| 反相文字 | `text.inverse` | `#F0FAFC` | 深色底上的文字 |
| 焦点环 | `line.focus` | `#6CA6BC` | `focus-visible` 的 2px 外环 |
| 开关关闭 | `utility.switch-off` | `#D3E3E8` | 开关关闭态轨道（组件内字面量，已登记进令牌） |
| 阴影 | `elevation.card` / `raised` / `overlay` | `0 1px 2px rgba(32,49,55,.035) + 0 0 0 1px rgba(32,49,55,.04)` / `0 8px 24px rgba(32,49,55,.08)` / `0 20px 48px rgba(32,49,55,.14)` | 卡片 / 抽屉与浮层 / 玻璃浮层 |
| 布局 | `layout` | 侧栏 208、顶栏 52、内容 gutter 24、12 列、行高最小 92、gap 16、卡片内边距 20 | 外壳与 Bento 网格；≤1180 六列（侧栏 176），≤720 两列横向侧栏，窄屏重排不缩字号 |
| 玻璃 | `glass`（仅 Android 串流工具箱） | `blur 40px · saturate 200% · brightness 0.82`；填充 `rgba(255,255,255,.26/.12/.18)`，描边 `rgba(255,255,255,.52)`，内高光 `rgba(255,255,255,.62)`，暗色外发丝边 `0 0 0 1px rgba(6,14,18,.12)` + `0 22px 52px rgba(0,0,0,.42)`，文字投影 `0 1px 2px rgba(6,14,18,.38)`；瓦片 `.14 / .22`；收起态圆钮 `opacity .52`（hover/拖动 `.86`）；圆角 dock 22 / 抽屉 24 / 瓦片 15 / 控件 12 / chip 10 | Android 主控端串流工具箱的横屏视频浮层；Web 控制台无玻璃，不透明面板不用 |
| Android | `android` | `touch-min 44` / `control-height 44` / `row-height 48` | 面板页触控目标；工具箱玻璃浮层按设计稿用紧凑尺寸（dock 项 52、抽屉开关行 44） |

字体：`Inter / Segoe UI Variable / Microsoft YaHei UI / PingFang SC`；等宽 `Cascadia Mono / Consolas`；数字一律 `tabular-nums`。状态切换只用颜色、透明度、≤2px 位移与宽度变化，不做弹跳；尊重 `prefers-reduced-motion`。

## 5. 组件规范

- **卡片**：白底、14px 圆角、20px 内边距、极轻阴影；结构 `.card-head`（标题 + spacer + 右侧动作）→ 内容 → `.card-foot`。主卡 `.card.inverse` 用同色系青绿 → 青蓝渐变，卡内文字用 `gradient.ink / gradient.dim`，不加整块深色底；次级信息用 `.card.sunken`。带状态语义的卡片左侧 3px 内嵌状态条，上下各留 18px。
- **状态点**：6px 圆点 + 语义色；在线/运行中加 1.6s 呼吸。**状态条**：卡片 3px / 表格行首 2px。**状态短词**：20px 高、6px 圆角、语义底 + 语义前景，不用胶囊。
- **按钮**：主按钮 32px 高、`accent` 实心白字；次要按钮白底 + `line.strong` 内描边；危险操作 `signal.danger` 描边，悬浮才实心；ghost 无底；小号 28px、大号 40px；图标按钮 28×28。hover 换底色，active `translateY(1px)`，focus-visible 2px `water-4` 外环。
- **分段控件**：`surface.sunken` 槽 + 3px 内边距 + 2px gap；选项高 28px、圆角 7px；选中项白底 + `water.6` 文字 + 500 字重 + 轻阴影；`.seg.full` 撑满。
- **开关**：36×20 轨道、14px 滑块；开启 `water.4`，关闭 `#D3E3E8`；滑块位移 16px / 180ms。开关行左名称右开关，最小高 32px。
- **数据块**：标签 12px `dim` → 数值 26px 600 tabular（单位 13px `dim`）→ 脚注 12px `muted`。
- **表格**：表头 12px `muted`；行高 42px；行间 1px `hairline`；hover `subtle`；行首 2px 状态条；末列右对齐。
- **输入**：36px 高、10px 圆角、`subtle` 底 + `hairline` 内描边；focus 白底 + `water-4` 描边 + 3px 透明外环；只读用 `dim` 文字。
- **拓扑**：节点 `subtle` 底（在线 `info-bg`）+ 连线；连线 `data-state` 为 `direct` 实线 ok 色 / `relay` 虚线 warn 色 / `idle` 灰。≤720px 转纵向。
- **阶段轨**：四段（离线 / 启动 / 在线 / 停止），每段 3px 轨道 + 12px 名称；`done` 填 ok 色，`active` 填 `water-4` 并 1.4s 呼吸。
- **图表**：柱宽 ≤8、圆角 2、基线 1px `grid`；主序列 `series-1`，hover `series-2`；阈值 1px 虚线 `threshold`；空态一条 1px 虚线基线，不写字。迷你走势高 22px、柱宽 1.5px。
- **空态**：一条虚线 + 一个动作按钮（如「上线」），不写解释句；计数与状态短词只出现在卡片头。
- **确认条**：warn / danger 底 + 语义前景 + 一句操作后果 + 取消 / 确认，入场 `rise`。
- **终端**：深色 `#0F2A33` 面板、等宽 12px、行高 1.7；info `#7CC6D4` / warn `#E0B25E` / err `#E08A80`；相邻完全相同的行折叠为一条并标 `×N`。
- **骨架**：`sunken → subtle → sunken` 横向 shimmer，1.6s 循环。
- **进度与倒计时**：3px 轨道 + 2px 圆角的 `sunken` 槽，带 `ok` / `warn` / `danger` 语义变体；不确定进度用 34% 宽滑块循环；票据倒计时用等宽数字 + 底部 2px 条，<120s 转 warn、<60s 转 danger。
- **图标**：24×24 网格、`stroke-width 1.6`、圆头圆角、`fill: none`、颜色取 `currentColor`；16 / 14 / 20 三档；沿用 `iconoir-react`，不引入新依赖。
- **无障碍**：正文与状态文字全部 ≥4.5:1；`focus-visible` 有 2px `water-4` 可见环；开关 `role="switch"` + `aria-checked`，分段与页签 `aria-pressed`，导航 `aria-current="page"`；纯图标按钮必须带 `aria-label`；尊重 `prefers-reduced-motion`。

## 6. 文案规则

控制台侧具体约定：

- 名词用产品域词：`被控端` `主控` `会话` `虚拟屏` `隐私屏` `中继` `直连` `票据` `上行` `延迟` `路径` `探针`。
- 动作用动词短语：`上线` `下线` `切换` `探测` `复制` `断开` `保存` `批准` `撤销` `移除` `接入`。
- 状态值用短词：`在线` `离线` `启动中` `停止中` `就绪` `未就绪` `直连` `中继` `待审批` `已撤销` `—`；驱动管理用 `未安装` `已下载` `已安装未启用` `已启用` `需更新` `等待管理员授权` `已取消`；加载中用 `读取中` / `加载中…`。
- 禁止：`支持…` `您可以…` `请注意…` `当前页面…` `本页用于…` `数据来自…` `覆盖优先级是…` `经…保护` `如果…请…`（除操作确认与格式约束）。
- 禁止解释型正文：解释「页面 / 面板 / 抽屉展示什么」「为何不展示什么」「数据来自哪个技术来源」「现在改为查询哪个后端 / 日志源」的句子一律删掉。新增开关、面板、抽屉时默认不附行内说明，规则与原因写进文档；界面上只留名称、状态与生效值。
- 说明写进文档：覆盖优先级、凭据存储、手势与快捷键都不进界面；界面只留状态、来源与生效值（例：能力权限表的 `来源` / `生效` 列）。

## 7. Android 对齐

Android 主控端与 Web 共用 [`tokens.json`](../host/poca-console/design/tokens.json)（Bento 2.0）与同一套状态语义；`PocaTokens` 镜像颜色 / 圆角 / 间距 / 字号（含 `glass` 与 `color.overlay` 旧浮层语义），`PocaUi` 提供卡片、状态点、标签、分段控件、开关、进度条与液态玻璃近似。玻璃的 `blur 40px / saturate 200% / brightness 0.82` 与暗色外发丝边是 `glass` 分组的规范值：Android 没有 `backdrop-filter`，用暗底衬（约 26% 黑）+ 更高不透明度的白描边 + 文字投影近似同一效果，`stream-toolbox.html` 的设计稿给出目标观感。串流工具箱抽屉的主菜单只保留状态与开关：触控板 / 虚拟键位 / 视角移动（含陀螺仪）的灵敏度（触控板 0–100、视角与陀螺仪 1–100 连续滑块）与键位方案在同一个 Dialog 内切到二级「参数」页，标题行「‹ 返回」回到主菜单，不叠加第二个 Dialog。

- 触控目标：面板页 ≥44dp（按钮 / 输入 / 分段 / 开关行 44dp，列表行 48dp）；串流工具箱的玻璃浮层按设计稿用紧凑尺寸（dock 项 52dp、抽屉内开关行 44dp）。
- 玻璃只用于 Android 主控端串流工具箱中悬浮在视频上的浮层；Web 控制台与面板页一律用不透明 `surface.card`，本次不新增任何 Web 玻璃实现。
- `AccountActivity`：登录页（hero + 登录卡）与设备列表按 `design/bento/client-login.html` 手机 A/B 重实现；登录页不含直连/中继状态卡，测试服务与公网 IPv4 作为登录卡内次要动作。登录卡在「登录」下方带「记住密码 / 自动登录」两个开关行，不写行内说明：自动登录依赖记住密码（打开一个会连带打开另一个），密码用 AndroidKeyStore 加密存 `poca_account`，Android 6.0 以下开关置灰；「退出」清掉保存的密码，会话过期时若开着自动登录则静默重登一次。
- `AdminPanelActivity`：服务管理按 Bento 卡片 + 列表行重实现，保留全部管理 API 与确认流程。
- `SessionToolbar`：串流工具箱三态（玻璃圆钮 / 底部 Dock / 右侧抽屉）按 `design/bento/stream-toolbox.html` 重实现，保留全部会话内动作。
- `StreamSettings` 仍是上游 moonlight 的 Preference 界面，只通过 `PocaTheme` 对齐主题色与文字色，不替换设置契约（分辨率、码率、HDR、输入模式等仍由上游界面与 `PreferenceConfiguration` 管理）。
- 会话内虚拟键位 / 触控板 / 游戏内状态条保持 `color.overlay` 的深色玻璃语义（Bento 设计未覆盖），不随面板换色。

## 8. 界面截图

1440×900，演示数据源（`?demo=session` / `?demo=idle`，与真实 API 同一套渲染）：

| 概览 | 会话 | 显示 |
|---|---|---|
| ![概览](images/console/console-overview.png) | ![会话](images/console/console-session.png) | ![显示](images/console/console-display.png) |

显示模式的三种状态（真实 dry-run 守护，非 demo）：离线选中虚拟为「待启动」、上线后虚拟屏成为主屏、在线切隐私前的确认条。

| 待启动 · 虚拟 | 在线 · 虚拟 | 在线 · 隐私确认 |
|---|---|---|
| ![待启动](images/console/console-display-pending.png) | ![虚拟](images/console/console-display-virtual.png) | ![隐私](images/console/console-display-privacy.png) |

| 网络 | 日志 | 设置 |
|---|---|---|
| ![网络](images/console/console-network.png) | ![日志](images/console/console-logs.png) | ![设置](images/console/console-settings.png) |

设置页的账号生命周期（真实 dry-run 守护，空状态目录）：

| 未登记 · 登录即登记 | 已登记 · 只读身份 |
|---|---|
| ![未登记](images/console/console-settings-unenrolled.png) | ![已登记](images/console/console-settings-enrolled.png) |

虚拟屏驱动管理（真实 dry-run 守护 + `POST /api/driver/simulate` 切换状态，与真实 API 同一套渲染；状态短词、数据块、下载源、确认条与进度见 [host-console-driver.md](host-console-driver.md)）：

| 未安装 · 下载并安装 | 已启用 · 禁用/重新下载 | 安装确认条 |
|---|---|---|
| ![未安装](images/console/console-driver-not-installed.png) | ![已启用](images/console/console-driver-installed.png) | ![安装确认](images/console/console-driver-confirm-install.png) |

设置页的虚拟屏驱动下载源（`http/https` 前缀校验与保存）：

| 设置页 · 驱动下载源 |
|---|
| ![驱动下载源](images/console/console-driver-settings-source.png) |

服务管理页（登录卡 / 用户 / 设备待审批 / 能力权限三态）：演示数据源（`?demo=idle&admin=login#/admin` 与 `?demo=idle#/admin`），走查脚本 `web/scripts/admin-ui.mjs` 将截图输出到指定目录（缺省系统临时目录，本地 QA 产物，不进入版本库）；页面能力与边界见 [host-console-server-admin.md](host-console-server-admin.md)。

## 9. 托盘（Windows 通知区）

被控端控制台以 Edge 应用窗口出现，关掉窗口不等于退出。托盘提供窗口之外的三个入口：重新打开主界面、在不切窗口的情况下看状态、以及真正退出（下线被控端）。

- **形态**：`System.Windows.Forms.NotifyIcon` + 原生 `ContextMenuStrip`。不画自绘浮层：通知区属于操作系统，原生菜单的键盘、DPI、屏幕阅读器与多显示器行为由 Windows 保证；视觉令牌用于图标的形状与状态色，不用于菜单皮肤。
- **图标**：品牌方标 `assets/branding/windows/poca-tray-32.png`（源图绿色主形与橙色箭头，透明底，由 `tools/generate-icons.py` 从源图矢量生成，不改配色、不加底色），右下角小圆点表示整体状态。32×32 位图在运行时由 GDI+ 叠加白环与状态点并缓存，图标文件缺失时退化为纯色圆角块。
- **状态色**（来自 `tokens.json` 的 signal 与 water）：绿 `signal.ok`＝在线；琥珀 `signal.warn`＝服务不可达、在线但代理不可用、或会话走中继；青 `water.4`＝启动中/停止中；红 `signal.danger`＝错误；灰 `signal.idle`＝离线或守护未连接。与 Web 组件状态色同一套语义。
- **左键**：打开主界面。已有窗口时激活并前置，不重复开窗；没有窗口时用独立 profile 起 Edge 应用窗口。左键与双击同义（重复触发只会激活）。
- **右键菜单**（自上而下）：
  1. `打开主界面`（加粗，唯一主动作）。
  2. `状态速览` 子菜单：六行只读数据，标签补齐到三个汉字宽、值不带解释文案——`被控端`、`设备　`、`会话　`、`服务端`、`虚拟屏`、`控制台`；末尾「刷新状态」用于立即重读，不等 2s 轮询。没有会话时写 `无会话`（在线）或 `—`（离线）；`--dry-run` 时控制台行追加「模拟」。
  3. `退出程序`。
- **悬停提示**：一行 ≤63 字符，`PocaRemote · <阶段> · 会话 #<id> · <路径> · <延迟>ms`，按可用字段裁剪；它是最快的速览，不承载操作。
- **退出确认**：只在有后果时出现——会话中写「退出将断开当前会话，并让被控端下线。」；在线无会话写「退出将让被控端下线，并关闭主界面。」；其余写关闭守护、托盘与主界面。默认按钮为「否」。
- **生命周期**：托盘由 `start-console.ps1` 启动，随守护存活；关闭窗口不退出。守护失联约 8s 后，托盘关闭窗口并退出；「退出程序」请求 `POST /api/console/quit`，由 daemon 优雅下线 Sunshine/账号代理，再关闭窗口。
- **边界**：菜单外观跟随 Windows/WinForms（不是自绘的品牌皮肤）；高 DPI、多显示器与通知区折叠未单独验收；托盘不是安全边界，只经 `127.0.0.1` 读取状态并触发与网页相同的动作端点。
