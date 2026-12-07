# PocaRemote 快速开始（自部署账号服务 → Windows 被控端 → Android 主控）

本文是随 Windows 被控端发布包附带的部署说明：一次部署好账号服务后，被控端与主控端登录同一个账号即可点选串流，不需要手工配对、不需要填写主机 IP 或 PIN。按 §1 → §3 顺序操作。

示例地址一律用占位值：域名 `poca.example.org`、公网地址 `<public-ipv4>`。替换成你自己的受信 HTTPS 地址即可。

## 1. 部署账号服务（PocaServer）

**构建**：在 `server/` 目录执行 `go build -o pocad ./cmd/pocad`。目标机资源有限时在开发机交叉编译（`CGO_ENABLED=0 GOOS=linux GOARCH=amd64`），只把二进制复制过去。

**运行**：使用专用系统账号、独立的私有数据目录，并配置受信的 HTTPS 地址——可以直接用 `--tls-cert` / `--tls-key` 终止 TLS，也可以放在 HTTPS 反向代理后监听 `127.0.0.1:8080`，代理需要同时转发 WebSocket 升级。

```sh
./pocad-linux-amd64 --addr :8443 --data /var/lib/pocaremote \
  --tls-cert /path/to/fullchain.pem --tls-key /path/to/privkey.pem
```

**创建管理员**：首次启动前临时设置环境变量 `POCA_BOOTSTRAP_ADMIN=用户名:随机密码`，启动后立即清除。不要把真实密码写进脚本、仓库或公开命令行。

**创建普通账号**：在 Android 客户端以管理员登录，进入「我的设备 → 服务管理 → 用户 → 创建用户」建立普通成员。**不需要预建设备，也不需要批准配对**——设备在被控端登录后自动登记到该账号名下。

**中继**：默认不启动 TURN 中继，因此不需要开放额外中继端口；跨网直连不可达时才需要评估是否启用。

**连通性自检**：

```sh
curl -s https://poca.example.org:8443/api/healthz
# {"status":"ok","version":"…", ...}
```

## 2. 启动 Windows 被控端

1. 把 Windows 被控端发布包解压到当前用户可写的目录（不要放在 `Program Files` 等需要提权的路径）。
2. 在该目录的 PowerShell 里先做匿名自检——只读取 `/api/healthz`，不询问密码、不登记设备、不启动串流：

   ```powershell
   .\start-account-host.ps1 -Server https://poca.example.org:8443 -TestConnection
   ```

   看到 `OK - PocaRemote` 表示账号服务的 HTTPS 可达。若提示「未收到 HTTP 响应」，先换一条能正常访问该域名的网络重试（例如手机热点），不要反复输密码，也不要关闭证书验证。只有登录步骤明确返回 `HTTP 401` 时，才去检查账号、密码及账号是否启用。

3. 自检通过后启动被控端：

   ```powershell
   .\start-account-host.ps1 -Server https://poca.example.org:8443
   ```

   首次启动会弹出账号登录，设备名默认取计算机名。后续启动复用当前 Windows 用户保存的设备身份（设备令牌经 DPAPI 加密），不保存账号密码。

4. 保持窗口打开；按 `Ctrl+C` 结束本次启动的被控端进程。若已有 Sunshine 占用默认端口，可加 `-Port 48989` 启动另一个实例，而不是停止原有服务。

5. 局域网直连要先放行 Windows 防火墙的入站连接（默认策略是丢弃），否则主控端只能走账号服务中继。安装向导里勾选「允许局域网直连」会请求一次 UAC 并写入规则；勾选「受保护服务模式」时也会一并放行。两者都没勾时可以随时补（管理员 PowerShell，脚本随安装包提供）：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\PocaRemote\tools\host-firewall.ps1" -Install
   ```

   规则只放行本产品的 `sunshine.exe` / `pocahost-agent.exe`（TCP 47984/47989/47990/48010、UDP 47998-48002），且默认只对专用网络生效；`-Remove` 撤销，`-Status` 只看现状（不需要管理员）。**不要把 GameStream 端口直接暴露到公网**，校园网/公共 Wi-Fi 常见 AP 隔离也会让直连失败。

状态与日志位于 `%LOCALAPPDATA%\PocaRemote\AccountHost`。不要分享其中的凭据、密钥或会话文件。也可以改用带图形界面的[被控端控制台](../host/poca-console/README.md)完成上线、下线、设备登记与虚拟屏驱动管理；安装包装好后，桌面/开始菜单快捷方式调用安装根目录的 `poca-launcher.exe --open`（GUI 子系统的静默入口），不会再弹 PowerShell 控制台窗口。

6. 每次开机手动打开控制台、再点「上线」很麻烦时：在控制台「设置 → 开机自启」同时打开「随 Windows 启动」与「启动后自动上线」。之后开机登录后会自己拉起 Sunshine 与账号代理，主控端设备列表里直接显示在线；线上过程中失败会自动重试两次（间隔 20 秒），仍失败则停在控制台里给出原因，可手动点「上线」。设备未登记或缺少 `sunshine.conf` 时自动上线会跳过，不会反复报错。开机自启写 HKCU Run 的 `PocaConsole` 值，优先指向 `poca-launcher.exe --autostart`（普通权限、无控制台窗口、登录不弹 UAC）；安装包不再创建「启动」文件夹快捷方式，升级/卸载会清掉旧版残留。

7. （可选，P1）需要「登录后无人值守 + SYSTEM 高完整性」时，在安装向导的组件页勾选「受保护服务模式（可选，安装时请求一次 UAC）」。勾选后安装程序会请求**一次 UAC**，自动把 `sunshine.exe`、`poca-display-guard.exe`、`assets\`、`poca-host-svc.exe` 复制到 `%ProgramFiles%\PocaRemote`，创建 LocalSystem 服务 `PocaHostSvc` 并启动；取消 UAC 只会跳过服务，控制台仍按普通权限安装完成。不勾选时普通安装完全无 UAC。

   也可以在安装后手动执行（受保护文件来自当前安装根目录）：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\PocaRemote\tools\install-host-service.ps1" -SourceDir "$env:LOCALAPPDATA\Programs\PocaRemote"
   ```

   控制 token 写入 `%ProgramData%\PocaRemote\service.json`。之后控制台上线时由服务以 SYSTEM 在活动控制台会话启动 Sunshine；**服务未安装/不可用时自动回退旧的普通权限模式**，不会破坏现有部署。只看计划不改系统可加 `-DryRun`；手动卸载用 `-Uninstall`，卸载程序检测到服务时会自动请求一次 UAC 移除。安装脚本位于用户可写目录，管理员执行前请确认来源可信（长期需要签名/机器级安装器）。P3 的 Winlogon GDI 采集与输入桌面同步已随 Sunshine 实现：服务模式下串流中触发 UAC/锁屏应能看到并操作安全桌面；**本机非 SYSTEM，尚未做真机 UAC 验收**，请按第 8 步在测试机验证。

8. （可选，P1 + P3 验收）安装服务后确认 `sunshine.exe` 在任务管理器中以 `SYSTEM` 运行（控制台 `state.console.serviceMode=true`）。保持串流，在主机上触发 UAC（例如右键任意程序 → 以管理员身份运行），客户端应在 1–2 秒内显示 UAC 画面并可点击“是/否”；结束后回到普通桌面继续串流。再试一次锁屏（Win+L）确认能看到锁屏并输入密码。若失败，收集 Sunshine 日志中的 `Capturing secure desktop`、`Input thread attached to desktop`、`Failed to attach the input thread` 等行。未安装服务时行为保持旧模式（不显示 UAC 画面）。

> **串流受管理员保护的游戏（如原神）**：`YuanShen.exe` 等程序声明了 `requireAdministrator`，运行在高完整性级别；Windows 的 UIPI 会丢弃普通权限进程的模拟输入，表现为「桌面/记事本可以输入，游戏内键鼠无响应」。两种解决方式：① 从**管理员权限**的 PowerShell 启动被控端（图形控制台的 `start-console.ps1` 默认会请求管理员权限，快捷方式经 `poca-launcher.exe --open` 调用，同意 UAC 后不会留下可见的 PowerShell 控制台窗口）；② 按上面第 7 步安装可选受保护服务（P1），由 SYSTEM 拉起 Sunshine，登录后无需再手动提权。开机自启为不弹 UAC 使用普通权限入口（`poca-launcher.exe --autostart` / `-NoElevate`）；未安装服务时，受保护游戏请在开机后手动以管理员身份重启一次控制台。

## 3. Android 主控接入

1. 安装 Android 主控 APK，在登录页填同一个 HTTPS 服务地址和账号。登录页可勾「记住密码」与「自动登录」：密码用 Android 系统密钥库加密保存（需 Android 6.0 及以上），只留在本机，下次打开 App 自动登录；登录失败（密码改了、网络不通）会停在登录页并给出原因，不会反复重试。点「退出」会清掉保存的密码与自动登录，换手机或清除应用数据后需要重新输入。
2. 进入设备列表，点选显示「在线」的 Windows 主机即可串流；主机已有运行中的应用时会恢复该应用。离线设备不可连接。

   > 如果 Windows 本机同时在使用（把平板/手机当本地多屏），先在控制台「设置 → 串流」关闭「音频接管」：关闭后串流不再把系统默认播放设备切到虚拟声卡，本机扬声器继续发声；设置在下一次串流生效。

3. 「管理设备」可移除本账号下在线或离线的设备（只影响自己的设备目录）。
4. 证书要求：两端都需要信任**账号服务**的证书。填域名时校验域名，填 IPv4 时校验证书中的 IP 地址；客户端不会为自签名服务跳过验证。**串流主机**的证书由账号服务下发，不需要手动信任 Sunshine 的证书。
5. 连接异常时：
   - 用登录页/设备页的「测试账号服务（不登录）」匿名读取一次 `/api/healthz`，报告时间与 HTTP 结果，用于区分网络、证书与服务端问题；
   - 设备列表请求失败先点「刷新设备」，不要重新输密码；
   - 报错会区分「账号登录」「设备列表」与未收到 HTTP 状态等阶段。

### 可选：用公网 IPv4 直接作为服务入口

- 需要为该 IP 签发受信证书（客户端会校验证书中的 IP 地址），然后 Android 填 `https://<public-ipv4>`、Windows 用同一地址启动。IP 入口与原域名入口共用账号库与设备目录。
- 一个设备登记到某个服务地址后不会自动迁移到另一个地址；要换入口时，先在原地址移除设备，再重新登记。不要手工修改 `device.json`。
- IP 入口的证书续期与安装细节见 [公网 IP 入口部署说明](../deploy/public-ip/README.md)。

## 4. 常见问题

| 现象 | 处理 |
|---|---|
| `-TestConnection` 提示「未收到 HTTP 响应」 | 账号服务不可达或证书不受信；换网络重试，确认 `https://` 根地址可直接访问、证书链完整 |
| 登录返回 `HTTP 401` | 账号或密码错误，或账号被禁用；找管理员确认 |
| 登录页提示地址无效 | 只填服务根地址（如 `https://poca.example.org:8443`），不要加 `/panel/` 等路径 |
| 被控端/主控端各自提示需要更新 | 两端用同一发布包更新；版本不一致时服务端会拒绝旧协议 |
| 设备显示离线 | 被控端进程未运行或连不上账号服务；看 `%LOCALAPPDATA%\PocaRemote\AccountHost` 下的日志 |
| 启动报端口占用 | 加 `-Port 48989` 换端口；不要停止已在运行的其它串流服务 |
| 登录后又要求登录 / 票据很快失效 | 确认系统时间准确、账号服务可达；重启用同一发布包的被控端，不要手工改状态目录里的令牌文件 |

## 5. 安全提示

- 账号服务必须走受信 HTTPS；管理写操作与设备目录要求有效的 Bearer 令牌。
- 设备令牌只返回一次，被控端用当前 Windows 用户的 DPAPI 保存；不要复制、导出或分享 `device.json`、`secret.key`、会话票据等文件。
- 主控端「记住密码」用 Android 系统密钥库加密保存，不写明文、不同步到账号服务；共用设备请离开前点「退出」清掉保存的密码。
- 只开放必要端口；默认不需要也不建议对公网开放中继端口。
- 发现凭据泄漏时，立即在管理端移除对应设备并更换账号密码。
