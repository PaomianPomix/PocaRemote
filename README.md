<p align="center">
  <img src="pcrm.png" width="600" height="600" alt="PocaRemote">
</p>

# 简略介绍

PocaRemote是一个基于日月神教和服务端握手的远程串流项目，致力于提供舒适便捷的远程办公、游戏串流、多屏协同体验。项目的部署需要一台公网服务器。

在某某远程转付费之后人们发现一个打磨得比较舒适的多用途远程串流/多屏协同软件有点难找，要么自己想要的核心功能没怎么做（比方说键鼠直通，打游戏，画画）要么许愿出来的项目前端设计有点神秘。而在agent已经开始越过人类进攻科学最高峰的时代，大家都能进行一些许愿并开发自己想要的软件（虽然说在taste和开发水准不到位的情况下很容易得到一个ai slop）。PocaRemote就是在这个时代浪潮下诞生的远程软件之一。

_关注POACSWorld谢谢喵_

## 目前已经实现的功能要点
- 多参数可调的LAN/P2P串流，优先选择LAN。
- Windows原生触摸输入和全屏可用的触摸板模式实现优雅办公。
- 键鼠直通方便领域展开。
- 虚拟屏和隐私屏，将您手中可用的移动设备变为电脑的扩展屏。
- 为串流游戏提供了键位映射和可动视角，能够自定义方案以及调整灵敏度。
- 支持压感，方便您通过平板和其他有压力控制的设备连接被控来画画与进行其他创作。

## 下一步计划

- 办公功能：
  - 增加快捷手势
  - 更多办公快捷键
- 游戏功能：
  - 增加陀螺仪和宏  **0.1.12发了陀螺仪*
  - 引入不同的视角加速
- 核心功能与agent能力：
  - 实现Windows设备之间互控（远期目标）
  - 接入第三方打洞软件和通过frp的服务端实现（可行性待验证）
  - 文件传输、终端功能
  - 开放上述能力为MCP
  - 多屏多设备协同
  - TURN中继
  - 不需要服务端的本地连接，包括WLAN/热点/有线

## 已知限制
- ~~似乎目前看不到UAC~~UAC已经在0.1.11基本修掉
- 服务端目前只使用了Linux端，Windows服务端未测试
- 进入键位编辑不会把工具栏自动收起来
- 理论上服务端内置了TURN功能但从来没有测试过

## 注意
本项目除了引用的第三方库和部分美术之外基本上**没有人类生成部分**，可能会：
- 产生预期之外的行为
- 具有奇怪的前端逻辑

我们会尽全力防止本项目变成AI slop，如果您在使用中遇到了问题或有什么新点子可以向我们提出。


## 鸣谢

- 12234556-12.3-12345-1234：承担了绝大多数开发和制造垃圾的工作，这句话我记下了
- 123-1.2-12345：在项目开始时制造了很多防御性产物传染了所有agent，不自动等于有负面影响
- 1234567-12：制作了新的前端demo
- 1123：你不转付费都没有这个项目

---

以上是人类维护部分，下面为agent维护部分。

---

# PocaRemote · 自部署 P2P/LAN 远程串流（GPL-3.0）

PocaRemote 是一套可自部署的远程串流系统：**Windows 主机作为被控端、Android 设备作为主控端**。两端登录同一个自建账号服务后，主控从设备列表点选主机即可发起串流，不需要手工配对。传输优先局域网直连；跨网时由账号服务做地址撮合并尝试 P2P 直连，对称 NAT 等直连不可达的场景可启用可选的会话级中继（默认不启动 TURN）。协议层沿用 GameStream（moonlight 系），被控端基于 Sunshine。

## 功能要点

- **账号与设备**：自建账号服务；被控端登录一次即登记为设备，主控登录后从设备列表点选发起会话。
- **局域网直连 / 跨网 P2P**：优先局域网直连；跨网走账号服务撮合与 P2P 直连，直连不可达时可选中继（默认关闭）。
- **Windows 被控端控制台**：本地 GUI，负责上下线、账号登记、虚拟屏/隐私屏切换、虚拟屏驱动下载/安装/启用/禁用、音频接管开关（本地多屏时保留主机扬声器）、会话与网络状态、日志与实时监控。
- **Android 主控**：账号登录、设备列表、会话内画质热切、触控板与 Windows 原生触摸、会话键鼠直通、虚拟键位映射（行走摇杆、全屏视角移动、陀螺仪瞄准、组合键与方案导入导出）、压感与触控笔。
- **服务端管理**：管理员可在被控端控制台「服务管理」页管理用户 / 设备 / 分组 / 能力权限 / 审计 / 活跃会话。

## 已知限制 / 待测

- Windows 服务端待验证（当前主要在 Linux 上部署）。
- TURN 中继为可选项，默认关闭，待验证。
- 键位编辑时工具栏不会自动收起。
- 虚拟屏驱动首次安装需要信任驱动签名证书，建议先在测试机验证。
- 受保护服务模式的 UAC/锁屏画面与输入需要管理员/SYSTEM 环境，普通模式受系统权限限制。

## 仓库结构

| 目录 | 说明 |
|---|---|
| `server/` | **PocaServer**：Go 单二进制（账号目录 + 会话授权 + WebSocket 信令 + 管理 API + SQLite；TURN 中继组件默认关闭），Windows/Linux 同源 |
| `host/` | Windows 被控端：Sunshine fork（上游 [LizardByte/Sunshine](https://github.com/LizardByte/Sunshine)，GPL-3.0）、`pocahost-agent`，以及本地控制台 `poca-console/`（Node 守护 + React SPA + 通知区托盘） |
| `common/` | moonlight-common-c fork（GameStream 协议库，GPL-3.0）与 `p2p/`（Android/Windows 共用的账号直连传输） |
| `client-android/` | moonlight-android fork（账号登录、设备列表、原生管理面板、直连、触控输入） |
| `cli/` | `pocactl`（管理命令行 + 本地面板代理）与 `pocatun`（打洞隧道原型） |
| `poca-patches/` | Android 与 Sunshine 的增量补丁；应用顺序由 `tools/upstream-pins.json` 与 `tools/verify-patch-chain.ps1` 校验 |
| `assets/branding/` | 品牌图标：源图 + 可复现生成的全部派生资源（SVG / ICO / PNG / Android mipmap） |
| `tools/` | 构建、打包、补丁链与文档校验脚本（如 `tools/build-host-package.ps1`、`tools/check-docs.py`） |
| `deploy/` | systemd unit / Dockerfile / docker-compose / NSIS 安装包脚本 |
| `.github/workflows/` | CI：质量门禁、Windows 自检，以及三端产物构建（被控端安装包 / Android APK / 服务端） |
| `docs/` | 可公开的产品文档：控制台设计规范、本地 API 契约、虚拟屏驱动管理、服务端管理（见 [文档索引](docs/README.md)） |

上游 fork 的完整源码 checkout 不随本仓库分发（构建时按脚本浅克隆对应上游版本，再应用 `poca-patches/` 的补丁）；仓库里只有本地代码与增量补丁。

## 快速开始（Windows 被控端控制台）

首次部署账号服务、Windows 被控端与 Android 主控的完整步骤见 **[快速开始](docs/host-quickstart.md)**（随被控端发布包附带的用户文档）。

也可以直接出安装包（按用户安装，无需管理员）：`pwsh tools\build-host-package.ps1 -BuildAgent -BuildConsole` 产出 `dist\host\PocaRemote-Host-<version>-Setup.exe` 与便携 zip，内含 Sunshine 运行时、账号代理、控制台与固定版本的 Node 运行时。

```powershell
cd host\poca-console
.\start-console.ps1              # 构建前端 → 起本地守护（127.0.0.1:47800）与托盘 → 打开 Edge 应用窗口
.\start-console.ps1 -DryRun      # 模拟状态，不启动真实 Sunshine / 账号代理
```

窗口里完成上线、下线、设备登记、虚拟屏驱动下载/安装/启用/禁用与显示模式切换，并查看会话、链路、网络与日志。窗口可以关闭：托盘常驻，左键打开/激活主界面，右键提供「打开主界面 / 状态速览 / 退出程序」，`.\start-console.ps1 -Stop` 会优雅下线并关闭托盘与窗口。详见 [控制台使用说明](host/poca-console/README.md)、[设计规范](docs/host-console-design.md)、[本地 API 契约](docs/host-console-api.md) 与 [虚拟屏驱动管理](docs/host-console-driver.md)。

## 快速开始（服务端）

在本地 `server/` 目录执行 `go build -o pocad ./cmd/pocad`（对小规格 Linux 测试机请在开发机交叉构建，再复制二进制）。首次通过临时环境变量 `POCA_BOOTSTRAP_ADMIN` 建立管理员，服务端放在 HTTPS 反向代理后：

```sh
./pocad --addr 127.0.0.1:8080 --data /var/lib/pocaremote
```

反向代理需同时转发 API 和 WebSocket，或直接使用 `--tls-cert`、`--tls-key`。管理员在 Android 客户端「我的设备 → 服务管理 → 用户」创建普通账号后，两端登录即可，不需要管理员预建设备。

## 文档

| 你想做的事 | 看这篇 |
|---|---|
| 部署与使用 | [快速开始](docs/host-quickstart.md) |
| 了解架构与数据流 | [架构与数据流](docs/architecture.md) |
| 参与开发：环境、构建、补丁工作流、测试 | [贡献与开发指南](CONTRIBUTING.md) |
| 发版：门禁、产物、许可证义务、回滚 | [发布流程](docs/release-process.md) |
| 报告安全问题 | [安全策略](SECURITY.md) |
| 产品规范与接口契约 | [文档索引](docs/README.md) |

文档只保留产品规范、使用与开发说明；开发过程记录等内部材料不随仓库发布。第三方与上游声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 安全与隐私

- 仓库不包含真实服务器地址、域名、账号口令、设备名、令牌或本机绝对路径；运行期数据（账号会话、设备令牌、驱动缓存、日志）写在用户本地配置目录，不在仓库内。
- `dist/`（构建产物）等本地目录被 `.gitignore` 排除；请勿为了调试而提交。
- 提交前检查改动中不含生产环境信息（服务器 IP/域名、凭证、设备名、日志原文）。

## 致谢

感谢所有参与测试、反馈与贡献的用户。

## License

本项目自有代码采用 **GPL-3.0-or-later**；`host/`、`common/`、`client-android/` 中的修改派生自上游 LizardByte/Sunshine、moonlight-stream/moonlight-common-c、moonlight-stream/moonlight-android，按各自上游许可证授权（**Sunshine 上游为 GPL-3.0-only**，另两者为 GPL-3.0）。由于上游 Sunshine 为 GPL-3.0-only，本项目整体分发按 GPL-3.0（第 3 版）提供，「or later」仅覆盖本项目自有代码。

本仓库只发布增量补丁（`poca-patches/`），不包含上游源码树与预编译二进制；上游基线 commit、补丁与源码获取方式见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

提交前请人工核对新增依赖的许可证，不要引入 AGPL、SSPL、BSL、Commons Clause 或仅 GPL-2.0（无 Classpath 例外）等与 GPL-3.0 不兼容的代码；GPL-3.0-only 代码可作为 GPL-3.0 作品的一部分分发。
