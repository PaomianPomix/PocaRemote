# poca-console web

PocaRemote Windows 被控端控制台的 SPA（Vite + React 19 + Tailwind v4 + Iconoir）。构建产物 `dist/` 由 [`../daemon`](../daemon) 在 `127.0.0.1:47800` 直接托管；生产环境不需要单独的静态服务器。

## 开发

```powershell
pnpm install
pnpm dev          # http://127.0.0.1:5173，/api 代理到 127.0.0.1:47800
```

同时开一个控制守护：

```powershell
cd ..\daemon; node main.mjs --dev --dry-run
```

- `?demo=idle|online|session`：离线演示数据源（仅显式带参数时启用，见 `src/lib/demo.ts`）。
- 服务管理页支持演示：`?demo=idle&admin=login#/admin` 看登录卡；其它 `?demo=` 组合以 `demo-admin` 已登录进入管理页。
- 不带 `?demo` 时只读守护的 `/api/state`，守护不可用则顶栏显示「未连接」。

## 构建与检查

```powershell
pnpm build                                  # tsc -b + vite build
node scripts/audit.mjs "http://127.0.0.1:5173/?demo=session#/overview"   # 布局/溢出/圆角/字号审计
node scripts/audit-all.mjs "http://127.0.0.1:5173"                       # 8 路由 × 2 视口：溢出/圆角/胶囊/解释型文案
node scripts/shot.mjs "http://127.0.0.1:5173" "$env:TEMP\poca-shots"    # 各路由截图（默认走 Edge）
node scripts/admin-ui.mjs "http://127.0.0.1:47931" "$env:TEMP\poca-admin-shots"  # 服务管理页走查（登录卡/六页签/三态）
node scripts/logs-repeat.mjs "http://127.0.0.1:47800"                   # 日志折叠重复（用固定 /api/logs 响应驱动）
```

`audit-all.mjs` 断言 `pills=0` / `copy=0`（禁止胶囊圆角与解释型文案），命中即退出码 1；`AUDIT_COPY_REVIEW=1` 会额外打印超过 26 字的长正文供人工判断。

`scripts/*.mjs` 仅开发用；截图与审计产物在 `scripts/.gitignore` 中被忽略。截图默认使用系统 Edge（`SHOT_BROWSER=chromium` 可切 Playwright 自带内核）。`logs-repeat.mjs` 需要守护在跑（页面外壳走真实 `/api/state`），日志响应由脚本拦截注入。

## 结构

```
src/
├─ App.tsx                 # 侧栏 + 顶栏 + 七个路由（含服务管理）
├─ index.css               # 设计令牌（@theme）：Bento 2.0 七阶水青 + 语义信号色 + 圆角 6/10/14/18
├─ lib/
│  ├─ types.ts             # 与 docs/host-console-api.md 对齐的类型
│  ├─ store.tsx            # 1s 轮询 /api/state、动作调度、demo 数据源切换
│  ├─ admin.tsx            # 服务管理会话/API（真实 daemon 代理 + demo 分支）
│  ├─ demo.ts              # 离线演示状态机（idle/online/session + 服务管理演示数据）
│  ├─ format.ts            # 时间、码率、延迟、倒计时格式化
│  ├─ logs.ts              # 日志整形：相邻重复行折叠（×N）
│  └─ router.ts            # hash 路由
├─ components/             # ui 原语 + 状态语义 + 图表 + 事件流 + 组件表
└─ pages/                  # 概览 / 会话 / 显示 / 网络 / 日志 / 设置 / Admin（服务管理）
   └─ admin/               # 用户 / 设备 / 分组 / 能力权限 / 审计 / 活跃会话面板
```

设计规范：[docs/host-console-design.md](../../../docs/host-console-design.md)。接口契约：[docs/host-console-api.md](../../../docs/host-console-api.md)。令牌唯一来源：[../design/tokens.json](../design/tokens.json)。服务端管理说明：[docs/host-console-server-admin.md](../../../docs/host-console-server-admin.md)。
