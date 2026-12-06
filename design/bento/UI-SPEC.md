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

主卡专用。纯度高于色阶同位，深端明度略降。

| 令牌 | 值 | HSL |
|---|---|---|
| `--grad-light` | `#F0F8F9` | h186 s44 l95.8 |
| `--grad-mid` | `#F4FBFC` | — |
| `--grad-dark` | `#D3E8EE` | h192 s44 l88 |

```css
.card.inverse {
  background: linear-gradient(118deg, var(--grad-light) 0%, var(--grad-mid) 44%, var(--grad-dark) 100%);
}
```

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

被控端控制台路由：概览 / 会话 / 显示 / 网络 / 日志 / 服务管理 / 设置。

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

---

## 6. 液态玻璃（仅串流工具箱）

叠在视频画面上的浮层用液态玻璃，三层结构：

```css
.glass {
  /* 1. 折射底：模糊 + 提饱和 + 斜向渐变 */
  background: linear-gradient(135deg, rgba(255,255,255,.22) 0%, rgba(255,255,255,.08) 48%, rgba(255,255,255,.14) 100%);
  backdrop-filter: blur(26px) saturate(190%);
  border: 1px solid rgba(255,255,255,.30);
  /* 2. 高光边：三向内发光 */
  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.50),
    inset 0 -1px 0 rgba(255,255,255,.10),
    inset 1px 0 0 rgba(255,255,255,.16),
    0 18px 46px rgba(0,0,0,.34);
}
/* 3. 镜面高光：左上弧形亮带 */
.glass::before {
  background: linear-gradient(160deg, rgba(255,255,255,.30) 0%, rgba(255,255,255,.04) 32%, transparent 56%);
}
```

玻璃内组件用半透明白叠层，激活态转为近实心白（`rgba(255,255,255,.88–.92)`）+ 深色文字，保证可读。

### 6.1 横屏三态

| 态 | 形态 |
|---|---|
| 收起 | 38px 玻璃圆钮，纯图标无文字，默认 `opacity .34`，hover / 拖动 .86，可拖动 |
| Dock | 底部居中玻璃条，图标 + 文字（11px），高 52px，激活态近实心白 |
| 抽屉 | 右侧 348px 玻璃面板，展开时 Dock 下移淡出让位 |

Dock 分隔用 1px `rgba(255,255,255,.18)` 竖线。危险项用 `#FFB3AB`，hover 淡红底。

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

说明写进文档，不进界面。界面只留状态、来源与生效值（例：能力权限表的 `来源` / `生效` 两列）。

---

## 10. 无障碍

- 文字对比度全部 ≥ 4.5:1（见 §1.4 / §1.5）。
- 交互控件 focus-visible 有 2px 可见焦点环。
- 开关用 `role="switch"` + `aria-checked`；分段与页签用 `aria-pressed`；导航用 `aria-current="page"`。
- 纯图标按钮必须有 `aria-label`。
- 尊重 `prefers-reduced-motion`。

---

## 11. 落地注意

- 演示状态切换器（控制台右下「在线 / 启动中 / 离线 / 中继」）与 `index.html` 入口页**不属于产品 UI**，迁移时删除。
- 数据为演示数据，未接被控端 daemon 的 `127.0.0.1:47800` API。
- 现有实现为 React + Tailwind v4 + `iconoir-react`；本 spec 的令牌可直接映射为 Tailwind `@theme` 变量，图标精灵可替换为 `iconoir-react` 同名组件。
- Android 主控端（`AccountActivity` / `SessionToolbar` / `AdminPanelActivity`）先对齐颜色与状态语义，再逐步替换控件圆角与栅格。
