# poca-launcher（静默 GUI 启动器）

`poca-launcher.exe` 是 PocaRemote Windows 被控端的**入口程序**：安装根目录下的桌面/开始菜单快捷方式、安装完成页与开机自启都指向它，而不是直接指向 Windows PowerShell 5.1。

它解决的是「双击控制台先闪一个 PowerShell 窗口」：启动器本身是 GUI 子系统的 Go 程序（`-H windowsgui`），启动时没有控制台；它再用 `CREATE_NO_WINDOW` 拉起 `poca-console\start-console.ps1`，因此子进程也不会创建控制台窗口。需要高完整性（原神等 `requireAdministrator` 游戏）时，仍然由 `start-console.ps1` 发起一次 UAC，提权副本也带 `-WindowStyle Hidden`。

## 用法

| 命令 | 作用 | UAC |
|---|---|---|
| `poca-launcher.exe --open` | 启动或激活控制台（默认，无参数同义） | 可能请求一次（脚本自提权） |
| `poca-launcher.exe --autostart` | 登录自启：附加 `-NoElevate` | 不请求 |
| `poca-launcher.exe --stop` | 停止守护、托盘与主界面窗口：附加 `-NoElevate -Stop` | 不请求 |
| `poca-launcher.exe --install-service` | 安装向导勾选服务组件时使用：请求一次 UAC，隐藏执行 `tools\install-host-service.ps1` | 请求一次 |
| `poca-launcher.exe --uninstall-service` | 卸载程序检测到服务时使用：请求一次 UAC，隐藏执行 `install-host-service.ps1 -Uninstall` | 请求一次 |
| `poca-launcher.exe --allow-lan` | 安装向导勾选「允许局域网直连」时使用：请求一次 UAC，隐藏执行 `tools\host-firewall.ps1 -Install` | 请求一次 |
| `poca-launcher.exe --deny-lan` | 卸载程序撤销直连放行时使用：请求一次 UAC，隐藏执行 `host-firewall.ps1 -Remove` | 请求一次 |

参数只能七选一；位置参数与未知参数会弹错误提示并以非零退出码结束。`--install-service`/`--uninstall-service`/`--allow-lan`/`--deny-lan` 返回脚本退出码；用户取消 UAC 返回 `1223`，供 NSIS 显示“已取消授权”而不是让用户手打命令。

- **路径解析**：脚本固定解析为 `<启动器所在目录>\poca-console\start-console.ps1`。启动器的当前工作目录不影响解析。
- **缺少脚本**：写 `launcher.log` 并以退出码 `2` 退出；`--open`/`--stop` 会额外弹一个 MessageBox 说明安装不完整，`--autostart` 不弹窗（登录时没人点）。
- **同步/异步**：`--stop` 等待子进程结束并返回其退出码，安装包升级/卸载依赖这一点确认控制台下线后再覆盖文件；`--open`/`--autostart` 拉起后立即返回。
- **日志**（都在 `%LOCALAPPDATA%\PocaRemote\Console\`，与守护日志同目录）：
  - `launcher.log`：启动器自身的参数错误、缺少脚本、启动失败（≤256 KB，自动重建）；
  - `launcher-child.log`：隐藏运行的 PowerShell 子进程的 stdout/stderr（≤256 KB）。

## 构建

只依赖 Go 标准库（`go.mod` 无任何 require）：

```powershell
cd host\poca-launcher
go build -trimpath -ldflags "-H windowsgui -s -w" -o poca-launcher.exe .
```

没有 `go` 时可使用仓库自带的 `tools\go\bin\go.exe`；安装包封包脚本 `tools\build-host-package.ps1` 会自动构建并把 `poca-launcher.exe` 放到封包根目录。

## 边界（P0）

- 正常启动/停止路径不安装服务、计划任务或驱动；登录自启仍是 HKCU Run 的普通权限进程（控制台「设置 → 开机自启」维护，优先指向 `poca-launcher.exe --autostart`）。
- `--install-service`/`--uninstall-service` 是**安装/卸载专用入口**：只有用户在安装向导勾选服务组件或运行卸载器时才会被调用；不会在登录/日常启动时触发 UAC。
- 安装包不再创建「启动」文件夹快捷方式；旧版本残留的 `PocaRemote 控制台.lnk` 会在安装/升级/卸载时显式删除。
- **无人值守 + 高完整性**由可选 P1 服务提供：安装向导勾选后请求一次 UAC 安装 `PocaHostSvc`，之后登录自启由普通权限控制台通过回环协议让 SYSTEM 服务拉起 Sunshine；未安装服务时受保护游戏仍需手动以管理员身份启动一次控制台。P3 的 Winlogon 采集/输入已随 Sunshine 实现；P2 的安全桌面检测/本机提示只提示，不采集/注入。
- 提权副本仍由 `powershell.exe` 承载（脚本自提权），控制台窗口已隐藏，但 UAC 同意框本身仍会出现在安全桌面上——这是 Windows 的桌面隔离，不是本启动器能消除的。
