# 品牌与图标资产

本目录是 PocaRemote 的**唯一**图标来源：源图 + 可复现的派生资源。三个端（Windows 被控端、Android 主控端、服务端管理面板）与文档用同一套图形，不允许各端各画一份。

## 来源与约束

| 项 | 说明 |
|---|---|
| 源图 | [`source/poca-mark.png`](source/poca-mark.png)（1280×1280，白底，绿色主形 + 橙色箭头） |
| 配色 | 绿 `#82cb6e`、橙 `#ff7850`、白 `#ffffff`，均取自源图；不新增品牌色 |
| 图形 | 直接描摹源图轮廓（`tools/generate-icons.py` 逐像素追踪 + 化简），不改形状、不改配色、**不加底色或背板** |
| 例外 | 只有 Android 传统启动图标、iOS `apple-touch-icon`、PWA `maskable` 这类必须铺满方块的场景才铺源图白底 |

需要改图形时改源图 PNG，再跑生成器；不要手工编辑派生文件，`--check` 会把它们判为过期。

## 生成

```powershell
python tools\generate-icons.py           # 重新生成全部派生资源
python tools\generate-icons.py --check   # CI：派生资源与源图不一致时退出码 1
```

生成器做的事：按源图三色调分类 → 边界图追踪闭合环（保留内部镂空）→ RDP 化简（保持弧线平滑）→ 输出 SVG 路径，并用同一组多边形做超采样栅格化（偶数奇偶填充，透明边缘不产生黑边），因此 SVG 与 PNG/ICO 的几何完全一致。

## 产出的文件

| 路径 | 用途 |
|---|---|
| `poca-mark.svg` | 透明底矢量方标（README、文档、任意需要矢量处） |
| `poca-icon.svg` / `poca-icon-white.svg` / `poca-icon-maskable.svg` | 512² 图标：透明 / 白底圆角 / 白底满幅（maskable） |
| `windows/poca.ico` | Windows 多尺寸 ICO（16–256），用于 `sunshine.exe`、安装包与快捷方式 |
| `windows/poca-tray-32.png` | 通知区托盘位图（运行时由 `tray.ps1` 叠加状态点） |
| `windows/poca-256.png` | 安装包/商店素材 |
| `web/favicon.svg`、`favicon.ico`、`icon-16…512.png`、`icon-maskable-512.png` | 控制台 Web 与 PWA |
| `android/mipmap-<density>/ic_launcher*.png` | Android 启动图标（经补丁进入 `moonlight-android`） |

## 落到各端的副本

生成器会同时写入这些**消费端副本**，避免运行时再去猜路径：

- `host/poca-console/web/public/`：`favicon.svg`、`favicon.ico`、`brand-icon.svg`、`brand-mark.svg`、`icon-16/32/180/192/512.png`、`icon-maskable-512.png`（构建时进 `web/dist`，控制台页面与 PWA 直接使用）
- `host/poca-console/brand/poca-tray-32.png`：托盘在运行时加载
- `server/internal/panel/static/favicon.svg`：管理面板内嵌资源（`//go:embed static`）

Windows 可执行文件的图标不走副本：`tools/sunshine_build_win.py` 在配置 CMake 时传
`-DSUNSHINE_ICON_PATH=<repo>/assets/branding/windows/poca.ico`，由 Sunshine 的资源脚本编译进
`sunshine.exe`；安装包与快捷方式用同一枚 ICO。
