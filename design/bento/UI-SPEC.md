# PocaRemote · Bento UI Spec

适用范围：`design/bento/` 下的四个 demo 页面。
唯一令牌来源：`design/bento/tokens.css`。
本文只写规范与判据，不写实现教程。

---

## 0. 四条不可妥协

1. **UI 即功能。** 状态、层级、归属、关系由结构 / 颜色 / 形状 / 动效表达。能把一个状态做成一个形状，就不要写成一句话。
2. **没有解释型文案。** 不出现「这里展示…」「数据来自…」「本面板用于…」「覆盖优先级是…」。标题就是名字，值是数据，空值是 `—`，空态是一条虚线。唯一允许的说明是**操作后果**，且只在触发动作处出现。
3. **面积即层级。** 主状态用唯一一张主卡承载，其余按 span 分配视觉权重。不靠字号堆叠制造层级。
4. **一屏一个主动作。** 离线时是「上线」，在线时是「下线」；其余降级为次要按钮或行内操作。

---

## 1. 色彩

### 1.1 画布与容器

沿用项目 `host/poca-console/design/tokens.json` 原版 surface / line，未做偏移。

| 令牌 | 值 | 用途 |
|---|---|---|
| `--canvas` | `#F0FAFC` | 页面底色 |
| `--card` | `#FFFFFF` | 内容容器 |
| `--subtle` | `#F7FBFD` | 卡片内次级区块、表格 hover |
| `--sunken` | `#E8F3F7` | 分段控件槽、表头、进度槽、代码块 |
| `--hairline` | `#DEEBF1` | 1px 分隔线、卡片内边 |
| `--line2` | `#C4DEE7` | 次要按钮描边、滚动条 |

### 1.2 主题色阶（七阶）

色相 / 饱和 / 明度微量偏移渐变：浅端偏青绿、深端偏青蓝。

| 令牌 | 值 | HSL | 典型用途 |
|---|---|---|---|
| `--water-0` | `#F3F8F9` | h184 s30 l96.5 | 极浅底 |
| `--water-1` | `#E0EEF0` | h187 s34 l91 | 轨道、选区底 |
| `--water-2` | `#C0DCE2` | h190 s37 l82 | 图表次序列 |
| `--water-3` | `#98C5D2` | h193 s39 l71 | 图表主序列、阶段轨 |
| `--water-4` | `#6CA6BC` | h196 s37 l58 | 开关开启态、进度条、busy 状态点 |
| `--water-5` | `#4C819A` | h199 s34 l45 | 图表次序列、玻璃内激活 |
| `--water-6` | `#3A5B6E` | h202 s31 l33 | 选中文字、强调标题 |

**文字用主题色**：`--accent #3E6D84`（过 AA），`--accent-soft #41738B`。
`--water-3` 及更浅阶**不得作白字底**（对比不足）；主按钮用 `--accent`。

### 1.3 渐变卡

主卡专用。三段同属青绿 → 青蓝色相族，浅端纯度更高、深端明显压暗，靠面积 + 渐变 + 左侧状态条建立层级。

| 令牌 | 值 | HSL |
|---|---|---|
| `--grad-light` | `#BEF7F7` | h180 s78 l85.7 |
| `--grad-mid` | `#75D8E8` | h188 s71 l68.4 |
| `--grad-dark` | `#5AC3E0` | h193 s68 l61.6 |

```css
.card.inverse {
  background: linear-gradient(118deg, var(--grad-light) 0%, var(--grad-mid) 44%, var(--grad-dark) 100%);
}
```

**渐变卡专用深色文字。** 深端 `#5AC3E0` 上全局 `--dim` / `--muted`（12–13px）只有 2.8 / 2.4:1，掉出 AA；30px `--water-6` 为 3.6:1（大字过 3:1）。只在该卡作用域内换用同色系更深的两档，全局四级文字与其他卡片不受影响：

| 令牌 | 值 | 深端 `#5AC3E0` 对比度 | 用途 |
|---|---|---|---|
| `--grad-ink` | `#203137` | 6.6:1 | 卡内正文与数值（替代 `--ink`） |
| `--grad-dim` | `#2B434C` | 5.1:1 | 卡内 12–13px 次要与弱化文字（替代 `--dim` / `--muted`） |

**禁止整块深色卡。** 主卡不用 `background: var(--inverse)`，靠面积 + 渐变 + 左侧状态条建立层级。

### 1.4 文字四级

| 令牌 | 值 | 对 canvas 对比度 | 用途 |
|---|---|---|---|
| `--ink` | `#203137` | 12.7 | 标题、数值、强调 |
| `--body` | `#495D65` | 6.5 | 正文 |
| `--dim` | `#576970` | 5.4 | 次级文字、卡片标题 |
| `--muted` | `#63757E` | 4.5 | 弱化文字、脚注、单位 |

全部过 WCAG AA（4.5:1）。`--muted` 已是下限，不得再浅。

### 1.5 语义信号

| 语义 | 前景 | 底色 | 用途 |
|---|---|---|---|
| ok | `#2B7365` | `#E6F2EE` | 在线、就绪、直连、正常 |
| warn | `#7C561D` | `#F8F0DF` | 中继、降级、票据将过期、待审批 |
| danger | `#993833` | `#F9EAE8` | 错误、不可用、断开、已撤销 |
| info | `#3E6D84` | `#E7F0F3` | 提示、选中、busy |
| idle | `#73848C` | `#EEF4F6` | 未启动、离线、无对象 |

信号色只用这五个，不自造。`busy` 归入 info 底 + `--water-4` 点。

### 1.6 数据序列

`--s1 #98C5D2`（主）、`--s2 #4C819A`（次）、`--s3 #C08D3C`、`--s4 #3D8F7C`。
网格 `--grid #E8F1F5`，阈值线 `--threshold #993833`。

### 1.7 未收进令牌的字面量

以下色值直接写在组件样式里，尚未提升为令牌。落地时若需主题化，优先补进 `:root`。

| 色值 | 位置 | 用途 |
|---|---|---|
| `#0F2A33` | `.term` | 日志终端底色 |
| `#7CC6D4` | `.term .lv-info` | 终端 info 级别 |
| `#E0B25E` | `.term .lv-warn` | 终端 warn 级别 |
| `#E08A80` | `.term .lv-err` | 终端 err 级别 |
| `#D3E3E8` | `.switch` 关闭态 | 开关轨道关闭色 |
| `#FFB3AB` | `.dock-btn.danger` | Dock 危险项文字（玻璃上） |
| `#142329` | `.preview` | 被控端画面预览窗底色 |
| `#1D3239` `#122126` `#1B2F37` `#3D6470` `#44707E` | `.preview .scene` | 预览窗场景渐变（演示用，非产品 UI） |
| `#2B4A55` | 玻璃激活态文字 | 近实心白上的深色文字（与 `#2F6F86` 图标色成对） |
| `#0B1418` | 会话视频底 | 串流画布底色（仅会话帧） |

---

## 2. 圆角与间距

### 2.1 圆角

| 令牌 | 值 | 用途 |
|---|---|---|
| `--r-chip` | 6px | 状态标签、探针原文块 |
| `--r-control` | 10px | 按钮、输入、分段控件、列表行 |
| `--r-card` | 14px | 卡片 |
| `--r-panel` | 18px | 抽屉、浮层 |

`border-radius: 50%` 只留给状态点、开关轨道 / 滑块、收起态圆钮。
**不使用胶囊按钮与胶囊标签。**

> 与项目原规范（3/6/8/10，上限 10）的偏离：Bento 的格律感需要更大圆角，取 14 为卡片圆角，仍未进入 24–32 的玩具感区间。若需严格守原规范，改 `--r-card` 一个值。

### 2.2 间距

4 / 8 / 12 / 16 / 20 / 24 / 32（`--sp-1` … `--sp-8`）。

- Bento 网格 gap 统一 `--sp-4`（16px）。**不使用 margin 参与网格间距。**
- 卡片内边距 `--sp-5`（20px）；窄屏降为 `--sp-4`。
- 卡片内元素纵向 gap `--sp-3`（12px）。

---

## 3. 排版

字体栈：`Inter / Segoe UI Variable Text / Segoe UI / Microsoft YaHei UI / PingFang SC`；等宽 `Cascadia Mono / JetBrains Mono / Consolas`。
**所有数值一律 `tabular-nums`**（`.num` / `.mono`）。

| 级别 | 字号 | 字重 | 用途 |
|---|---|---|---|
| display | 30px | 600 | 主卡状态词（34px 仅用于被控端主状态） |
| title | 20px | 600 | 会话号、票据倒计时 |
| heading | 15px | 600 | 卡片内小标题、状态短词 |
| body | 13px | 400 | 默认正文 |
| small | 13px | 400 | 行内文字 |
| caption | 12px | 400/500 | 卡片标题、标签、脚注 |
| tiny | 11px | 400 | 图表轴标签、时间戳 |
| mono-data | 12–13px | 500 | 等宽数据、端口、PID、路径证据 |

行高：正文 1.5，标题 1.1–1.4。

---

## 4. 布局

### 4.1 Bento 网格

```css
.bento {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  grid-auto-rows: minmax(92px, auto);
  gap: var(--sp-4);
  align-content: start;
}
```

- 12 列，行高取**内容最小高度**而非固定值，避免裁切。
- span 工具类：`.c1`–`.c9`、`.c12`（列），`.r2`、`.r3`（行）。
- **每行 span 之和必须是 12 的倍数**，否则右侧会空列。
- 需要与外层行对齐的子网格用 `subgrid`。

### 4.2 外壳

| 区域 | 尺寸 |
|---|---|
| 侧栏 | 208px |
| 顶栏 | 52px |
| 内容区左右内边距 | 24px |

### 4.3 响应式

窄屏**重排而非等比缩小**。

| 宽度 | 列数 | 规则 |
|---|---|---|
| ≥ 1181px | 12 | 桌面原布局 |
| ≤ 1180px | 6 | `.c3/.c4/.c5 → span 3`；`.c6`–`.c12 → span 6`；侧栏 176px |
| ≤ 720px | 2 | 全部 `span 2`；侧栏转横向滚动条；拓扑转纵向；卡片内边距降到 16px |

`.r2` / `.r3` 在 720px 下失效（`grid-row: auto`），由内容撑高。

### 4.4 页面清单

| 页面 | 文件 | 视口 |
|---|---|---|
| 入口 | `index.html` | 桌面 |
| 被控端控制台 | `host-console.html` | 桌面 1440×900，7 路由 |
| 主控端登录 + 控制台 | `client-login.html` | 3 个手机 392×852 + 桌面预览 |
| 串流工具箱 | `stream-toolbox.html` | 横屏手机 852×392，3 态 |
| 主控端平板 | `pad-client.html` | 横屏平板 1280×800（登录 / 设备 / 会话 / 管理 / 账号）+ 竖屏平板 820×1120 |
| 串流设置（Bento 统一） | `stream-settings.html` | 横屏平板 1280×800（8 分类）+ 手机 392×852 回退 |

被控端控制台路由：概览 / 会话 / 显示 / 网络 / 日志 / 服务管理 / 设置。
主控端平板路由：设备 / 串流设置 / 会话 / 管理 / 账号。

### 4.5 平板（pad）

平板沿用 §4.2 的外壳尺寸（侧栏 208px、顶栏 52px、内容区左右内边距 24px），不新造一套外壳。差别只有三处：

1. **触控尺寸档 `.touch`。** 平板与手机帧加 `.touch` 作用域：开关行 / 选择行 / 选项 44px、分段选项 36px、按钮 40px（`.sm` 36px、`.icon` 40×40）、输入 44px、表格行 48px。Web 控制台与桌面预览不加 `.touch`，尺寸不变。
2. **竖屏重排而非缩放。** 竖屏平板保留侧栏，bento 走 §4.3 的 6 列规则（`c3/c4/c5 → span 3`，`c6`–`c12 → span 6`，`r2/r3` 失效）。demo 帧是定宽容器，用 `.pad.portrait` 作用域显式套同一套规则，不靠视口媒体查询。
3. **登录页横屏两栏。** 左栏品牌（hero 宽度仍取容器 0.618）+ 直连 / 中继两张凹陷卡；右栏固定 440px 放登录卡、次要动作与状态条。竖屏与手机回到单列。
4. **rail 品牌图标用项目图标。** rail 左上角直接使用项目彩色品牌图标（与 Web 控制台 `public/brand-icon.svg` 同源，28×28、8px 圆角，彩色不做 tint），旁边仍是 `PocaRemote / 主控端` 文本；不再用 `grid` 线性图标 + 深色底方块占位。Android 侧资产为 `res/drawable/poca_brand_icon.xml`（同一 SVG 路径的 VectorDrawable）。

> **落地边界（Android 主控端，本版确认）：**
> - 登录页只做到登录卡片：左栏仅品牌 hero，**不实现** demo 的直连 / 中继两张凹陷卡（沿用用户此前对登录页范围的裁决）。竖屏平板为单列居中、手机为原单列。
> - 平板路由的「会话」不是主壳页面：主壳 rail 只放 设备 / 串流设置 / 管理 / 账号；「会话」由真实视频上的玻璃浮层（`SessionToolbar`，§6）承载。
> - Android 触控目标统一按 ≥44dp 落地；上表 36/40 的视觉尺寸可保留，但命中区不再低于 44dp（`.touch` 的 Web 视觉值不改变）。

平板断点（落地时的资源限定符）：

| 宽度 | 形态 |
|---|---|
| ≥ 900dp 横屏 | rail + 顶栏 + 12 列；设置页为三栏（rail + 分类 subnav + 内容） |
| 600–899dp（竖屏平板） | rail 保留 + 6 列；设置页 subnav 转为顶部横向 chips |
| < 600dp（手机） | 单列卡片 + 底部动作条；设置页用横向滚动 chips |

**必要文本不截断。** 平板上拓扑节点、设备名、设置项名称允许换行，不使用 `text-overflow: ellipsis`（`min-height` 而非 `height`）。仅路径、探针原文这类证据型等宽文本保留省略。

### 4.6 设置页三栏

`.settings` = 应用 rail + `.side.sub`（分类 subnav，184px）+ `.pane`（内容区）。subnav 复用 `.nav`，`aria-current="page"` 表达当前分类，右侧 `.badge` 写该分类项数。分类切换只换内容区，不新开页面、不叠层。


---

## 5. 组件

### 5.1 卡片

`.card` — 白底、`--r-card`、`--shadow-card`、内边距 20px、纵向 flex、gap 12px。

| 变体 | 说明 |
|---|---|
| `.card.inverse` | 主卡。主题色渐变底（见 §1.3），唯一的主状态载体 |
| `.card.sunken` | `--subtle` 底、无阴影，次级信息 |
| `.card[data-tone]` | 左侧 3px 内嵌状态条，上下各留 18px |

结构：`.card-head`（标题 + `.spacer` + 右侧动作）→ 内容 → `.card-foot`（`margin-top: auto` 贴底）。

### 5.2 状态表达

**状态点** `.dot` — 6px 圆点 + 语义色。`.dot.live` 加 1.6s 呼吸透明度。
**状态条** — 卡片 3px 内嵌竖条 / 表格行首 `inset 2px` 竖条，颜色同状态点。
**状态短词** `.tag` — 高 20px、`--r-chip`、语义底色 + 语义前景。**不用胶囊。**

状态切换只用颜色、透明度、≤2px 位移与宽度变化。

### 5.3 按钮

| 变体 | 高度 | 样式 |
|---|---|---|
| `.btn` | 32px | 白底 + `inset 0 0 0 1px --line2` |
| `.btn.primary` | 32px | `--accent` 实心，白字 |
| `.btn.danger` | 32px | danger 描边，hover 才实心 |
| `.btn.ghost` | 32px | 无底，hover `--sunken` |
| `.btn.sm` | 28px | 12px 字号 |
| `.btn.lg` | 40px | 14px 字号 |
| `.btn.icon` | 28×28 | 仅图标 |

交互：`hover` 换底色；`active` `translateY(1px)`；`focus-visible` 2px `--water-4` 外环 + 2px 偏移；`disabled` 0.45 透明度。

### 5.4 分段控件 `.seg`

`--sunken` 槽 + 3px 内边距 + 2px gap；选项高 28px、圆角 7px。
选中态：白底 + `--water-6` 文字 + 500 字重 + 轻阴影。
`.seg.full` 撑满容器，选项等宽。**不是胶囊。**

### 5.5 开关 `.switch`

36×20 轨道，圆角 10px；滑块 14px。开启 `--water-4`，关闭 `#D3E3E8`。滑块位移 16px，180ms。
配 `.switch-row`：左名称（flex:1）+ 右开关，最小高 32px。

### 5.6 数据块 `.metric`

标签（12px `--dim`）→ 数值（26px 600 `tabular-nums`，单位 13px `--dim`）→ 脚注（12px `--muted`）。
`.metric-card` 内 `justify-content: space-between`。

### 5.7 表格 `.tbl`

表头 12px `--muted`；行高 42px；`border-top: 1px --hairline`；hover `--subtle`。
行首状态条用 `data-tone`。末列右对齐。

### 5.8 输入 `.field` / `.input`

高 36px、`--r-control`、`--subtle` 底、`inset 0 0 0 1px --hairline`。
focus：白底 + `inset 0 0 0 1px --water-4` + `0 0 0 3px rgba(152,197,210,.26)`。
`readonly` 用 `--dim` 文字。

### 5.9 拓扑 `.topo`

节点 `.node`（`--subtle` 底，`.on` 为 `--info-bg`）+ 连线 `.link`。
连线 `data-state`：`direct` 实线 ok 色 / `relay` 虚线 warn 色 / `idle` 灰。
≤720px 转纵向，连线转为竖线。

### 5.10 阶段轨 `.phases`

四段（离线 / 启动 / 在线 / 停止），每段 3px 轨道 + 12px 名称。
`data-state`：`done` 填 ok 色 / `active` 填 `--water-4` + 1.4s 呼吸 / 空为未达。

### 5.11 图表

柱宽 ≤ 8px、圆角 2px、基线 1px `--grid`；主序列 `--s1`，hover `--s2`。
阈值用 1px 虚线 `--threshold`。空态是一条 1px 虚线基线，不写字。
`.spark` 迷你走势：高 22px，柱宽 1.5px。

### 5.12 空态 `.empty`

一条虚线（`linear-gradient` 重复）+ 可选一个动作按钮。**不写解释句。**

### 5.13 确认条 `.confirm`

warn 或 danger 底 + 语义前景 + 一句**操作后果** + 取消 / 确认。
例：「将断开当前会话」「虚拟显示器将从桌面移除」。入场 `rise` 动效。

### 5.14 日志终端 `.term`

深色 `#0F2A33` 面板，等宽 12px，行高 1.7。级别着色：info `#7CC6D4` / warn `#E0B25E` / err `#E08A80`。
折叠重复：相邻完全相同的行合并为一条并标 `× N`。

### 5.15 进度 / 倒计时 `.bar`

高 3px、圆角 2px、`--sunken` 槽。`.warn` / `.danger` / `.ok` 语义变体。
`.indeterminate` 用 34% 宽滑块循环。倒计时用等宽数字 + 底部 2px 条：<120s 转 warn，<60s 转 danger。

### 5.16 骨架 `.skel`

`--sunken` → `--subtle` → `--sunken` 横向 shimmer，1.6s 循环。

### 5.17 选择行 `.opt`

长列表（>5 项）用选择行，不用分段控件：名称（flex:1）+ 当前值（13px `--body`，tabular-nums）+ 进入箭头，整行即动作，最小高 40px（`.touch` 44px）。`aria-expanded` 表达展开态，`aria-disabled` 走不可用态。

### 5.18 选项列表 `.optlist`

选择行展开后的**内联列表**，不弹窗：`repeat(auto-fill, minmax(152px, 1fr))`，选项最小高 40px（`.touch` 44px），`--subtle` 底 + `inset 0 0 0 1px --hairline`。选中态 `--info-bg` + `--water-6` 文字 + `inset 0 0 0 1px --water-3` + 右侧对勾（`.ck`，未选 `opacity: 0`）。列表过长时用 `+N` 按钮折叠披露，不做横向滚动。

### 5.19 滑块行 `.slider-row`

`.head`（名称 + 等宽数值，数值用 `--mono` tabular-nums，单位 13px `--dim`）→ `.slider` → `.scale`（两端极值，11px `--muted`）。轨道 4px、圆角 2px、进展色 `--water-4`、槽 `--sunken`（用 `--p` 变量画渐变）；拇指 16px 白底 + `0 0 0 1px --line2`，hover 描边转 `--water-4`；控件高 32px，`.touch` 下 44px。`aria-label` 写可读值（「视频码率 20 Mbps」），拖动中即时写回。

### 5.20 依赖组 `.dep`

前置项关闭时的子项组：**缩进 12px + 左侧 1px `--hairline` 连接线**表达归属，`data-off="true"` 时整组 0.45 透明度且不可命中。**不写「需先开启 X」这类说明句**——归属由结构表达，规则写进文档。

### 5.21 不可用态 `.is-off`

设备能力不支持（HDR、画中画、USB 驱动）或跨分类前置项未开启（90 / 120 帧需解锁帧数）时，只降透明度与命中，**并配一个状态短词标签**（`不支持` / `未解锁` / `已解锁` / `实验性`），不靠颜色单独表达。分段与选项的禁用项用 `aria-disabled="true"`。

### 5.22 设置页容器

`.settings`（三栏 flex，gap 16px）+ `.side.sub`（184px，sticky）+ `.pane`（flex:1，min-width:0）。分类 subnav 复用 `.nav` / `.nav-group` / `.badge`。

### 5.23 触控端尺寸档 `.touch`

见 §4.5。`.touch` 只放大尺寸，不改颜色、圆角与状态语义。


---

## 6. 液态玻璃（仅 Android 串流工具箱）

玻璃只存在于 Android 主控端的「串流工具箱」——叠在横屏视频画面上的浮层。Web 控制台与所有不透明面板都没有玻璃，不允许新增。

叠在视频画面上的浮层用液态玻璃，三层结构：

```css
.glass {
  /* 1. 折射底：模糊 + 提饱和 + 压暗 + 斜向渐变 */
  background: linear-gradient(135deg, rgba(255,255,255,.26) 0%, rgba(255,255,255,.12) 48%, rgba(255,255,255,.18) 100%);
  backdrop-filter: blur(40px) saturate(200%) brightness(0.82);
  border: 1px solid rgba(255,255,255,.52);
  /* 2. 高光边：三向内发光 + 纯白底下的暗色外发丝边 + 投影 */
  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.62),
    inset 0 -1px 0 rgba(255,255,255,.10),
    inset 1px 0 0 rgba(255,255,255,.16),
    0 0 0 1px rgba(6,14,18,.12),
    0 22px 52px rgba(0,0,0,.42),
    0 2px 8px rgba(0,0,0,.18);
  /* 3. 玻璃上的白色文字 */
  text-shadow: 0 1px 2px rgba(6,14,18,.38);
}
/* 镜面高光：左上弧形亮带 */
.glass::before {
  background: linear-gradient(160deg, rgba(255,255,255,.30) 0%, rgba(255,255,255,.04) 32%, transparent 56%);
}
```

**为什么加 `brightness(0.82)` 与暗色发丝边。** 玻璃叠在纯白画面上时，白底 + 白字 + 白描边会一起消失：`blur` 只打散背景，不改变背景亮度，纯白仍是纯白。`brightness(0.82)` 先把透过玻璃的画面压暗到约 82%，白字才重新有对比；`0 0 0 1px rgba(6,14,18,.12)` 是纯白 / 浅色背景下的暗色外发丝边，把玻璃边界从画面里勾出来。白色描边同时提到 `.52`、内高光提到 `.62`，让玻璃在暗背景上也不塌。两条缺一，纯白视频上就只剩一片白。

**Android 近似。** `PocaUi` 不用真正的 `backdrop-filter`，用同一套语义凑出等价效果：玻璃下面垫一层暗底衬（约 18% 黑，对应 `brightness(0.82)` 的压暗量）压暗画面，叠更高不透明度的白描边 + 内高光，再给玻璃上的文字加投影——「白字可读、边界可辨」与 CSS 版一致。

`text-shadow` 只服务玻璃上的白色文字。`<button>` 不继承 `text-shadow`，玻璃内的文字按钮要显式 `text-shadow: inherit`；激活态转近实心白后是深色文字，那些项再置 `text-shadow: none`，否则深字会带一圈暗晕。

玻璃内组件用半透明白叠层，激活态转为近实心白（`rgba(255,255,255,.88–.92)`）+ 深色文字，保证可读。

### 6.1 横屏三态

| 态 | 形态 |
|---|---|
| 收起 | 38px 玻璃圆钮，纯图标无文字，默认 `opacity .52`，hover / 拖动 `.86`，可拖动 |
| Dock | 底部居中玻璃条，图标 + 文字（11px），高 52px，激活态近实心白 |
| 抽屉 | 右侧 348px 玻璃面板，展开时 Dock 下移淡出让位 |

平板（pad）尺寸档：收起圆钮 44px、Dock 条目 72×56（文字 11.5px、Dock 高 70px）、抽屉 400px、圆角 26px；抽屉展开时收起态圆钮隐藏，关闭后恢复。

收起圆钮默认停靠**左侧**（left 16/20、top 180/300），可拖动并吸附安全区。

Dock 分隔用 1px `rgba(255,255,255,.18)` 竖线。危险项用 `#FFB3AB`，hover 淡红底。

**Dock 项数降级说明（Android 落地）**：设计 demo 的 8 项里「截图」「结束」在基线 `SessionToolbar.Actions` 中没有任何对应会话能力，本轮**不实现、不造假的动作**（demo-only，待补对应能力后再加）；「分隔线」不计为独立项，仅随 Dock 项数/分组出现（当前 6 项不插入）。Android 实现保持 6 项：触控板 / 键鼠直通 / 键盘 / 静音 / 性能 / 更多。

### 6.2 二级菜单（参数）

抽屉首页 = 主菜单，只保留状态、开关与入口；触控板 / 虚拟键位 / 视角移动（含陀螺仪）的灵敏度与方案动作在**同一个 Dialog 内**切到「参数」页，主菜单不复制这些控件。入口是主菜单内「参数」卡的一行按钮（`参数 · 灵敏度与方案`），位于屏幕卡之前，Dock 底栏不变。

参数页分组（沿用 `.gcard` 玻璃卡）：

| 分组 | 内容 |
|---|---|
| 触控板 | 线性灵敏度滑块 0–100（默认 50）+ 指针居中 / 复位位置 + 触控板状态、原生触摸状态 |
| 虚拟键位 | 编辑键位 / 方案 + 虚拟键位状态 |
| 视角移动 | 线性灵敏度滑块 1–100（默认 50）+ 按住鼠标键四选一（无/左/右/中）+ **陀螺仪灵敏度滑块 1–100（默认 50）** + 视角状态；说明行「视角灵敏度同时用于虚拟键位拖动转视角」「倾斜手机转视角，可与全屏滑动同时使用」 |

- 滑块规范：轨道高 4px、随行高 ≥44px；槽取玻璃轨道 18% 白、已填充段取 `water.2`（深色视频上可见，
  不再用深青 `water.4/accent`），拇指纯白；
  右侧等宽数值（tabular-nums）实时显示「50%」，拖动中即时写回；`aria-label` 写可读值
  「触控板灵敏度 50%」。
- 灵敏度是连续值（触控板 0–100、视角 1–100），不再用三档 chip；旧三档（慢 / 标准 / 快）只作为
  迁移来源折算为 20 / 50 / 80，不参与手势计算。
- 返回：参数页标题左侧「‹ 返回」回到主菜单（标题「会话工具」↔「参数」），不新开第二个 Dialog、
  不叠层；右上「×」始终关闭整个抽屉。
- **开关不用文字。** 抽屉内所有开关都是「语义图标底片 + 名称 + 玻璃开关」行，开关状态由形状 /
  颜色 / 动效表达（见 §6.3）；文字只保留名称与不可用短词标签，不写「· 开 / · 关」。读屏状态
  写进 `contentDescription` / `stateDescription`，不靠可见文字补。
- **陀螺仪**：主菜单「视角移动」卡内新增开关行「陀螺仪」（默认关；无陀螺仪的设备整行 0.36
  不可用 + 短词标签）。开启后倾斜手机走「视角移动」同一条相对鼠标链路，与全屏滑动可同时
  生效；两者同时开启时状态行只写「滑动与倾斜转视角」一个值，不叠第二条状态行。参数页的
  陀螺仪灵敏度与视角灵敏度相互独立。

### 6.3 状态表达（工具箱重做，取代 demo 的「开/关」文字）

原则：状态与关系优先用**结构**（分组、层级、顺序）、**颜色**（语义 tone / 水色深浅）、**形状**
（图标底片、玻璃开关、近实心白只给单选面）表达；**可见文字里不再出现「· 开 / · 关」、独立的
开/关状态字，也不再用「·」拼接任何复合状态/规格文案**。开关的启用/禁用**不加左侧亮条、不做
状态切换动效**（点按反馈涟漪与抽屉/Dock/换页等非状态动效不受影响）。
`stream-toolbox.html` 里 `.gtile .s` 的「开/关」是旧表达，已被本节取代（demo 未同步处以本节为准）。

1. **开关行的两级冗余编码**
   - 图标底片（状态主载体）：关 = `GLASS_TILE` 14% 白底 + 1dp 22% 白描边 + `GLASS_TEXT` 图标；
     开 = `WATER_5 #4C819A` 实底 + 纯白图标；**状态切换直接换色，不做过渡动画**。
   - 玻璃开关（affordance / 冗余）：手机 36×20 轨道、14dp 滑块、行程 16dp；平板 44×24、16dp、
     18dp。关 = 18% 白轨道 + 1dp 22% 白描边 + 80% 白滑块；开 = `WATER_4 #6CA6BC` 轨道 + 纯白
     滑块；**切换时滑块直接跳变，不做位移动画**。整行 44/48dp 才是命中目标，开关不单独抢点击。
   - **不做行首状态条**，也不为开态额外加行底亮条；开关态只由「图标底片 + 玻璃开关 + 名称
     字重」表达，避免在行左侧重复堆状态信号。
   - 名称：开 92% 白 + 500 字重，关 80% 白；开关态不把名称翻成深色（玻璃深底上白字才可读）。
   - **近实心白（`GLASS_ACTIVE_FILL` 90% 白 + `GLASS_ACTIVE_INK` 深字）只用于单选面**：Dock
     激活项、互斥分段 / 单选 chip、实心主按钮；**不**用于可同时开启的多个开关，否则多个白块
     叠成「白墙」，层级消失。
2. **状态行 = 单一有效值，不是开关复述（`.gstat`）**
   - 28dp 高 / 圆角 10 / 玻璃内再压 10% 暗衬（浅色语义文字在深色与纯白两种视频上都立住）；6dp 语义点 + 12sp 同色文字。玻璃深底上的语义前景：
     OK `#8FE3CB`、WARN `#F2C878`、DANGER `#FFB3AB`、INFO `#B9E4EC`、IDLE 52% 白；
     点外 1dp 20% 白光圈（纯白画面勾边）。
   - **只写一个有效值/链路**（如 `相对指针`、`全屏滑动转视角`、`拖动锁定`）；**不再写
     `默认触控 · 原生触摸`、`默认方案 · 15 键`、`键盘 1 · 鼠标 1` 这类「A · B」复合状态行**，
     这类行直接删除（信息由开关、卡头值或入口表达）。关态 / 无信息时整行隐藏（同时清空文字，
     避免读屏幽灵节点）。
   - 复合值必须保留时用换行或中文逗号，不用「·」。
   - 外部来源文案若带「开/关」字面量，写入前统一改写（已开启→已启用、关闭→停用、
     ` · 开/关` 去尾、残留单字替换），并**去掉所有「·」分隔**（换成换行或「，」），保证可见
     文案零开/关字且零「·」。
3. **不可用 / 未连接**：整行 alpha 0.36 + 阻断命中 + 行尾短词标签（`不可用` / `未连接` /
   `未授权`），不只靠颜色；开关停在关位；读屏描述「名称，不可用」。
4. **动效**：抽屉入场 240ms `translateX(100% + 24dp)` + alpha；Dock 入场 240ms `translateY`
   + alpha，抽屉打开时下移淡出让位；主菜单 ↔ 参数页 180ms 淡入 + 12dp 横向位移（同一 Dialog，
   出页立即 GONE）；按压 scale 0.975–0.985 / 120ms；呼吸 1.6s 只给实时数据点（`.dot.live`）。
   **开关态切换不做动画**（图标底片/轨道/滑块/行底直接落终态）。系统动画缩放为 0 时全部直接落终态。
5. **无障碍补偿**（删掉可见文字状态后必须仍被朗读）：开关行是单个可聚焦节点，
   `contentDescription =「名称，已开启/已关闭/不可用」`，API 30+ 另写 `stateDescription`，
   `AccessibilityDelegate` 声明 `className=android.widget.Switch` + `checkable/checked/enabled`
   （沿用 `PocaUi.PocaSwitch` 模式）；纯图标按钮必须有 `contentDescription`；装饰图标不参与
   无障碍；只有动作中的短句用 live region，每秒指标刷新不 announce。
6. **尺寸档**：一份 `Metrics`（`smallestScreenWidthDp ≥ 600`）驱动同一布局代码——手机
   38 / 52 / 348 / 圆角 24 / 行 44；平板 44 / 70 / 400 / 圆角 26 / 行 48，Dock 条目最小 72×56。

---

## 7. 动效

| 令牌 | 值 | 用途 |
|---|---|---|
| `--ease` | `cubic-bezier(.2,.7,.3,1)` | 全局缓动 |
| `--t-fast` | 120ms | 交互反馈（hover / active） |
| `--t-base` | 180ms | 常规状态切换 |
| `--t-slow` | 240ms | 面板展开、进度变化 |

**入场** `.rise` — 透明度 0→1 + `translateY(6px)`→0，240ms。错峰 `.d1`–`.d4` = 40 / 80 / 120 / 160ms。
**呼吸** — 状态点 1.6s、阶段轨 active 1.4s，透明度 1 ↔ 0.32。
**禁用** — 不做弹跳、不做缩放超过 0.92 的按压、不做位移 > 6px 的入场。

`@media (prefers-reduced-motion: reduce)` 下所有动画与过渡降到 1ms。

---

## 8. 图标

`icons.js` 内联 SVG 精灵，69 个图标。24×24 网格，`stroke-width: 1.6`，圆头圆角，`fill: none`，颜色用 `currentColor`。
视觉对齐项目已用的 `iconoir-react`，不引入新依赖。

用法：`<svg class="ic"><use href="#i-sliders"/></svg>`。尺寸档：`.ic` 16px / `.ic.sm` 14px / `.ic.lg` 20px。

---

## 9. 文案规则

**名词**用产品域词：`被控端` `主控` `会话` `虚拟屏` `隐私屏` `中继` `直连` `票据` `上行` `延迟` `路径` `探针`。
**动作**用动词短语：`上线` `下线` `切换` `探测` `复制` `断开` `保存` `批准` `撤销` `移除` `接入`。
**状态值**用短词：`在线` `离线` `启动中` `停止中` `就绪` `未就绪` `直连` `中继` `待审批` `已撤销` `—`。
**驱动状态**：`未安装` `已下载` `已安装未启用` `已启用` `需更新` `等待管理员授权` `已取消`。
**加载中**：`读取中` / `加载中…`。

**禁止**：`支持…` `您可以…` `请注意…` `当前页面…` `本页用于…` `数据来自…` `覆盖优先级是…` `经…保护` `如果…请…`。
（例外：操作确认与格式约束，如「需以 http:// 或 https:// 开头」。）

**禁止解释型正文**：解释「页面 / 面板 / 抽屉展示什么」「为何不展示什么」「数据来自哪个技术来源」「现在改为查询哪个后端 / 日志源」的句子一律删掉。新增开关、面板、抽屉时默认不附行内说明，规则与原因写进文档。

说明写进文档，不进界面。界面只留状态、来源与生效值（例：能力权限表的 `来源` / `生效` 两列）。

### 9.1 设置项文案

- **标题是名词短语**：`视频分辨率` `帧率` `码率` `摇杆死区` `显示屏幕控制按钮`。动词只出现在动作上（`重置屏幕按钮布局`）。
- **不保留 Moonlight 的 summary。** 原生 Preference 的 `android:summary` 多为解释型（「高分辨率提升图像清晰度…」「如果启用，则将触控屏作为触控板使用」），统一删除；规则与原因写进本文件，不进界面。
- **只保留操作后果**，且只在触发动作处：原生分辨率确认条「将以 2560×1600 串流，设备或网络不足时可能卡顿」、重置布局确认条「屏幕按钮将恢复默认大小与位置」、退出登录「退出将清除已保存的密码」。
- **状态词补充**：`未解锁` `已解锁` `不支持` `实验性` `自动保存` `跟随系统` `已保存凭据`。
- **数值一律带单位**：`20 Mbps` `7 %` `90 %` `60 fps`；空值写 `—`。
- **不用「·」拼接复合状态/规格。** 状态与关系用结构表达（独立字段、换行、色点、形状、开关），
  不用中点把多个状态串成一句；确需并列时用换行或中文逗号「，」。数值规格用空格 + 单位，
  如 `1080p 60fps`、`1280×720 220dpi`、`在线，v1.0.0`。rail 身份、crumb、卡头 caption、
  表格/审计行、探针文本同样适用（2026-12-07 UI 审计后生效）。


---

## 10. 无障碍

- 文字对比度全部 ≥ 4.5:1（见 §1.4 / §1.5）；大字号（≥24px 或 ≥18.66px 粗体）≥ 3:1。渐变主卡按 §1.3 使用专用深色文字，深端 `#5AC3E0` 上 12–13px 文字不低于 5.1:1。
- 交互控件 focus-visible 有 2px 可见焦点环。
- 开关用 `role="switch"` + `aria-checked`；分段与页签用 `aria-pressed`；导航用 `aria-current="page"`。
- 纯图标按钮必须有 `aria-label`。
- 尊重 `prefers-reduced-motion`。

---

## 11. 落地注意

- 演示状态切换器（控制台右下「在线 / 启动中 / 离线 / 中继」）、`pad-client.html` 的「视频画面 / 纯白画面」切换与 `index.html` 入口页**不属于产品 UI**，迁移时删除。
- 数据为演示数据，未接被控端 daemon 的 `127.0.0.1:47800` API。
- 现有实现为 React + Tailwind v4 + `iconoir-react`；本 spec 的令牌可直接映射为 Tailwind `@theme` 变量，图标精灵可替换为 `iconoir-react` 同名组件。
- Android 主控端（`AccountActivity` / `SessionToolbar` / `AdminPanelActivity`）先对齐颜色与状态语义，再逐步替换控件圆角与栅格。
- **串流设置替换路径。** `stream-settings.html` 对应 `client-android/.../preferences/StreamSettings`（`PreferenceFragment` + `res/xml/preferences.xml`）。落地时保留 `PreferenceConfiguration` 的 key 与全部运行时剔除逻辑（按设备能力删分辨率 / 帧率项、HDR 按显示能力、无触屏隐藏屏幕按钮分类、无震动隐藏震动项、无 USB host 隐藏驱动项），只替换视图层：`PreferenceCategory` → 分类 subnav，`ListPreference` → `.seg`（≤5 项）或 `.opt` + `.optlist`（长列表），`CheckBoxPreference` → `.switch-row`，`SeekBarPreference` → `.slider-row`，`android:dependency` → `.dep`。key ↔ 控件映射见 §12。
- 平板与手机共用同一套控件与令牌，差异只在容器（§4.5）；不要为平板另写一套组件。
- 新增组件（`.opt` / `.optlist` / `.slider-row` / `.dep` / `.is-off` / `.touch` / `.settings`）已进 `tokens.css`，与既有组件同源；`client-login.html` 里同名的页面级样式是历史副本，迁移时以 `tokens.css` 为准。

---

## 12. 串流设置信息架构与控件映射

8 分类 41 项，与 `res/xml/preferences.xml` 一一对应。分类顺序按使用频率：画面 / 音频 / 手柄 / 输入 / 屏幕按钮 / 被控端 / 界面 / 高级。

| 分类 | 项 | preference key | 控件 | 依赖 / 备注 |
|---|---|---|---|---|
| 画面 | 视频分辨率 | `list_resolution` | `.opt` + `.optlist` | 含运行时追加的原生 / 原生全屏项；选原生项弹确认条 |
| 画面 | 视频帧数 | `list_fps` | `.seg` | 90 / 120 需 `checkbox_unlock_fps`，未解锁时 `aria-disabled` + `未解锁` 标签 |
| 画面 | 视频码率 | `seekbar_bitrate_kbps` | `.slider-row` | 0.5–150 Mbps，步进 0.5；改分辨率 / 帧率时按默认码率重置 |
| 画面 | 视频帧速调节 | `frame_pacing` | `.seg` | 延迟 / 平衡 / 限帧 / 流畅 |
| 画面 | 将画面拉伸至全屏 | `checkbox_stretch_video` | `.switch-row` | — |
| 音频 | 环绕声设置 | `list_audio_config` | `.seg` | 立体声 / 5.1 / 7.1 |
| 音频 | 系统均衡器 | `checkbox_enable_audiofx` | `.switch-row` | — |
| 手柄 | 摇杆死区 | `seekbar_deadzone` | `.slider-row` | 0–20 % |
| 手柄 | 自动检测手柄 | `checkbox_multi_controller` | `.switch-row` | — |
| 手柄 | Xbox 360 / One 手柄驱动 | `checkbox_usb_driver` | `.switch-row` | 无 USB host 时整项移除 |
| 手柄 | 覆盖安卓手柄支持 | `checkbox_usb_bind_all` | `.switch-row`（`.dep`） | 依赖 `checkbox_usb_driver` |
| 手柄 | 通过手柄模拟鼠标 | `checkbox_mouse_emulation` | `.switch-row` | — |
| 手柄 | 使用摇杆控制鼠标移动 | `analog_scrolling` | `.seg`（`.dep`） | 依赖 `checkbox_mouse_emulation`；无 / 左摇杆 / 右摇杆 |
| 手柄 | 用设备震动模拟游戏震动 | `checkbox_vibrate_fallback` | `.switch-row` | 设备无震动时整项移除 |
| 手柄 | 模拟震动强度 | `seekbar_vibrate_fallback_strength` | `.slider-row`（`.dep`） | 依赖 `checkbox_vibrate_fallback`；0–200 % |
| 手柄 | 反转技能键 | `checkbox_flip_face_buttons` | `.switch-row` | — |
| 手柄 | 始终使用触摸板控制鼠标 | `checkbox_gamepad_touchpad_as_mouse` | `.switch-row` | — |
| 手柄 | 允许使用手柄的运动传感器 | `checkbox_gamepad_motion_sensors` | `.switch-row` | Android 12 以下移除 |
| 手柄 | 模拟手柄运动传感器 | `checkbox_gamepad_motion_fallback` | `.switch-row` | 无陀螺 / 加速度计时移除 |
| 输入 | 将触控屏作为触控板使用 | `checkbox_touchscreen_trackpad` | `.switch-row` | — |
| 输入 | 启用前进后退鼠标键 | `checkbox_mouse_nav_buttons` | `.switch-row` | — |
| 输入 | 适合远程桌面的鼠标模式 | `checkbox_absolute_mouse_mode` | `.switch-row` | Android 8 以下与 SHIELD 设备移除 |
| 屏幕按钮 | 显示屏幕控制按钮 | `checkbox_show_onscreen_controls` | `.switch-row` | 无触屏设备移除整个分类 |
| 屏幕按钮 | 启用震动 | `checkbox_vibrate_osc` | `.switch-row`（`.dep`） | 依赖 `checkbox_show_onscreen_controls` |
| 屏幕按钮 | 只显示 L3 和 R3 | `checkbox_only_show_L3R3` | `.switch-row`（`.dep`） | 同上 |
| 屏幕按钮 | 显示导航键 | `checkbox_show_guide_button` | `.switch-row`（`.dep`） | 同上 |
| 屏幕按钮 | 透明度 | `seekbar_osc_opacity` | `.slider-row`（`.dep`） | 同上；0–100 % |
| 屏幕按钮 | 重置屏幕按钮布局 | `ConfirmDeleteOscPreference` | `.opt` + `.confirm.danger` | 只写操作后果 |
| 被控端 | 优化游戏设置 | `checkbox_enable_sops` | `.switch-row` | — |
| 被控端 | 在电脑上播放声音 | `checkbox_host_audio` | `.switch-row` | — |
| 界面 | 画中画观察模式 | `checkbox_enable_pip` | `.switch-row` | Android 8 以下 / 无 PiP 能力 / Fire OS 移除 |
| 界面 | 语言 | `list_languages` | `.opt` + `.optlist` | 26 项，超出部分用 `+N` 披露；切换语言后重启主控页 |
| 界面 | 使用小图标 | `checkbox_small_icon_mode` | `.switch-row` | — |
| 高级 | 解锁所有可用帧数 | `checkbox_unlock_fps` | `.switch-row` | 开启后 90 / 120 帧可选；变更后重载设置页 |
| 高级 | 允许降低刷新率 | `checkbox_reduce_refresh_rate` | `.switch-row` | — |
| 高级 | 禁用错误提示 | `checkbox_disable_warnings` | `.switch-row` | — |
| 高级 | 编解码器 | `video_format` | `.seg` | 自动 / AV1 / HEVC / H.264 |
| 高级 | 启用 HDR | `checkbox_enable_hdr` | `.switch-row` + `不支持` | 显示不支持 HDR10 或 Android 7 以下时走 `.is-off` |
| 高级 | 强制完全动态范围 | `checkbox_full_range` | `.switch-row` + `实验性` | — |
| 高级 | 启用性能信息 | `checkbox_enable_perf_overlay` | `.switch-row` | — |
| 高级 | 串流完毕显示延迟信息 | `checkbox_enable_post_stream_toast` | `.switch-row` | — |

**分类内卡片分组**（每行 span 之和为 12）：画面 = 分辨率 / 帧率（c7）+ 码率 / 帧速 / 拉伸（c5）；音频 = 环绕声（c6）+ 音效（c6）；手柄 = 摇杆与驱动 / 鼠标模拟 / 震动 / 按键与传感器（各 c6）；输入 = 触控（c6）+ 远程桌面（c6）；屏幕按钮 = 控制按钮（c7）+ 布局（c5）；被控端 = 游戏（c6）+ 声音（c6）；界面 = 语言（c7）+ 显示（c5）；高级 = 帧率与提示（c6）+ 编码（c6）+ 信息（c12）。

