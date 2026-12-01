# 虚拟屏驱动管理（MttVDD）· 实现与运维

更新：2026-12-01。范围：`host/poca-console/daemon`（下载 / 安装 / 启用 / 禁用）与 `host/poca-console/web`（显示页「虚拟屏驱动」卡、设置页「虚拟屏驱动下载源」卡）。接口字段见 [host-console-api.md](host-console-api.md)，页面结构见 [host-console-design.md](host-console-design.md)。

控制台可以在被控端本机完成 MttVDD 的下载、安装、启用和禁用：驱动包与安装工具固定版本、固定 SHA-256；安装与启用/禁用经 UAC 提权脚本执行；只管理 `Root\MttVDD` 一个设备，不提供卸载、不重启、不改 Secure Boot / 测试签名 / GPO / 显示拓扑。状态检测、真实下载、启用/禁用与非提权安装自检已在 Windows x64 真机上验证；**「在无驱动的干净机器上首次创建新设备」和「证书未受信任时导入 TrustedPublisher」两条分支未验证**，见 §9.1。

> 两个版本号不要混用：`25.7.23` 是 GitHub Release 版本（`state.driver.version` / `package.version`，显示页「可用版本」）；`11.30.4.434` 是 INF 里的驱动版本（`state.driver.installedVersion`，显示页「驱动版本」）。二者不是同一编号体系。

## 1. 为什么复用成熟项目

| 用途 | 采用 | 许可证 | 控制台的实际用法 |
|---|---|---|---|
| 虚拟显示驱动 | [VirtualDrivers/Virtual-Display-Driver](https://github.com/VirtualDrivers/Virtual-Display-Driver) `25.7.23` 的 Driver.Only 包 | MIT | 只下载官方 Release 的 `Driver.Only.zip`，用其中的 INF/DLL/CAT；不自写驱动、不分发厂商（Amyuni/SudoVDA）包、不启用测试签名 |
| 安装工具 | [nefarius/nefcon](https://github.com/nefarius/nefcon) `1.14.0` | MIT | 提权脚本执行 `nefconc.exe install <MttVDD.inf> Root\MttVDD`，与上游社区脚本 `Community Scripts/silent-install.ps1`（提交 `a660c72e`）同一条路径 |

- 驱动类型：IddCx 间接显示驱动；设备硬件 ID `Root\MttVDD`，设备类 `Display`，类 GUID `{4d36e968-e325-11ce-bfc1-08002be10318}`，INF DriverVer `12/24/2024,11.30.4.434`，提供方 `MikeTheTech`，设备描述 `Virtual Display Driver`。
- 控制台负责的只是工程外壳：固定版本与哈希、直连 + 镜像下载与回退、UAC 提权、证书信任处理、状态回读、状态机与 UI。卸载、重启、驱动调试模式、系统安全策略都不在范围内。
- 固定信息以 `host/poca-console/daemon/driver-manifest.json` 为唯一来源；下面的表与清单同步，改动清单前先改这张表。

## 2. 固定版本、哈希与签名者

| 资产 | 文件 / 标识 | 大小 | SHA-256 | 签名者（Authenticode） |
|---|---|---|---|---|
| 驱动 x64 | `VirtualDisplayDriver-x86.Driver.Only.zip`（25.7.23） | 132118 B | `e24210692b442b39af763536330ce78b423f19342b7a7792c26de3944e418b3a` | SignPath Foundation，指纹 `3CF8CF26D8BA266C3A483AB7D26D4A818E317D76` |
| 驱动 ARM64 | `VirtualDisplayDriver-ARM64.Driver.Only.zip` | 129547 B | `dcd487161469c726bab60f174a7e7f70ee02afd437cad0d5c0e6755953de5a25` | 同上 |
| 安装工具 | `nefcon_v1.14.0.zip` | 2085480 B | `a15557da24a9efca203158de3b43b0eaf982db231f0194031f1ed428bc13e669` | Nefarius Software Solutions e.U.，指纹 `FF0CCF318FD8C14775023A0B52C28FFCCA59D7F7` |
| 工具可执行 | zip 内 `x64/nefconc.exe` | 852448 B | `99ed0d588a1eb7c4306ac59aa5bc47f7458fb70d2870957829962203c7fb989d` | 同上（Nefarius） |
| 工具可执行 | zip 内 `ARM64/nefconc.exe` | 830944 B | `d7f3732f97cbe94d2c0189af4ce6b903b8a0fde4c0ab3a5995ed707c94de0648` | 同上（Nefarius） |

下载地址（清单里的 `url`）：

- x64：`https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/25.7.23/VirtualDisplayDriver-x86.Driver.Only.zip`
- ARM64：`https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/25.7.23/VirtualDisplayDriver-ARM64.Driver.Only.zip`
- nefcon：`https://github.com/nefarius/nefcon/releases/download/v1.14.0/nefcon_v1.14.0.zip`

清单自检（daemon 启动期一次）要求：https URL、64 位十六进制固定哈希、`Root\<名>` 形式的硬件 ID、合法的设备类 GUID、x64/ARM64 两套驱动包与工具、镜像模板包含 `{url}`。解包后还会逐个核对 zip 内 `MttVDD.inf` / `MttVDD.dll` / `mttvdd.cat` 的 SHA-256（值在 `driver-manifest.json` 的 `assets.<arch>.files.hashes`）。

## 3. 下载：源策略、校验与缓存

### 3.1 源顺序

下载每个文件（驱动 zip、nefcon zip）都按下列顺序逐源尝试，成功即停：

| 模式 | 顺序 |
|---|---|
| `auto`（默认） | 直连 GitHub → 自定义镜像 → 内置镜像 `gh-proxy.com` → `ghfast.top` → `ghproxy.net` |
| `mirror` | 自定义镜像 → 内置镜像（同上顺序）→ 直连 GitHub 兜底 |
| `direct` | 只直连 GitHub |
| `source: "mirror:<id>"`（单次请求） | 只试指定内置镜像，不回落、不混用自定义前缀 |

- 内置镜像地址由镜像模板拼接原始 GitHub URL，例如 `https://gh-proxy.com/https://github.com/.../VirtualDisplayDriver-x86.Driver.Only.zip`。
- 自定义镜像前缀保存在设置 `driverMirror`：必须 `http/https`，不能带 userinfo / query / hash；保存时自动补尾斜杠。未配置时，镜像模式使用内置 `gh-proxy.com`。
- 显示页切换下载源会立即 `PUT /api/settings`（只改偏好，不触发下载）；设置页的下载源随「保存」提交。下一次下载/安装使用新设置。

### 3.2 校验与失败回退

- 每个文件先按清单大小 + SHA-256 判断缓存是否可用；只下载缺失或不符的文件，`force` 时全部重下。
- 下载写入同目录临时文件 `<name>.part-<随机>`，只有**大小与 SHA-256 都与清单一致**才原子改名为正式文件名；失败会删除临时文件并换下一个源。
- 全部源失败时 `operation.error.code = download_failed`，`message` 含已尝试源数与最后几个失败原因，`detail` 含逐源错误（最多 4000 字符）。
- 成功的下载写 `<zip>.meta.json`，记录 `source`（`direct` / `mirror:custom` / `mirror:<id>`）、实际 URL、SHA-256、大小、版本、下载时间；`state.driver.package.source` 与 `state.driver.nefcon.source` 从这里回显。
- 不带 `force` 且包/工具都已校验通过时，`POST /api/driver/download` 直接返回 `{ok:true,cached:true,driver}`，不发起网络请求。
- 只缓存清单固定版本（目录名带 release），不做多版本并存或自动升级；`updateAvailable` 只提示，不自动替换已安装驱动。

## 4. 安装流程

安装由 daemon 编排、提权脚本 `daemon/scripts/driver-install.ps1` 执行。顺序：

1. **下载**：`POST /api/driver/install` 默认 `download:true`；包或工具缺失/未校验时先按 §3 下载（operation 仍为 `install`，`asset` 显示当前下载的是 `driver` 或 `nefcon`）。
2. **暂存**：驱动包解到 `<dataDir>\driver\stage\install-<随机>\package\`，逐个核对 INF/DLL/CAT 哈希；`nefconc.exe` 复制进暂存目录并复核 SHA-256；写入 `request.json`、`driver-manifest.json` 与提权脚本副本。解包优先用系统 `tar`，失败回退 PowerShell `Expand-Archive`。
3. **非提权预检**：`driver-install.ps1` 先用 `Get-FileHash` 复核哈希，再对 `MttVDD.dll`、`mttvdd.cat`、`nefconc.exe` 做 Authenticode 签名者校验（指纹 + 主题），不一致时 `signature_missing` / `signature_invalid` / `signature_unexpected`。同一脚本加 `-CheckOnly` 就是只读自检入口（不需要管理员、不改系统）。
4. **UAC**：daemon 用 `Start-Process -Verb RunAs -Wait` 启动提权 PowerShell，再以 `-EncodedCommand` 运行安装脚本；用户取消返回码 1223 → `operation.error.code = elevation_cancelled`，operation 相位记为 `cancelled`。超时 `elevation_timeout`，无法发起提权 `elevation_unavailable`。超时只结束等待，已启动的提权进程可能仍在后台完成，操作失败文案会提示稍后刷新确认。
5. **管理员与重复安装检查**：脚本确认当前进程是管理员；用 `nefconc --find-hwid --hardware-id Root\MttVDD` 检查设备是否已存在，已存在直接 `already_installed` 退出，不重复创建。
6. **证书信任**：只有签名状态不是 `Valid` 时才处理。从 `mttvdd.cat` 导入证书：签名者证书 → `LocalMachine\TrustedPublisher`；自签证书 → `LocalMachine\Root`；其余中间证书 → `LocalMachine\CA`。导入后重新验签，仍不受信则 `signature_untrusted` 失败。签名本来就受信时只记日志，不导入任何证书。
7. **创建设备**：`nefconc install <...>\MttVDD.inf Root\MttVDD`；脚本每 2 秒轮询 `--find-hwid`，最多 60 秒等设备出现；未出现 → `install_failed`。
8. **回读与清理**：daemon 重新枚举 `pnputil`，要求出现虚拟显示器设备（最多 60 秒），否则 `install_failed`；无论成功还是失败，都先把 `install.log` 归档到 `driver\logs\install-<时间戳>.log`，再删除暂存目录；失败详情（含日志尾巴）写入 `operation.error.detail`。daemon 启动时还会清理超过 24 小时的残留 `stage\` 目录。

安装成功后 daemon 会回读设备：通常为「已启用」（`installed-enabled`）；若设备被系统置为禁用，operation 会说明「安装完成，虚拟显示器当前为禁用状态」，显示页显示「已安装未启用」。

## 5. 启用 / 禁用

启用/禁用由 `daemon/scripts/driver-device.ps1` 在 UAC 提权下执行，只针对 `state.driver.device.instanceId`（即检测到的 MttVDD 设备）操作。

daemon 侧前置校验顺序（任一不满足即同步返回错误，不进入 operation）：

1. 没有进行中的驱动操作（409 `driver_busy`）。
2. 平台受支持（400 `unsupported_platform`）。
3. 被控端 `host.phase` 为 `idle` / `error`（否则 409 `host_online`；`starting` / `online` / `stopping` 都拒绝）。
4. 驱动检测没有失败（否则 409 `driver_state_unknown`）。
5. 设备存在（否则 409 `not_installed`）；目标状态与当前不同（否则 409 `already_enabled` / `already_disabled`）。

脚本行为：

- 校验实例 ID 必须是 `ROOT\<类>\<实例>` 根枚举格式，防止对真实 PnP 设备误操作；读一次操作前状态。
- 要求管理员权限；执行 `pnputil /enable-device <实例>` 或 `pnputil /disable-device <实例>`；命令失败时回退 `Enable-PnpDevice` / `Disable-PnpDevice`。
- 每 800ms 回读一次设备状态，最多 30 秒；未达到目标状态 → `device_change_failed`。
- daemon 再用 `pnputil` 检测循环等待状态变为目标值（最多 60 秒），仍不一致 → `device_change_failed`；成功后把日志归档到 `driver\logs\enable-<时间戳>.log` 或 `disable-<时间戳>.log`。

状态语义：`Started` 且无 ProblemCode 为启用；`Disabled` 或 ProblemCode `22` 为已禁用；其它 ProblemCode 记为 `problem`。启用/禁用不重启系统、不改显示拓扑；禁用后虚拟显示器从桌面移除，物理桌面不受影响。

## 6. state.driver 与界面映射

`state.driver` 是显示页驱动卡与设置页下载源卡的唯一数据源，字段定义见 [host-console-api.md](host-console-api.md#statedriver)。

| `state.driver.state` | 含义 | 显示页状态短词 | 显示页操作 |
|---|---|---|---|
| `not-installed` | 驱动库无 MttVDD 包、也无设备 | 未安装 | 下载并安装 |
| `staged` | 驱动包已进驱动库，但没有设备 | 已下载 | 安装 |
| `installed-disabled` | 有设备但被禁用/异常 | 已安装未启用 | 启用 |
| `installed-enabled` | 有设备且 `Started` | 已启用 | 禁用、重新下载 |
| 同上 + `updateAvailable:true` | 已安装版本与清单固定版本不一致 | 需更新（另加「有新版本」标签） | 禁用、重新下载（只提示，不自动升级） |

![已启用](images/console/console-driver-installed.png)

驱动卡的内容：

- 状态点 + 短词 + 设备实例 ID；`readyDetail` 一行等宽小字（探针 READY / UNAVAILABLE 原文）。
- 四个数据块：**驱动版本**（INF DriverVer 的版本部分，如 `11.30.4.434`）、**可用版本**（清单 release，如 `25.7.23`）、**探针**（就绪/未就绪，来自 `state.driver.ready`）、**下载包**（`129 KB` / 未下载）。
- 其他虚拟适配器：只读提示，例如系统里由其它虚拟显示驱动创建的适配器，不参与 MttVDD 状态判断。
- 下载源：自动 / 直连 / 镜像分段控件；镜像模式显示当前镜像名（自定义前缀显示其 host），改动即保存。
- 操作进行中显示进度条与文案（下载 0–99%，提权阶段显示「等待管理员授权」且不画确定进度）；失败显示 `operation.error.message` 与「重试」；取消显示「已取消」；成功显示「已完成 · 时间」。
- 确认条（只写操作后果）：安装/下载并安装为「会请求管理员授权；未受信任时导入驱动签名证书」；禁用为「虚拟显示器会从桌面移除」。

![未安装](images/console/console-driver-not-installed.png)
![安装确认](images/console/console-driver-confirm-install.png)

设置页「虚拟屏驱动下载源」卡：自动 / 直连 / 镜像分段控件 + 「自定义镜像前缀」（`http/https`，可选）；非法前缀行内提示「http/https 前缀」并禁用保存；空值表示使用默认镜像 `gh-proxy.com`。保存后下一次下载生效。

![设置页下载源](images/console/console-driver-settings-source.png)

## 7. 缓存、日志与文件位置

默认 `dataDir` = `%LOCALAPPDATA%\PocaRemote\Console`（可用 `--data-dir` 或 `POCA_CONSOLE_DATA_DIR` 覆盖），驱动相关文件都在其 `driver\` 下：

| 路径 | 内容 |
|---|---|
| `driver\<release>\<arch>\VirtualDisplayDriver-*.zip` | 固定版本的驱动包 |
| 同名 `.zip.meta.json` | 下载来源（`direct` / `mirror:custom` / `mirror:<id>`）、URL、哈希、时间 |
| `driver\tool\nefcon_v1.14.0.zip` + `.meta.json` | nefcon 安装工具包与来源 |
| `driver\tool\nefcon-1.14.0\` | 解开后的工具（`x64\nefconc.exe` / `ARM64\nefconc.exe`），按清单复核哈希 |
| `driver\stage\install-<随机>\` | 安装暂存：`package\`、`nefconc.exe`、`driver-install.ps1`、`request.json`、`result.json`、`install.log`；操作结束后删除（日志先归档到 `logs\`），daemon 启动时清理超过 24 小时的残留 |
| `driver\stage\device-<随机>\` | 启用/禁用暂存（脚本副本、`request.json`、`result.json`、`device.log`），操作结束即删 |
| `driver\logs\install-<时间戳>.log` | 安装日志归档（成功、失败都归档） |
| `driver\logs\enable-<时间戳>.log` / `disable-<时间戳>.log` | 启用/禁用日志归档 |
| `driver\logs\elevation-<随机>.log` | 每次 UAC 启动器的记录（启动、子进程退出码、失败原因） |

`install-<时间戳>.log` 里的时间戳来自 ISO 时间去掉冒号/加号，例如 `install-2026-11-25T1531280800.log`。

## 8. 安全边界

- 与其它动作接口相同：daemon 只监听 `127.0.0.1`；所有 `POST` 驱动端点都过 Origin / `Sec-Fetch-Site` 校验（`--dev` 额外允许 5173）。
- 同一时刻只允许一个驱动操作，第二个请求 409 `driver_busy`。
- 安装 / 启用 / 禁用要求被控端离线（`host.phase` 为 `idle` 或 `error`），否则 409 `host_online`；下载可以在线执行。
- 设备已存在时拒绝重复安装（daemon 侧 409 `already_installed`，提权脚本再次用 `nefcon --find-hwid` 兜底拒绝）。
- 检测失败时拒绝安装/启用/禁用（409 `driver_state_unknown`），避免在未知状态上误改设备。
- 提权只经 UAC：用户取消 → `elevation_cancelled`；超时 → `elevation_timeout`；无法发起提权 → `elevation_unavailable`。取消不产生系统改动。
- 安装前固定哈希 + Authenticode 双层校验；签名未受信时只从驱动包里的 `.cat` 导入签出该驱动所需的证书（签名者 → `TrustedPublisher`，自签 → `Root`，中间 → `CA`），不改动其它证书与安全策略。
- **不提供**：卸载驱动/设备、驱动库清理、重启、修改 Secure Boot / 测试签名 / GPO / 显示拓扑 / 分辨率。只管理 `ROOT` 枚举的 MttVDD 设备实例；其他虚拟适配器（GameViewer 等）只读展示。
- 下载只访问清单里的 GitHub Release 与镜像前缀；包内不含可执行安装脚本，控制台只运行固定的 `nefconc install` 命令和仓库内的两个提权脚本。驱动管理不涉及设备令牌、账号密码或会话票据。

## 9. 验证范围

**工程验证**：daemon 自测（`node scripts/smoke.mjs`、`node scripts/check-driver.mjs`）、驱动安装自检（`node scripts/driver-selftest.mjs`，非提权、不改系统）、web 构建与界面走查（`pnpm build`、`node scripts/audit-all.mjs`、`node scripts/driver-ui.mjs`）。这些都在 dry-run / 临时数据目录下运行，不依赖真实驱动初始化。

**真机验证**：在已安装 MttVDD 的 Windows x64 机器上验证了驱动状态检测、真实网络下载（直连与内置镜像）、缓存与哈希校验、启用/禁用（经 UAC 提权）与只读回读。

```powershell
cd host\poca-console\daemon
node scripts/smoke.mjs
node scripts/check-driver.mjs
node scripts/driver-selftest.mjs --data-dir "$env:LOCALAPPDATA\PocaRemote\Console"
```

### 9.1 未覆盖与边界

明确未验证的部分：

- **首次安装创建新设备**：已有 MttVDD 设备时提权脚本会在 `nefcon install` 之前主动拒绝，因此「真正创建新设备 + 安装后设备首次枚举」未验证；需要在无 MttVDD 的干净测试机上做首次安装验收。`-CheckOnly` 已覆盖包哈希、签名与暂存请求，但不覆盖创建设备。
- **证书未受信时导入 TrustedPublisher**：签名受信时的路径已验证；`driver-install.ps1` 的证书导入分支需要在一台签名证书不受信的机器上验收（导入逻辑见 §4 第 6 步）。
- **其他硬件组合**：其他驱动/显卡组合、ARM64 设备、Windows 10、非简体中文系统均未验证；清单里的 ARM64 资产只做了固定哈希与自检覆盖，没有 ARM64 真机安装记录。
- **镜像可用性**：内置镜像随网络与代理变化，单个镜像失败不代表功能缺陷（`auto` / `mirror` 会按 §3.1 继续尝试下一个源）。
- **不在范围**：卸载、驱动库清理、重启、Secure Boot / 测试签名 / GPO / 显示拓扑修改、多设备并发安装（设计上由 409 `driver_busy` 串行化）。
## 10. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| `operation.error.code=download_failed` | 无网络、代理/GitHub 不可达、所有镜像失败 | 打开 `operation.error.message` 看已尝试源；换 `direct`/`mirror` 或配置可用自定义前缀；`force:true` 重试 |
| 指定镜像失败但自动模式可用 | 单次 `source=mirror:<id>` 不回落（设计如此） | 改用 `auto`/`mirror`，或换镜像 |
| 点安装返回 409 `package_missing` | 未下载包且请求 `download:false` | 先下载，或用「下载并安装」（默认会先下载） |
| operation 相位 `cancelled` / `elevation_cancelled` | UAC 被用户取消 | 重新执行动作并在 UAC 弹窗选择「是」 |
| `elevation_unavailable` | 无法发起提权进程（账户不能提权或被策略拦截） | 确认当前 Windows 账户在管理员组、UAC 可用；按系统策略处理，控制台不绕过 UAC |
| `elevation_timeout` | UAC 弹窗长时间无人处理或脚本超时 | 看 `driver\logs\elevation-*.log`；处理完后重试 |
| `already_installed`（409 或 operation 错误） | 已存在 `ROOT\MttVDD` 设备 | 控制台不重复安装、不卸载；需要重装时在系统层处理（驱动管理器/DISM 等），不在本控制台范围 |
| `already_enabled` / `already_disabled` | 目标状态与当前一致 | 状态已达成，无需操作；刷新确认 |
| `not_installed` | 没有检测到 MttVDD 设备 | 先安装驱动；或 `POST /api/driver/refresh` 重新检测 |
| 显示「已安装未启用」，设备被禁用 | 被手动/系统禁用（`Disabled` 或 ProblemCode `22`） | 显示页点「启用」（会请求 UAC）；也可在设备管理器启用后点「刷新」回读 |
| `driver_state_unknown` | `pnputil` 枚举失败，无法确认驱动状态 | 点「刷新」重试；仍失败看 daemon stderr；控制台在状态未知时拒绝安装/启用/禁用 |
| `package_invalid` | 缓存 zip 被篡改、不完整或与清单不符 | `POST /api/driver/download {force:true}` 重新下载；不要手工改缓存文件 |
| `signature_untrusted` | 导入证书后仍无法验签 | 检查 `.cat`/DLL 完整性、系统证书策略；控制台只导入驱动包内证书，不改安全策略 |
| 设备处于异常状态（ProblemCode） | 驱动异常启动失败 | 看 `state.driver.device.problemCode`，在设备管理器查原因；可先禁用再启用排除临时故障 |
| 首次安装失败 | 设备未创建 / INF 安装失败 / 需要重启 | 看 `<dataDir>\driver\logs\install-<时间戳>.log`（失败日志已归档）与 `driver\logs\elevation-*.log`；重启后重试 |
| 存在其他虚拟显示适配器 | 正常提示，不参与 MttVDD 状态判断 | 只读提示，无需处理；避免多个虚拟显示驱动同时争用同一显示用途 |

## 11. 命令速查

```powershell
# 状态（只读）
Invoke-RestMethod http://127.0.0.1:47800/api/driver
Invoke-RestMethod http://127.0.0.1:47800/api/state | Select-Object -ExpandProperty driver

# 下载（force=true 强制重下；source 可省略，取设置）
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/download -ContentType application/json -Body '{"force":true}'
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/download -ContentType application/json -Body '{"source":"mirror:gh-proxy.com"}'

# 安装（默认先下载）、启用、禁用、重新检测
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/install -ContentType application/json -Body '{}'
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/enable  -ContentType application/json -Body '{}'
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/disable -ContentType application/json -Body '{}'
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/refresh -ContentType application/json -Body '{}'

# dry-run 专属：切换模拟状态供 UI 验收
Invoke-RestMethod -Method Post http://127.0.0.1:47800/api/driver/simulate -ContentType application/json -Body '{"state":"not-installed","package":"absent"}'

# 只读自检与纯逻辑自测
cd host\poca-console\daemon
node scripts/driver-selftest.mjs --data-dir "$env:LOCALAPPDATA\PocaRemote\Console"
node scripts/check-driver.mjs
```

下载 / 安装 / 启用 / 禁用接口返回时操作可能仍在进行（`operation.phase=running` 或 `waiting-elevation`）；进度通过轮询 `GET /api/driver` 或 `GET /api/state` 的 `state.driver.operation` 获取。同步校验失败返回 4xx（`error.code` 见 [host-console-api.md](host-console-api.md#driver-端点错误码)），异步失败只出现在 `operation.error`。

## 12. 相关文档

- [控制台本地 API 契约](host-console-api.md)：`state.driver` 字段、驱动端点、错误码、设置。
- [控制台设计规范](host-console-design.md)：显示页驱动卡的信息架构与截图。
- [控制台服务端管理](host-console-server-admin.md)：管理员登录与账号服务管理页。
- [项目 README](../README.md)：仓库结构、快速开始与许可证说明。
