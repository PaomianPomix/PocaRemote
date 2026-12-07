# 贡献与开发指南

本文件是 PocaRemote 的**开发方案**：仓库边界、环境、构建、补丁工作流、测试与提交规范。
发布流程见 [docs/release-process.md](docs/release-process.md)，架构见 [docs/architecture.md](docs/architecture.md)。

---

## 1. 先理解仓库边界

PocaRemote 不把三个上游 fork 的完整源码树放进仓库，只放**增量补丁**。这是刻意的：

| 仓库里有什么 | 说明 |
|---|---|
| `server/`、`cli/`、`common/p2p/`、`host/pocahost-agent/`、`host/poca-console/`、`deploy/`、`tools/`、`docs/` | 本项目自有代码与文档 |
| `poca-patches/*.patch` | 对上游的**全部**修改；上游基线 commit 见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) |
| 上游 checkout（`host/Sunshine/`、`common/moonlight-common-c/`、`client-android/moonlight-android/`） | **不发行**，由 `.gitignore` 排除；本地自备 |

因此：

- 修上游行为**不要**直接改 fork 目录然后提交——它不会被发布。正确做法是改 fork 目录、生成/更新 `poca-patches/` 补丁，见 §5。
- 内部材料（逆向分析、决策记录、实测证据、构建环境笔记、待发布截图原图等）放在本地被忽略的目录里，**不进公开树**。仓库不记录这类目录名，`.gitignore` 已统一排除。
- 不要把构建产物（APK/EXE/DLL/.zip/.tar.gz/.db/密钥）、第三方二进制发行版提交上来。

## 2. 环境要求

被控端在 Windows 上，主开发/验收环境也是 Windows 10/11。

| 组件 | 要求 | 用途 |
|---|---|---|
| Git | 任意较新版本 | 全仓库；行尾由 `.gitattributes` 统一为 LF |
| Go | **1.24+** | `server/`、`cli/*`、`common/p2p/`、`host/pocahost-agent/` |
| Node.js | **22 LTS 或更高** | 控制台 Web（Vite 8 + React 19）与 daemon |
| pnpm | 以 `host/poca-console/web/pnpm-lock.yaml` 为准 | 控制台 Web 依赖 |
| Python | **3.11+** | 构建/打包/校验脚本（`tools/`） |
| PowerShell | **7+**（`pwsh`） | 脚本与自检；控制台启动器兼容 Windows PowerShell 5.1 |
| Android SDK + NDK | NDK **29.0.14206865**；SDK 组件由脚本下载 | 构建 Android 主控端 |
| MSYS2/UCRT64 或 WSL2（Ubuntu） | 二选一 | 构建 Sunshine 被控端 |

以下重物**不入库、按需下载或用脚本生成**：Android SDK/NDK、Go 预置工具链、预编译 FFmpeg、Sunshine 源码包、上游 fork 检出。

## 3. 最快上手：只做控制台

```powershell
cd host\poca-console
.\start-console.ps1 -DryRun       # 构建前端 → 起本地守护（127.0.0.1:47800）→ 打开窗口，使用模拟状态
```

- `-NoWindow` / `-NoTray` / `-Stop` / `-Port` 等参数见脚本头部注释。
- Web 单独开发：`pnpm -C host\poca-console\web dev`（Vite），daemon 用 `--dev` 允许 5173 跨域。
- 控制台本地 API 契约见 [docs/host-console-api.md](docs/host-console-api.md)，设计规范见 [docs/host-console-design.md](docs/host-console-design.md)。

## 4. 从零构建各组件

### 4.1 Go 组件

```powershell
# 服务端
cd server;            go build -o pocad ./cmd/pocad
# 管理 CLI / 打洞隧道原型
cd cli\pocactl;       go build ./...
cd cli\pocatun;       go build ./...
# 被控端账号代理
cd host\pocahost-agent; go build ./...
# 账号直连传输库（含 JNI 桥）
cd common\p2p;        go build ./...
```

### 4.2 Android 主控端

```powershell
git clone <moonlight-android 上游> client-android\moonlight-android
git -C client-android\moonlight-android checkout <THIRD-PARTY-NOTICES 中的基线 commit>
# 按 §5 顺序应用 poca-patches 的 android 链
pwsh tools\download_sdk_robust.ps1          # 下载 SDK/NDK 组件（首次）
pwsh tools\android_sdk_setup_build.ps1      # 组装 SDK 布局并构建 APK
```

账号直连用的四个 JNI 传输库由 `tools/build-android-p2p.py --ndk <NDK 路径> --out <输出目录>` 单独构建；补丁链工具链改动后用 `tools/build-android-toolbar.ps1` 重新出包。

**APK 必须签名**：`release` 构建类型没有签名配置，`assembleNonRootRelease` 产出的是未签名 APK；Android 7+ 安装时会报 `PackageInfo is null`（系统无法解析包信息）。签名统一用 `tools/sign-android-apk.ps1`（zipalign + apksigner v1/v2/v3 + 校验）：

```powershell
$env:ANDROID_KEYSTORE          = "$env:LOCALAPPDATA\PocaRemote\keys\pocaremote-release.p12"
$env:ANDROID_KEYSTORE_PASSWORD = '<keystore 口令>'
$env:ANDROID_KEY_PASSWORD      = '<私钥口令>'
pwsh tools\sign-android-apk.ps1 -Apk <未签名 APK> -Out <输出 APK>   # -BuildTools 可指定 build-tools 目录
```

- CI 从仓库 Secrets 取密钥（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_PASSWORD`、`ANDROID_KEY_ALIAS`），在 `Build Three Ends` 的 Android 任务里解出临时密钥库后调用同一脚本；未配置密钥时只产出未签名 APK 并给出 warning。
- 密钥库与口令**不进仓库、不进提交、不贴日志**（脚本用 `--ks-pass env:` / `--key-pass env:` 传递，口令不出现在命令行）。密钥库需离线备份：丢失后已安装用户只能卸载重装。
- 发布说明写明签名证书的 SHA-256 指纹；同一发布线的后续版本必须用同一把密钥库，否则无法覆盖升级。

### 4.3 Windows 被控端（Sunshine）

```powershell
git clone <Sunshine 上游> host\Sunshine
git -C host\Sunshine checkout <THIRD-PARTY-NOTICES 中的基线 commit>
# 按 §5 应用 sunshine 链
git -C host\Sunshine submodule update --init --recursive
python tools\sunshine_build_win.py --step probe     # MSYS2/UCRT64 路线
# 或：python tools\sunshine_build_wsl.py --step probe  # WSL2 路线
```

构建脚本会从上游 `build-deps` 获取预编译 FFmpeg；离线环境可用 `POCA_FFMPEG_TAR` / `POCA_SUNSHINE_SRC_TAR` 指向本地归档。实际步骤以脚本 `--help` 与脚本头部注释为准。

### 4.4 Windows 被控端封包

`tools/build-host-package.ps1` 把**已构建**的组件组装成可分发封包，逐项自检后产出便携 zip 与 NSIS 安装包：

```powershell
# 先构建 Sunshine（本机 MSYS2 路线）与控制台
python tools\sunshine_build_win.py --step all
# 再组装：脚本会顺手构建 Go 代理与控制台前端，并从 nodejs.org 取回校验过的 Node 运行时
pwsh tools\build-host-package.ps1 -BuildAgent -BuildConsole
# 产物：dist\host\PocaRemote-Host-<version>.zip、PocaRemote-Host-<version>-Setup.exe、SHA256SUMS.txt
```

- 输入约定：`host\Sunshine\cmake-build-win64\{sunshine.exe,assets\**}`、`host\poca-console\web\dist`、`host\pocahost-agent\pocahost-agent.exe`；缺关键项脚本直接报错，不会产出半成品。Sunshine 若动态链接 MSYS2 运行时（objdump 解析导入表），脚本会把对应 DLL 一并放进封包。
- 安装包是**按用户安装**（`%LOCALAPPDATA%\Programs\PocaRemote`，HKCU 注册表，无需管理员），安装包与快捷方式都用 `assets\branding\windows\poca.ico`。
- 控制台自带 Node 运行时（版本与 SHA-256 固定在 `tools/node-runtime.json`），安装后不依赖用户机器上的 Node.js；`-NoNodeRuntime` 可产出依赖系统 Node 的包。
- NSIS 脚本在 `deploy/nsis/pocaremote-host.nsi`；没有 NSIS 的机器可用 `-SkipInstaller` 只出 zip（`makensis` 在 MSYS2 的 `ucrt64\bin` 里就有）。
- 图形、图标与版本号的唯一来源是 `assets/branding/source/poca-mark.png` 与根目录 `VERSION`；改完品牌资源先跑 `python tools\generate-icons.py`。

### 4.5 从基线重建上游组件

`tools/upstream-pins.json` 记录三条补丁链的上游仓库、基线 commit 与补丁清单，`tools/apply-patch-chain.py` 按它重放：

```powershell
git init host\Sunshine
git -C host\Sunshine remote add origin https://github.com/LizardByte/Sunshine.git
git -C host\Sunshine fetch --depth 1 origin 00a29943a3a38b4c8f0e6c35806d12111b142cd0
git -C host\Sunshine checkout FETCH_HEAD
git -C host\Sunshine submodule update --init --recursive --depth 1
python tools\apply-patch-chain.py --chain sunshine --repo host\Sunshine   # --check 只校验不落盘
```

Windows 上检出后是 CRLF 时，脚本会把文本文件归一为 LF 再应用补丁（与 `verify-patch-chain.ps1` 的做法一致）。CI 的 `Build Three Ends` 工作流用的就是这一步。

## 5. 补丁工作流（最重要）

所有对上游的修改都以补丁形式存在，按链顺序应用：

| 链 | 目标仓库 | 补丁 | 校验命令 |
|---|---|---|---|
| android | moonlight-android | `0002–0004`、`0006–0012`、`0014`、`0016`、`0019–0025`、`0027`、`0029`、`0032–0039`、`0041–0055`、`0057`、`0058` | `pwsh tools/verify-patch-chain.ps1 -Chain android` |
| sunshine | Sunshine | `0001`、`0005`、`0013`、`0015`、`0017`、`0018`、`0026`、`0028`、`0030`、`0040`、`0056` | `-Chain sunshine` |
| common | moonlight-common-c | `0031` | `-Chain common` |

**Do**：

1. 在本地 fork checkout 里直接改代码并验证（构建/跑通）。
2. `git -C <fork> diff > poca-patches/NNNN-<范围>-<主题>.patch`（编号取当前最大号 +1，不要重排旧编号）。
3. 确认补丁能干净应用：`git apply --check -p1 <patch>`；再跑对应链的 `verify-patch-chain.ps1`。
4. 补丁只包含源码差异：不加二进制、不加行尾变化（`.gitattributes` 已强制 LF）、不含真实地址/凭据/本机路径。
5. 上游基线 commit 一旦变化，要在 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 同步记录。

**Don't**：

- 不要提交 fork 目录本身，也不要提交"应用补丁后的结果树"。
- 不要修改已发布补丁的语义；需要修正就追加新补丁。
- 不要用 `git format-patch` 之外的格式混编（纯 diff 可用，但带 `From/Date/Subject` 的头更有助于上游署名追溯）。

## 6. 测试与自检

改完代码至少跑与改动相关的项；发版前全跑。

| 命令 | 覆盖 | 说明 |
|---|---|---|
| `go test ./...`（各 Go 模块） | 单测 | 退出码 0 |
| `node host/poca-console/daemon/scripts/smoke.mjs` | 控制台 daemon | 解析器断言 + dry-run 整链；临时目录/随机端口，不碰真实状态 |
| `node host/poca-console/daemon/scripts/check-driver.mjs` | 虚拟屏驱动逻辑 | 驱动状态归一化与清单校验 |
| `node host/poca-console/web/scripts/audit-all.mjs <baseUrl>` / `audit.mjs <url>` | 控制台 UI | 6 路由 × 2 视口的布局/溢出/圆角/文案审计；先 `pnpm -C host/poca-console/web dev` 起 Vite（默认 `http://127.0.0.1:5173`）或传运行中的地址；需要 Playwright + Edge |
| `pwsh tools/verify-patch-chain.ps1 -Chain all` | 补丁链 | 从上游基线逐条重放，与本地 fork 树逐文件比对 |
| `python tools/check-docs.py` | 文档 | 相对链接与锚点，0 断链 |
| `pwsh tools/release-check.ps1` | **发布门禁** | 泄露/内部产物/许可证/索引一致性，BLOCK 必须为 0 |

UI 相关改动请先读 [docs/host-console-design.md](docs/host-console-design.md) 与各页面已有截图，保持令牌与状态表达一致。

## 7. 提交与 PR

- 一个 PR 一件事；描述写清：动机、行为变化、验证命令与结果、兼容性影响。
- 提交信息：`<scope>: <一句话>`，例如 `host: 会话工具栏增加键盘按钮`、`server: 修正在途会话超时`。
- 提交前自查：`git status` 里没有二进制、没有构建产物、没有内部材料、没有真实地址/凭据。门禁与 CI 会重复检查。
- 许可证：向本仓库贡献即同意自有代码以 **GPL-3.0-or-later** 授权；上游派生部分沿用上游许可证（Sunshine 为 GPL-3.0-only）。不要引入 AGPL、SSPL、BSL、Commons Clause 或仅 GPL-2.0（无 Classpath 例外）等与 GPL-3.0 不兼容的依赖。
- 安全问题不要开公开 issue，按 [SECURITY.md](SECURITY.md) 私密报告。

## 8. 文档约定

- 公开文档入口：[docs/README.md](docs/README.md)。新增/改名文档要同步索引与根 README。
- 只写可公开内容：示例地址统一用 `poca.example.org` / `<public-ipv4>`，设备名用 `DESKTOP-EXAMPLE`，不要贴真实部署信息、日志原文或本机绝对路径。
- 版本号、测试计数这类会过期的数字写成「日期 + 数字」。
- 改完跑 `python tools/check-docs.py`。

## 9. 发版

见 [docs/release-process.md](docs/release-process.md)。
