# 发布流程

本文是 PocaRemote 的**发布方案**：版本策略、发布门禁、公开仓库的由来、产物与许可证义务、凭据卫生与回滚。
开发侧约定见 [CONTRIBUTING.md](../CONTRIBUTING.md)，架构见 [architecture.md](architecture.md)。

---

## 1. 原则

1. **可信发布**：发布物必须能由仓库内容 + 固定上游基线复现；任何手工改动都不算已发布。
2. **默认不泄露**：仓库与发布产物中不出现真实地址、域名、凭据、设备名、本机路径、日志原文。
3. **只发干净历史**：公开仓库只包含源码、补丁、脚本与公开文档；内部材料永不进入公开历史。
4. **许可证义务先行**：分发二进制前先确认「对应源码」可获取（见 §5）。

## 2. 版本策略

| 对象 | 规则 |
|---|---|
| 本项目自有代码 | 语义化版本 `MAJOR.MINOR.PATCH`，发布 tag 为 `vX.Y.Z`（首个公开版本建议 `v0.1.0`） |
| 上游派生组件 | 不单独打本项目版本；在 Release 说明与 [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md) 中记录**上游基线 commit** |
| 补丁编号 | `poca-patches/NNNN-<范围>-<主题>.patch`，四位序号单调递增，与版本号无强绑定 |
| Android 主控端 | APK 的 `versionName` 跟随上游 fork 记法；发布说明同时写清「上游基线 + 本仓库 tag + 补丁区间」 |
| 兼容性 | 破坏性的协议/API 变更必须升 `MINOR`（0.x 阶段）并在 Release 说明中标注 |

发布说明（Release notes）至少写：变更摘要、升级注意事项、上游基线 commit、补丁区间、已验证范围与未验证边界、校验和。

## 3. 发布门禁

### 3.1 自动检查（必须全绿）

```powershell
# 1) 发布门禁：泄露 / 内部产物 / 二进制 / 体积 / 许可证 / 索引一致性
pwsh tools/release-check.ps1                  # 必须 BLOCK 0

# 2) 文档链接
python tools/check-docs.py                    # 必须 0 断链

# 3) 补丁链可重放（需本地有上游 checkout；只发文档/Go 改动时可注明豁免）
pwsh tools/verify-patch-chain.ps1 -Chain all  # 必须 exit 0

# 4) 各 Go 模块与组件自检
go test ./...                                 # 在 server/、cli/*、common/p2p、host/pocahost-agent
node host/poca-console/daemon/scripts/smoke.mjs
pnpm -C host/poca-console/web build
```

`tools/release-check.ps1` 检查的是「会被发布出去的集合」= `git ls-files --cached --others --exclude-standard`，所以**未 `git add` 的新文件也会被查**；结果中 BLOCK 必须为 0，WARN 需逐条判定并在 PR/发布记录里说明。

### 3.2 人工检查（发布负责人逐条确认）

- [ ] 本次改动没有引入真实服务器地址、域名、证书私钥、令牌、设备名、本机绝对路径、日志原文
- [ ] 本次改动没有引入或更新第三方二进制（7-Zip、jadx、FFmpeg、SDK、APK 等）
- [ ] 新增依赖的许可证与 GPL-3.0 兼容（无 AGPL/SSPL/BSL/Commons Clause/仅 GPL-2.0）
- [ ] `THIRD-PARTY-NOTICES.md` 与实际上游基线、补丁区间一致
- [ ] `docs/` 公开文档与截图不含内部信息；截图来自 dry-run/占位数据
- [ ] Release 说明写清上游基线与已验证/未验证边界
- [ ] 若发布二进制：对应源码获取方式已就绪（见 §5）
- [ ] APK 已签名，证书 SHA-256 指纹与同一发布线的上一版一致（不一致会让用户无法覆盖升级）

### 3.3 CI

GitHub Actions 已内置两组工作流：

- `.github/workflows/ci.yml`：`release-check.ps1`、`check-docs.py`、`generate-icons.py --check`、各 Go 模块单测、控制台前端构建；另有 Windows 任务跑守护 smoke、驱动逻辑自检与托盘自检。
- `.github/workflows/build.yml`（`Build Three Ends`）：按 `tools/upstream-pins.json` 的基线检出上游、重放补丁链，构建三端产物（Windows 被控端安装包/便携包、Android APK、服务端与 CLI 二进制），作为构建产物上传。

补丁链的完整重放校验（`pwsh tools/verify-patch-chain.ps1 -Chain all`）需要三条上游检出，仍在本地/发布前执行；CI 的三端构建本身就是「从基线重放并编译」的强校验。建议同时开启 **secret scanning / push protection / Dependabot**。

## 4. 公开仓库从哪里来

本项目的私有开发历史包含大量一次性取证脚本、真实部署信息与第三方二进制，**不适合直接公开**。因此公开仓库的建立方式是「一次性的干净快照」，之后在公开仓库上正常迭代：

1. **Bootstrap（只做一次）**：从已清理的工作树导出只含「会发布文件」的单提交快照，提交身份使用项目中性身份（不是个人邮箱），推为公开仓库的第一个提交。
   - 私有开发历史保留为内部存档，不设公开远端。
   - 注意：不要 `git push` 私有历史；不要在私有仓库里直接 `git commit` 后就发布。
2. **之后**：公开仓库就是主开发仓库。内部材料放在被 `.gitignore` 排除的目录里，不 `git add`；历史天然干净，按 §6 正常发布。
3. 任何从私有历史带过来的凭据都视为**已泄露**，见 §7。

判据很简单：`tools/release-check.ps1` 与 `git log` 都不含内部信息，发布才算合格；只有工作树干净、历史仍脏是不合格的。

## 5. 产物与许可证义务

### 5.1 可能发布的产物

| 产物 | 生成方式 | 注意 |
|---|---|---|
| Windows 被控端安装包 `PocaRemote-Host-<version>-Setup.exe` | `pwsh tools/build-host-package.ps1` + `deploy/nsis/pocaremote-host.nsi` | 按用户安装（HKCU，无需管理员），内含 Sunshine 运行时、`pocahost-agent`、控制台（Web + 托盘）与固定版本的 Node 运行时；图标来自 `assets/branding` |
| Windows 被控端便携包 `PocaRemote-Host-<version>.zip` | 同上 | 免安装解压即用；与安装包同一份文件树（`SHA256SUMS.txt` 提供校验和） |
| Android APK | `Build Three Ends` 工作流（Android 任务） | 派生自 moonlight-android（GPL-3.0）；CI 用仓库 Secrets 注入发布密钥并调用 `tools/sign-android-apk.ps1` 完成 zipalign + apksigner（v1/v2/v3）；发布说明写明证书 SHA-256 指纹与上游基线 + 补丁区间 |
| 服务端 / CLI 二进制 | `go build`（跨平台交叉编译，同一工作流） | 自有代码；`pocad`、`pocactl`、`pocatun` 各自产出 Windows/Linux（amd64 / arm64）版本 |

### 5.2 GPL 义务（分发二进制时）

本项目整体按 **GPL-3.0** 分发（上游 Sunshine 为 GPL-3.0-only）。一旦 Release 中提供**可执行产物**，必须同时提供**对应源码**，推荐做法：

- 每个 Release 附带 `pocaremote-vX.Y.Z-source.tar.gz`，内容为：本仓库该 tag 的源码 + 上游基线 commit 列表 + `poca-patches/` 全部补丁 + 构建脚本与构建说明；
- 或提供与本项目同一服务器的源码下载页（链接必须长期可用），并在 Release 说明与 `THIRD-PARTY-NOTICES.md` 中写明获取方式；
- 若未来单独发布某上游组件的二进制，必须同时给出该组件的上游基线、补丁与构建脚本。

**不要**把第三方二进制发行版（7-Zip、jadx、FFmpeg、Android SDK 等）打进本仓库；它们由脚本按需从上游获取，许可证随上游分发。

## 6. 常规发布步骤

```powershell
# 0) 工作区干净、在目标分支
git status
# 1) 全部门禁（§3.1）跑一遍
# 2) 更新版本与文档：README、docs/README.md（如需）、THIRD-PARTY-NOTICES.md（上游基线有变时）
# 3) 只提交会发布的内容（内部材料已被 ignore，不要 -f）
git add -A
git commit -m "release: vX.Y.Z"
# 4) 打 tag 并推送
git tag -a vX.Y.Z -m "PocaRemote vX.Y.Z"
git push origin main --tags
# 5) 在代码托管平台创建 Release：说明 + 校验和 +（如发二进制）源码包
```

发布后回填：把本次已验证/未验证边界写进 Release 说明；如有部署步骤变化，同步 `docs/host-quickstart.md` 与相关页面文档。

## 7. 凭据与内部信息卫生

- **发布前轮换**：任何曾出现在仓库历史、截图、日志或发布物中的口令、令牌、SSH 凭据、证书私钥都按已泄露处理——立即更换，再发布。
- **仓库中禁止**：真实 IP/域名、账号口令、设备令牌、证书私钥、设备名、本机绝对路径、服务器日志原文、内部计划与逆向材料。
- **示例值统一**：`poca.example.org`、`<public-ipv4>`、`DESKTOP-EXAMPLE`、`user@example.org`。
- **截图**：只从 dry-run/占位数据生成；公开前检查有没有把真实地址、主机名、账号烘焙进图。
- **泄露响应**：① 轮换受影响凭据；② 评估是否需要重置公开历史（必要时重新导出干净快照）；③ 在 Release/公告中说明影响与修复；④ 加固 CI 的 secret scanning。
- 本机存放真实凭据的文件必须被 `.gitignore` 排除，且**发布前复核它没有进入 index 与历史**。

## 8. 回滚与撤回

- **发布说明写错 / 文档问题**：直接编辑 Release 说明或补发文档 PR，不必撤包。
- **产物有问题**：在平台上把 Release 标记为 pre-release 或删除该 Release 与 tag，并发布新的 `PATCH` 版本；已推送的 tag 不要 force-push（下游可能已获取）。
- **安全或凭据问题**：按 §7 泄露响应流程处理，必要时发布安全公告并建议用户升级/轮换。
- 回滚后要确认：旧产物下架、下载页与说明一致、门禁重跑通过。

## 9. 发布检查清单（打印版）

```
[ ] tools/release-check.ps1      BLOCK=0，WARN 已判定
[ ] python tools/check-docs.py   0 断链
[ ] pwsh tools/verify-patch-chain.ps1 -Chain all   exit 0（或已注明豁免理由）
[ ] go test ./...                全部通过（改动涉及的模块）
[ ] node daemon/scripts/smoke.mjs / pnpm build    通过（改动涉及控制台时）
[ ] 人工检查 §3.2 清单
[ ] 版本号、tag、Release 说明、上游基线、补丁区间一致
[ ] 若发二进制：源码获取方式已就绪并写进 Release
[ ] 发布后：轮换任何曾入库/入图的凭据（如适用）
```
