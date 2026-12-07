# 第三方组件与上游声明

本文档列出 PocaRemote 及其发布物中涉及的上游项目、修改方式、第三方组件与许可证信息。首次整理：2026-12-01。本项目不发布预编译二进制，本仓库只包含源代码、增量补丁与构建脚本。

## 一、本项目自身授权

- **PocaRemote 自有代码**（`server/`、`cli/`、`common/p2p/`、`host/pocahost-agent/`、`host/poca-console/`、`deploy/`、`tools/`、`docs/` 等）：**GPL-3.0-or-later**，版权归 PocaRemote 贡献者所有。许可证全文见根目录 [`LICENSE`](LICENSE)。
- **上游派生部分**（`host/` 下的 Sunshine 修改、`common/` 下的 moonlight-common-c 修改、`client-android/` 下的 moonlight-android 修改）：沿用各自上游许可证（见第二节）。其中 Sunshine 上游明确声明为 **GPL-3.0-only**，因此上游派生代码不可单方面升级到更新版本的 GPL；**本项目整体对外分发按 GPL-3.0（第 3 版）提供**，"or later" 仅适用于本项目自有的原始代码。
- 仓库中不存在 `host/Sunshine`、`common/moonlight-common-c`、`client-android/moonlight-android` 的完整源码树：上游检出目录被 `.gitignore` 排除，对外只发布增量补丁（见第三节）。

## 二、上游 fork 与修改

| 本项目目录 | 上游仓库 | 上游基线（commit / 版本） | 上游许可证 | 本项目修改内容 | 对应补丁 |
|---|---|---|---|---|---|
| `host/` | [LizardByte/Sunshine](https://github.com/LizardByte/Sunshine) | `00a29943a3a38b4c8f0e6c35806d12111b142cd0`（tag `v2026.1120.12055`，2026-11-19） | GPL-3.0-only（上游 `CMakeLists.txt` 的 `PROJECT_LICENSE`、`package.json`、`pyproject.toml` 均为 GPL-3.0-only；附 GPLv3 全文与 `NOTICE`） | 会话能力门控、账号主机、显示选择、虚拟屏/隐私屏、编码器探测、UDP 日志节流、HDR→SDR 映射、会话内画质热切、本机音频保留、受保护服务与 Winlogon 安全桌面 | `poca-patches/0001`、`0005`、`0013`、`0015`、`0017`、`0018`、`0026`、`0028`、`0030`、`0040`、`0056` |
| `common/` | [moonlight-stream/moonlight-common-c](https://github.com/moonlight-stream/moonlight-common-c) | `94c65fd364d17b223f00a8763c9a5d94a66cb8dd`（2026-11-13） | GPL-3.0（`LICENSE.txt` 为 GPLv3 全文，另含 GPL-3.0 §7 的"应用商店分发"附加许可） | 会话内画质参数结果回调 | `poca-patches/0031` |
| `client-android/` | [moonlight-stream/moonlight-android](https://github.com/moonlight-stream/moonlight-android) | `b48494cb96bff23d8886c4775cc4f39a1075495d`（tag `v12.2`，2026-09-12） | GPL-3.0（`LICENSE.txt` 为 GPLv3 全文） | 账号登录、设备列表、原生管理面板、直连 P2P、会话工具栏与键盘、输入直通、虚拟鼠标、触控板模式、Windows 原生触摸、画质热切、会话虚拟键位映射（行走摇杆、全屏视角移动、陀螺仪瞄准、鼠标键拖动转视角）、UI 规范、Bento UI 重实现、登录记住密码/自动登录、串流工具箱玻璃可读性、工具栏参数二级菜单与线性灵敏度、平板主控端、串流设置页无障碍修复、启动图标 | `poca-patches/0002`–`0004`、`0006`–`0012`、`0014`、`0016`、`0019`–`0025`、`0027`、`0029`、`0032`–`0039`、`0041`–`0055`、`0057`、`0058` |

说明：

- 本项目对上游的修改以增量补丁（`poca-patches/*.patch`，共 58 个）形式提供，修改发生时间自 2026-11-20 起（见 `poca-patches/0001` 的补丁头日期及本仓库提交记录）。补丁文件是"修改"的显著标注；每个补丁只包含相对上游基线 commit 的差异。补丁链的上游仓库、基线 commit 与补丁清单以 [`tools/upstream-pins.json`](tools/upstream-pins.json) 为准。
- 品牌图标（`assets/branding/`）是本项目自制资产，不从上游继承；Android 启动图标通过 `poca-patches/0039` 替换上游默认图标。
- 上游的版权声明与许可证全文仍归各自上游项目所有，见对应上游仓库的 `LICENSE` / `LICENSE.txt` / `NOTICE`（Sunshine 的 `NOTICE` 含 Valve 商标声明；moonlight-common-c 的附加许可原文在其 `LICENSE.txt` 末尾）。
- 构建 Android 端时使用的 moonlight-common-c 副本位于上游仓库 `app/src/main/jni/moonlight-core/` 下，同步方式见 `tools/sync-common-c.ps1`。

## 三、对应源码的获取方式（GPL-3.0 §6）

本仓库不包含上游 fork 源码树，只发布补丁；重建任一上游派生组件的方式为：

1. `git clone` 第二节表格中的上游仓库；
2. `git checkout` 表格中列出的上游基线 commit；
3. 按 `tools/verify-patch-chain.ps1` 中记录的链顺序应用 `poca-patches/*.patch`（`-Chain sunshine|common|android` 分别校验三条链）；
4. 按 `tools/` 下的构建脚本构建（Sunshine：`tools/sunshine_build_*.py`；Android：`tools/build-android-*.py|ps1`；通用构建还需本仓库的 `common/p2p` 与 `tools/build-android-p2p.py`）。

本仓库当前不随附任何预编译二进制（不含 APK、EXE、DLL、预编译库等）；CI 的 `Build Three Ends` 工作流会把三端构建产物作为**工作流产物**上传，不进入仓库，因此仓库本身不触发 GPL-3.0 对目标代码的"对应源码"提供义务。若在 Release 中分发这些二进制，将按 GPL-3.0 §6 同时提供对应源码：上游基线 commit + 本仓库补丁 + 构建脚本（或等价的网络获取方式，如发布对应的 fork 源码仓库/源码包）。

## 四、运行期下载的第三方组件（不随本项目分发）

下列组件由被控端控制台在用户机器上按需从上游官方 Release 下载并校验，本项目不捆绑、不再分发其二进制：

| 组件 | 上游项目 | 版本 | 许可证 | 分发方式 |
|---|---|---|---|---|
| 虚拟显示驱动 MttVDD | [VirtualDrivers/Virtual-Display-Driver](https://github.com/VirtualDrivers/Virtual-Display-Driver) | 25.7.23（Driver.Only 包） | MIT | 运行期从上游 GitHub Release 下载，SHA-256 + Authenticode 校验（见 `host/poca-console/daemon/driver-manifest.json`） |
| nefcon 安装工具 | [nefarius/nefcon](https://github.com/nefarius/nefcon) | 1.14.0 | MIT | 同上 |

### 随 Windows 安装包分发的运行时

| 组件 | 上游项目 | 版本 | 许可证 | 说明 |
|---|---|---|---|---|
| Node.js（`runtime\node.exe`） | [nodejs/node](https://github.com/nodejs/node) | 24.23.0 | MIT（附第三方组件声明） | 控制台守护与托盘的内嵌运行时。构建时从 nodejs.org 官方分发下载并按 `tools/node-runtime.json` 的 SHA-256 校验；包内随附 `runtime\LICENSE-node.txt`。不需要时可用 `-NoNodeRuntime` 产出依赖系统 Node 的包 |

## 五、构建期工具（不随本仓库分发）

开发机构建 Sunshine 时曾使用以下第三方工具/产物；它们**不在本仓库的发布范围内**，构建方需自行获取并遵守其许可证：

- **7-Zip 25.01**（`tools/full7z/`、`tools/extra/`、`tools/7z-extra.7z`、`tools/7zip-inst.exe`、`tools/7zr.exe`）：LGPL-2.1-or-later 为主，`7z.dll` 部分代码含 **unRAR license restriction**，另有 BSD 3-clause/2-clause 代码；分发二进制需复现其 License.txt 中的许可信息。本项目不分发 7-Zip，unRAR 限制不适用于本项目。
- **jadx 1.5.2**（`tools/jadx/`）：Apache-2.0。
- **预编译 FFmpeg**（`tools/Linux-x86_64-ffmpeg.tar.gz`，构建串 `946fcce`，libavutil 61.1.102）：该预编译包内含 x264/x265 等 GPL 组件，FFmpeg 的许可证取决于构建配置（LGPL 或 GPL），且原包未随附许可证文件；本项目不分发该预编译包，构建方需自行确认许可证。
- **上游 Sunshine 源码快照**（`tools/sunshine-src-00a2994.tar.gz`）：仅用于构建缓存，属于上游 GPL-3.0-only 源码；本项目不再分发。

## 六、依赖许可证清单与复核方式

- **Go 依赖**（`server/go.mod`、`cli/pocactl/go.mod`、`cli/pocatun/go.mod`、`host/pocahost-agent/go.mod`、`common/p2p/go.mod`，加 `go.sum`）：共 40 个 required 模块。本地 module cache 已核对的许可证为 MIT、BSD-3-Clause、Apache-2.0、MPL-2.0（`hashicorp/golang-lru/v2`，MPL-2.0 与 GPL-3.0 兼容），**未发现** AGPL / GPL / SSPL / BSL / Commons-Clause / unRAR 依赖。
- **Node 依赖**（`host/poca-console/web/package.json` + `pnpm-lock.yaml`，锁文件 236 条条目）：本地可读的 63 个包核对为 MIT、Apache-2.0、ISC、BSD-3-Clause、MPL-2.0（`lightningcss`）、0BSD、BlueOak-1.0.0，**未发现**不兼容许可证。前端为构建期依赖，构建产物不随仓库分发。其中 `iconoir-react` 7.12.2（MIT）的图标路径数据派生为 Android 端 `app/src/main/res/drawable/ic_poca_*.xml`（仅 24×24 路径几何，无运行时代码；另 7 个图标为 `design/bento/icons.js` 自有 path），随 APK 分发时按 MIT 许可证保留版权与许可声明（版权归 Iconoir 贡献者，https://github.com/iconoir-icons/iconoir）。
- **控制台守护进程**（`host/poca-console/daemon/`）：无 npm 依赖，仅使用 Node.js 内置模块。
- **Android 客户端**（按上游 `app/build.gradle` 的 Gradle 依赖，仅在将来发布 APK 时需随附声明）：BouncyCastle（Bouncy Castle Licence）、jcodec（FreeBSD）、okhttp / jmdns（Apache-2.0）、`desugar_jdk_libs`（GPL-2.0 + Classpath Exception）、`com.github.cgutman:ShieldControllerExtensions`（**需复核**）；junit（EPL-1.0）与 robolectric（MIT）仅测试期使用。本轮不发布 APK。
- 复核方式：提交前由维护者依据锁文件与本地模块缓存人工核对；本仓库暂无 CI 自动许可证扫描，新增依赖须在 PR 中人工确认。

## 七、无担保声明

本项目按 GPL-3.0 第 15、16 条"按现状"提供，不附带任何明示或默示的担保，包括但不限于适销性、特定用途适用性与不侵权的担保。使用本项目造成的任何直接或间接损失由使用者自行承担。

## 八、声明更新与联系方式

第三方组件或上游基线变更时更新本文档。问题与更正请通过本仓库 Issue / Pull Request 联系维护者（PocaRemote Maintainers）。
