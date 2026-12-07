#Requires -Version 7
<#
.SYNOPSIS
组装 PocaRemote Windows 被控端封包：Sunshine 运行时 + pocahost-agent + 本地控制台（含 Web 与托盘）
+ 内嵌 Node 运行时，产出便携 zip 与 NSIS 安装包，并写校验和。

.DESCRIPTION
输入是「已经构建好」的各组件产物，脚本本身不编译 Sunshine：
  host\Sunshine\cmake-build-win64\{sunshine.exe,assets\**}
Sunshine 需要的 MSYS2 运行时 DLL（若有）由 objdump 解析导入表后自动补进包里。
可用 -BuildAgent / -BuildConsole 让脚本顺手构建 Go 代理与控制台 Web。

产物（默认写到 dist\host）：
  PocaRemote-Host-<version>.zip              便携包（免安装，解压即用）
  PocaRemote-Host-<version>-Setup.exe        按用户安装的安装包（HKCU，无需管理员）
  SHA256SUMS.txt                             两个产物的 SHA-256

.EXAMPLE
pwsh tools\build-host-package.ps1
pwsh tools\build-host-package.ps1 -BuildAgent -BuildConsole -Version 0.1.0
pwsh tools\build-host-package.ps1 -SkipInstaller            # 只出便携 zip（无 NSIS 的机器）
pwsh tools\build-host-package.ps1 -NoNodeRuntime            # 依赖用户自备 Node.js 22+
#>
[CmdletBinding()]
param(
    [string]$Version,
    [string]$OutDir,
    [string]$SunshineBuild,
    [string]$AgentExe,
    # Sunshine 的虚拟屏 helper：必须与 sunshine.exe 同目录（poca_virtual.cpp 的 helper()）。
    [string]$GuardExe,
    [switch]$BuildAgent,
    [switch]$BuildConsole,
    [bool]$Strip = $true,
    [switch]$NoNodeRuntime,
    [string]$NodeRuntimeDir,
    [switch]$SkipInstaller,
    [string]$NsisExe,
    [switch]$KeepStage
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$root = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $root 'dist\host' }
$OutDir = [IO.Path]::GetFullPath($OutDir)
if (-not $Version) {
    $versionFile = Join-Path $root 'VERSION'
    if (-not (Test-Path -LiteralPath $versionFile)) { throw "缺少版本号：请传入 -Version 或补齐 $versionFile" }
    $Version = ([IO.File]::ReadAllText($versionFile)).Trim()
}
if ($Version -notmatch '^\d+\.\d+\.\d+([.-][0-9A-Za-z.]+)?$') { throw "版本号格式不合法：$Version（示例 0.1.0）" }

function Write-Step([string]$Text) { Write-Host "`n== $Text" -ForegroundColor Cyan }
function Write-Note([string]$Text) { Write-Host "   $Text" -ForegroundColor DarkGray }

function Resolve-Tool {
    param([string[]]$Candidates, [string]$What)
    foreach ($candidate in $Candidates) {
        if (-not $candidate) { continue }
        if (Test-Path -LiteralPath $candidate) { return (Resolve-Path -LiteralPath $candidate).Path }
        $command = Get-Command $candidate -ErrorAction SilentlyContinue
        if ($command) { return $command.Source }
    }
    throw "找不到$What。请安装后重试，或用参数指定路径。"
}

function Measure-File([string]$Path) { [math]::Round((Get-Item -LiteralPath $Path).Length / 1MB, 1) }

function Copy-Tree([string]$Source, [string]$Destination, [string[]]$ExcludeNames = @()) {
    $sourceRoot = (Resolve-Path -LiteralPath $Source).Path
    # Sunshine 的 build/assets 里 shaders 是指向上游 src_assets 的 junction，
    # 不跟随链接会漏掉 assets/shaders/directx/*.hlsl，运行期报 "Couldn't compile ... [0x80070003]"。
    try {
        $files = Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Force -FollowSymlink -ErrorAction Stop
    } catch {
        Write-Warning "跟随符号链接枚举失败，退回不跟随模式（可能导致 assets/shaders 缺失）：$($_.Exception.Message)"
        $files = Get-ChildItem -LiteralPath $sourceRoot -Recurse -File -Force
    }
    $files | ForEach-Object {
        $relative = $_.FullName.Substring($sourceRoot.Length).TrimStart('\', '/')
        $leaf = $_.Name
        foreach ($pattern in $ExcludeNames) { if ($leaf -like $pattern) { return } }
        $target = Join-Path $Destination $relative
        $parent = Split-Path -Parent $target
        [IO.Directory]::CreateDirectory($parent) | Out-Null
        Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    }
}

# ---------------------------------------------------------------- 1. 产物定位
Write-Step "校验输入产物"

$sunshineDir = if ($SunshineBuild) { [IO.Path]::GetFullPath($SunshineBuild) } else { Join-Path $root 'host\Sunshine\cmake-build-win64' }
$sunshineExe = Join-Path $sunshineDir 'sunshine.exe'
$sunshineAssets = Join-Path $sunshineDir 'assets'
foreach ($required in @($sunshineExe, (Join-Path $sunshineAssets 'apps.json'))) {
    if (-not (Test-Path -LiteralPath $required)) { throw "缺少 Sunshine 构建产物：$required（先跑 tools\sunshine_build_win.py）" }
}
Write-Note "Sunshine: $sunshineExe ($(Measure-File $sunshineExe) MB)"

# Sunshine 是 MinGW 构建：除系统 DLL 外，任何 MSYS2 里的导入都要随包运行。
# 用 objdump 读真实导入表，只打包能在 MSYS2 ucrt64\bin 找到的那些（系统 DLL 不在那里），
# 避免把整个运行时目录或者已经不再需要的 DLL 塞进包里。
function Get-SunshineRuntimeDlls {
    param([string]$Exe, [string]$BuildDir)
    $msysRoot = if ($env:MSYS2_ROOT) { $env:MSYS2_ROOT } else { 'C:\msys64' }
    $msysBin = Join-Path $msysRoot 'ucrt64\bin'
    $dlls = @()

    $objdump = @(
        (Join-Path $msysBin 'objdump.exe'),
        'objdump'
    ) | Where-Object { $_ -and ((Test-Path -LiteralPath $_) -or (Get-Command $_ -ErrorAction SilentlyContinue)) } |
        Select-Object -First 1

    if ($objdump) {
        $imports = & $objdump -p $Exe 2>$null |
            Select-String -Pattern 'DLL Name:\s*(.+)$' |
            ForEach-Object { $_.Matches[0].Groups[1].Value.Trim() }
        foreach ($name in $imports) {
            $candidate = Join-Path $msysBin $name
            if (Test-Path -LiteralPath $candidate) { $dlls += $candidate }
        }
    } else {
        Write-Warning "未找到 objdump，改为按旧约定查找 zlib1.dll；若 sunshine.exe 仍依赖其他 MSYS2 DLL，安装包会缺文件。"
        $legacy = Join-Path $BuildDir 'zlib1.dll'
        if (Test-Path -LiteralPath $legacy) { $dlls += $legacy }
    }
    return @($dlls | Sort-Object -Unique)
}

$webDir = Join-Path $root 'host\poca-console\web'
$webDist = Join-Path $webDir 'dist'
if ($BuildConsole) {
    Write-Step '构建控制台 Web'
    $pnpm = Resolve-Tool -Candidates @($env:POCA_PNPM, 'pnpm', 'pnpm.cmd') -What ' pnpm（或用 -SkipBuildConsole 复用已构建的 web\dist）'
    & $pnpm -C $webDir install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'pnpm install 失败' }
    & $pnpm -C $webDir build
    if ($LASTEXITCODE -ne 0) {
        # 类型检查（tsc -b）在某些 Windows/原生 TS 组合下会因可执行文件定位失败而崩；
        # 门禁 CI 已在 Linux 上做类型检查，封包环节允许显式开启纯 vite 回退。
        if ($env:POCA_FALLBACK_VITE -eq '1') {
            Write-Warning '前端类型检查失败；POCA_FALLBACK_VITE=1，退化为纯 vite 构建（类型检查由门禁 CI 负责）。'
            & $pnpm -C $webDir exec vite build
            if ($LASTEXITCODE -ne 0) { throw 'pnpm build 失败（vite 回退也失败）' }
        } else {
            throw 'pnpm build 失败'
        }
    }
}
if (-not (Test-Path -LiteralPath (Join-Path $webDist 'index.html'))) {
    throw "缺少控制台前端产物：$webDist（去掉 -BuildConsole 前先执行 pnpm -C host\poca-console\web build）"
}
if (-not (Test-Path -LiteralPath (Join-Path $webDist 'brand-icon.svg'))) {
    throw "控制台前端产物缺少品牌资源：先执行 python tools\generate-icons.py 再构建前端"
}

if (-not $AgentExe) { $AgentExe = Join-Path $root 'host\pocahost-agent\pocahost-agent.exe' }
if ($BuildAgent) {
    Write-Step '构建 pocahost-agent'
    $go = Resolve-Tool -Candidates @($env:POCA_GO, (Join-Path $root 'tools\go\bin\go.exe'), 'go') -What ' go 工具链'
    Push-Location (Join-Path $root 'host\pocahost-agent')
    try {
        & $go build -trimpath -ldflags '-s -w' -o $AgentExe ./cmd/pocahost-agent
        if ($LASTEXITCODE -ne 0) { throw 'go build 失败（pocahost-agent）' }
    } finally { Pop-Location }
}
$AgentExe = [IO.Path]::GetFullPath($AgentExe)
if (-not (Test-Path -LiteralPath $AgentExe)) { throw "缺少 pocahost-agent.exe：$AgentExe" }

# Sunshine 虚拟屏 helper 必须与 sunshine.exe 同目录（poca_virtual.cpp 的 helper() 按自身
# exe 目录解析 poca-display-guard.exe）。缺它时虚拟/隐私显示会静默不可用，因此封包阶段
# 直接报错；服务模式会把该文件与 sunshine.exe 一起复制到 %ProgramFiles%\PocaRemote。
if (-not $GuardExe) {
    # 显式建数组：管道只匹配到一个候选时 PowerShell 会退化成标量，
    # Set-StrictMode 下再取 .Count 会抛 “property 'Count' cannot be found”。
    $guardCandidates = @()
    foreach ($candidate in @(
        $env:POCA_GUARD_EXE,
        (Join-Path $root 'dist\guard-326-build\poca-display-guard.exe'),
        (Join-Path $root 'dist\m1\PocaRemote-Windows-Host-326\poca-display-guard.exe'),
        (Join-Path $root 'dist\m1\poca-display-guard.exe'),
        (Join-Path $sunshineDir 'poca-display-guard.exe')
    )) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { $guardCandidates += $candidate }
    }
    if ($guardCandidates.Count -eq 0) {
        throw "缺少 poca-display-guard.exe（Sunshine 虚拟屏 helper）。请用 -GuardExe 或 POCA_GUARD_EXE 指定；默认候选：dist\guard-326-build\poca-display-guard.exe、dist\m1\PocaRemote-Windows-Host-326\poca-display-guard.exe"
    }
    $GuardExe = $guardCandidates[0]
}
$GuardExe = [IO.Path]::GetFullPath($GuardExe)
if (-not (Test-Path -LiteralPath $GuardExe)) { throw "缺少 poca-display-guard.exe：$GuardExe" }
Write-Note "虚拟屏 helper: $GuardExe ($(Measure-File $GuardExe) MB)"

$iconPath = Join-Path $root 'assets\branding\windows\poca.ico'
$trayIcon = Join-Path $root 'host\poca-console\brand\poca-tray-32.png'
foreach ($required in @($iconPath, $trayIcon)) {
    if (-not (Test-Path -LiteralPath $required)) { throw "缺少品牌资源：$required（执行 python tools\generate-icons.py）" }
}

# ---------------------------------------------------------------- 2. Node 运行时
$nodeStage = $null
if (-not $NoNodeRuntime) {
    Write-Step '准备内嵌 Node 运行时'
    $runtimeSpec = Get-Content -LiteralPath (Join-Path $root 'tools\node-runtime.json') -Raw | ConvertFrom-Json
    $cache = if ($NodeRuntimeDir) { [IO.Path]::GetFullPath($NodeRuntimeDir) } else { Join-Path $root '.work\node-runtime' }
    [IO.Directory]::CreateDirectory($cache) | Out-Null
    $zipPath = Join-Path $cache $runtimeSpec.file
    $url = "https://nodejs.org/dist/v$($runtimeSpec.version)/$($runtimeSpec.file)"
    $needDownload = $true
    if (Test-Path -LiteralPath $zipPath) {
        $actual = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -eq $runtimeSpec.sha256.ToLowerInvariant()) {
            $needDownload = $false
            Write-Note "复用缓存：$zipPath"
        } else {
            Write-Note "缓存校验失败，重新下载（实际 $actual）"
        }
    }
    if ($needDownload) {
        Write-Note "下载 $url"
        $partial = "$zipPath.part"
        if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
        Invoke-WebRequest -Uri $url -OutFile $partial -UseBasicParsing -TimeoutSec 900
        $actual = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $runtimeSpec.sha256.ToLowerInvariant()) {
            Remove-Item -LiteralPath $partial -Force
            throw "Node 运行时校验失败：期望 $($runtimeSpec.sha256)，实际 $actual"
        }
        Move-Item -LiteralPath $partial -Destination $zipPath -Force
    }
    $extract = Join-Path $cache ("v" + $runtimeSpec.version)
    if (-not (Test-Path -LiteralPath (Join-Path $extract 'node.exe'))) {
        if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
        Expand-Archive -LiteralPath $zipPath -DestinationPath $extract -Force
        $inner = Join-Path $extract ("node-v" + $runtimeSpec.version + "-win-x64")
        if (Test-Path -LiteralPath $inner) {
            Get-ChildItem -LiteralPath $inner -Force | Move-Item -Destination $extract -Force
            Remove-Item -LiteralPath $inner -Recurse -Force
        }
    }
    $nodeStage = Join-Path $extract 'node.exe'
    if (-not (Test-Path -LiteralPath $nodeStage)) { throw "解包后缺少 node.exe：$extract" }
    $nodeVersion = (& $nodeStage --version).Trim()
    Write-Note "Node $nodeVersion（$([math]::Round((Get-Item -LiteralPath $nodeStage).Length / 1MB, 1)) MB）"
}

# ---------------------------------------------------------------- 3. 组装目录
Write-Step "组装封包目录（$Version）"
[IO.Directory]::CreateDirectory($OutDir) | Out-Null
$stage = Join-Path $OutDir '_stage\PocaRemote'
if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
[IO.Directory]::CreateDirectory($stage) | Out-Null

# 3.1 Sunshine 运行时
$sunshineTarget = Join-Path $stage 'sunshine.exe'
Copy-Item -LiteralPath $sunshineExe -Destination $sunshineTarget -Force
Copy-Tree -Source $sunshineAssets -Destination (Join-Path $stage 'assets')
$runtimeDlls = @(Get-SunshineRuntimeDlls -Exe $sunshineTarget -BuildDir $sunshineDir)
foreach ($dll in $runtimeDlls) {
    Copy-Item -LiteralPath $dll -Destination (Join-Path $stage (Split-Path -Leaf $dll)) -Force
}
if ($runtimeDlls.Count) {
    Write-Note ("随包运行时 DLL：" + (($runtimeDlls | ForEach-Object { Split-Path -Leaf $_ }) -join ', '))
} else {
    Write-Note 'sunshine.exe 不依赖额外的 MSYS2 DLL（全部静态链接）'
}
# 虚拟屏 helper：Sunshine 从自身 exe 所在目录加载 poca-display-guard.exe。
Copy-Item -LiteralPath $GuardExe -Destination (Join-Path $stage 'poca-display-guard.exe') -Force
Write-Note '已随包放置 poca-display-guard.exe（与 sunshine.exe 同目录）'

if ($Strip) {
    $stripTool = $null
    foreach ($candidate in @($env:POCA_STRIP, (Join-Path ($env:MSYS2_ROOT ?? 'C:\msys64') 'ucrt64\bin\strip.exe'), 'strip')) {
        if (-not $candidate) { continue }
        if (Test-Path -LiteralPath $candidate) { $stripTool = (Resolve-Path -LiteralPath $candidate).Path; break }
        $command = Get-Command $candidate -ErrorAction SilentlyContinue
        if ($command) { $stripTool = $command.Source; break }
    }
    if ($stripTool) {
        $before = Measure-File $sunshineTarget
        & $stripTool -s $sunshineTarget
        if ($LASTEXITCODE -ne 0) { Write-Warning "strip 失败，保留未裁剪的 sunshine.exe" }
        else { Write-Note "sunshine.exe 裁剪 $before MB → $(Measure-File $sunshineTarget) MB" }
    } else {
        Write-Warning '未找到 strip.exe，跳过裁剪（安装包会大很多）。设 POCA_STRIP 指向 MSYS2 的 strip。'
    }
}

# 3.2 账号代理与启动脚本
Copy-Item -LiteralPath $AgentExe -Destination (Join-Path $stage 'pocahost-agent.exe') -Force
foreach ($script in @('start-account-host.ps1', 'start-ip-host.ps1')) {
    Copy-Item -LiteralPath (Join-Path $root "tools\$script") -Destination (Join-Path $stage $script) -Force
}

# 3.3 本地控制台（守护 + Web + 托盘 + 品牌资源）
$consoleTarget = Join-Path $stage 'poca-console'
[IO.Directory]::CreateDirectory($consoleTarget) | Out-Null
foreach ($file in @('start-console.ps1', 'tray.ps1', 'console-window.ps1', 'README.md')) {
    Copy-Item -LiteralPath (Join-Path $root "host\poca-console\$file") -Destination (Join-Path $consoleTarget $file) -Force
}
Copy-Tree -Source (Join-Path $root 'host\poca-console\daemon') -Destination (Join-Path $consoleTarget 'daemon')
Copy-Tree -Source $webDist -Destination (Join-Path $consoleTarget 'web\dist')
Copy-Tree -Source (Join-Path $root 'host\poca-console\brand') -Destination (Join-Path $consoleTarget 'brand')

# 3.4 Node 运行时
if ($nodeStage) {
    $runtimeTarget = Join-Path $stage 'runtime'
    [IO.Directory]::CreateDirectory($runtimeTarget) | Out-Null
    Copy-Item -LiteralPath $nodeStage -Destination (Join-Path $runtimeTarget 'node.exe') -Force
    $nodeLicense = Join-Path (Split-Path -Parent $nodeStage) 'LICENSE'
    if (Test-Path -LiteralPath $nodeLicense) {
        Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $runtimeTarget 'LICENSE-node.txt') -Force
    }
}

# 3.5 静默 GUI 启动器（桌面/开始菜单快捷方式、安装完成页与开机自启的入口）
Write-Step '构建静默启动器 poca-launcher'
# 优先 PATH 里的 go（CI 用 actions/setup-go），开发机通常只有仓库自带的 tools\go。
$go = Resolve-Tool -Candidates @($env:POCA_GO, 'go', (Join-Path $root 'tools\go\bin\go.exe')) `
    -What ' go 工具链（安装 Go 1.24+，或使用仓库自带的 tools\go\bin\go.exe）'
$launcherTarget = Join-Path $stage 'poca-launcher.exe'
Push-Location (Join-Path $root 'host\poca-launcher')
try {
    # -H windowsgui：GUI 子系统，双击/自启都不创建控制台窗口；-s -w 与代理保持一致。
    & $go build -trimpath -ldflags '-H windowsgui -s -w' -o $launcherTarget .
    if ($LASTEXITCODE -ne 0) { throw 'go build 失败（poca-launcher）' }
} finally { Pop-Location }
Write-Note "poca-launcher.exe · $(Measure-File $launcherTarget) MB"

# 3.5b 受保护服务（P1，可选安装）：poca-host-svc.exe 与安装脚本随包。用户勾选安装包
# 里的服务组件时，NSIS 通过 poca-launcher --install-service 请求一次 UAC 并执行该脚本；
# 不勾选时普通安装仍然完全无 UAC，脚本也保留给管理员手动执行。
Write-Step '构建受保护服务 poca-host-svc'
$serviceTarget = Join-Path $stage 'poca-host-svc.exe'
Push-Location (Join-Path $root 'host\poca-host-svc')
try {
    & $go build -trimpath -ldflags '-s -w' -o $serviceTarget ./cmd/poca-host-svc
    if ($LASTEXITCODE -ne 0) { throw 'go build 失败（poca-host-svc）' }
} finally { Pop-Location }
$serviceScript = Join-Path $root 'tools\install-host-service.ps1'
if (-not (Test-Path -LiteralPath $serviceScript)) { throw "缺少受保护服务安装脚本：$serviceScript" }
$firewallScript = Join-Path $root 'tools\host-firewall.ps1'
if (-not (Test-Path -LiteralPath $firewallScript)) { throw "缺少局域网直连防火墙脚本：$firewallScript" }
[IO.Directory]::CreateDirectory((Join-Path $stage 'tools')) | Out-Null
Copy-Item -LiteralPath $serviceScript -Destination (Join-Path $stage 'tools\install-host-service.ps1') -Force
Copy-Item -LiteralPath $firewallScript -Destination (Join-Path $stage 'tools\host-firewall.ps1') -Force
Write-Note "poca-host-svc.exe · $(Measure-File $serviceTarget) MB（勾选服务组件时安装包会请求一次 UAC；脚本也可手动运行）"

# 3.6 文档、许可证与图标
[IO.Directory]::CreateDirectory((Join-Path $stage 'docs')) | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'docs\host-quickstart.md') -Destination (Join-Path $stage 'docs\host-quickstart.md') -Force
foreach ($file in @('LICENSE', 'THIRD-PARTY-NOTICES.md', 'SECURITY.md')) {
    Copy-Item -LiteralPath (Join-Path $root $file) -Destination (Join-Path $stage $file) -Force
}
Copy-Item -LiteralPath $iconPath -Destination (Join-Path $stage 'PocaRemote.ico') -Force
Set-Content -LiteralPath (Join-Path $stage 'VERSION') -Value $Version -Encoding utf8 -NoNewline

$readme = @"
PocaRemote 被控端 $Version
================================

这台 Windows 机器作为被控端，Android 客户端作为主控端；两端登录同一个自建账号服务。

目录内容
  poca-launcher.exe          静默启动器（无控制台窗口）：--open / --autostart / --stop
  poca-host-svc.exe          受保护服务（可选 P1）：以 SYSTEM 在活动控制台会话启动 Sunshine
  poca-display-guard.exe     Sunshine 虚拟屏 helper（必须与 sunshine.exe 同目录，勿单独移动）
  sunshine.exe / assets\     Sunshine 运行时（GPL-3.0，见 THIRD-PARTY-NOTICES.md）
  pocahost-agent.exe         账号代理（设备登记与会话授权）
  poca-console\              本地控制台：守护、Web 界面与托盘
  runtime\node.exe           控制台自带 Node 运行时，无需另装 Node.js
  docs\host-quickstart.md    部署与使用说明（先读这篇）
  tools\install-host-service.ps1  受保护服务安装/卸载脚本（安装包勾选服务时自动提权执行）
  tools\host-firewall.ps1    局域网直连的防火墙放行/撤销脚本（安装包勾选直连时自动提权执行）
  start-account-host.ps1     命令行启动方式（可选，控制台已覆盖）

怎么启动
  1. 双击「PocaRemote 控制台」快捷方式（内部是 poca-launcher.exe --open）。
     需要管理员权限的游戏会弹一次 UAC；同意后不会再留下 PowerShell 控制台窗口。
     命令行等价：.\poca-launcher.exe --open
     （poca-console\start-console.ps1 仍可单独运行，主要用于调试/开发。）
  2. 在控制台窗口的「设置」里填账号服务地址并登录；控制台会拉起 Sunshine 与账号代理。
  3. 关闭窗口不等于退出：托盘常驻。托盘菜单可重新打开主界面、查看状态或退出程序。
  4. 停止：.\poca-launcher.exe --stop（不弹 UAC，托盘与窗口一起退出）

开机自启
  安装包不再创建「启动」文件夹快捷方式（旧版那条会在登录时弹 UAC）。在控制台
  「设置 → 开机自启」里打开「随 Windows 启动」即写入 HKCU Run，指向
  poca-launcher.exe --autostart：普通权限、不弹 UAC。需要开机即高完整性时，
  可勾选安装包里的「受保护服务模式」（会请求一次 UAC），之后由 SYSTEM 服务拉起
  Sunshine；未安装服务时受保护游戏仍需在开机后手动以管理员身份启动一次控制台。

日志与数据（不写进安装目录）
  %LOCALAPPDATA%\PocaRemote\Console\daemon.log   控制台守护日志
  %LOCALAPPDATA%\PocaRemote\Console\launcher.log 启动器自身错误（启动器无法弹窗时看这里）
  %LOCALAPPDATA%\PocaRemote\AccountHost\         设备凭据与会话状态（含本机账号令牌）

受保护服务模式（可选，P1）
  默认不启用。安装向导里勾选「受保护服务模式」后，安装程序会请求一次管理员授权（UAC），
  自动安装并启动 PocaHostSvc；不需要时不要勾选，普通安装完全无 UAC。
  也可在管理员 PowerShell 里手动执行：
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<安装根目录>\tools\install-host-service.ps1" -SourceDir "<安装根目录>"
  受保护文件复制到 %ProgramFiles%\PocaRemote，控制 token 在
  %ProgramData%\PocaRemote\service.json。卸载时卸载程序同样会请求一次 UAC 自动移除服务；
  未安装/不可用时控制台自动回退旧模式（当前用户权限拉起 Sunshine）。服务模式配合
  0.1.9 的 Winlogon 采集/输入，可在串流中显示并操作 UAC/锁屏；真机验收仍需完成。

局域网直连（可选）
  主控端与被控端在同一局域网时会优先直连，延迟比账号服务中继低。Windows 防火墙默认
  丢弃入站连接，所以安装向导里勾选「允许局域网直连」（请求一次 UAC）会写入入站规则：
  TCP 47984/47989/47990/48010 与 UDP 47998-48002，只对本产品的程序、只对
  专用网络生效。漏勾了可以随时补（管理员 PowerShell）：
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<安装根目录>\tools\host-firewall.ps1" -Install
  撤销同一脚本加 -Remove；只看现状加 -Status（不需要管理员）。手机与被控端必须在
  同一网段，且该网段没有开启 AP 隔离，否则仍然只能走中继。

许可证
  本项目自有代码 GPL-3.0-or-later；上游 Sunshine 为 GPL-3.0-only，详见 LICENSE 与
  THIRD-PARTY-NOTICES.md。分发二进制时请同时提供对应源码（见仓库文档 release-process.md）。
"@
Set-Content -LiteralPath (Join-Path $stage 'README.txt') -Value $readme -Encoding utf8

# 3.7 交付前自检
Write-Step '自检封包内容'
$expected = @(
    'poca-launcher.exe', 'poca-host-svc.exe', 'tools\install-host-service.ps1', 'tools\host-firewall.ps1',
    'poca-display-guard.exe', 'sunshine.exe', 'assets\apps.json', 'pocahost-agent.exe',
    'poca-console\start-console.ps1', 'poca-console\tray.ps1', 'poca-console\daemon\main.mjs',
    'poca-console\web\dist\index.html', 'poca-console\web\dist\favicon.svg',
    'poca-console\brand\poca-tray-32.png', 'docs\host-quickstart.md', 'LICENSE',
    'THIRD-PARTY-NOTICES.md', 'PocaRemote.ico', 'README.txt', 'VERSION'
)
if ($nodeStage) { $expected += 'runtime\node.exe' }
# Sunshine 运行期必需资产：缺 shaders 会在平台初始化时报
# "Couldn't compile [assets/shaders/directx/...] [0x80070003]" / "Platform failed to initialize"。
$runtimeAssets = @(
    'assets\shaders\directx\convert_yuv420_packed_uv_type0_ps.hlsl',
    'assets\shaders\directx\convert_yuv420_packed_uv_type0_vs.hlsl',
    'assets\web\index.html'
)
$missingAssets = @($runtimeAssets | Where-Object { -not (Test-Path -LiteralPath (Join-Path $stage $_)) })
if ($missingAssets.Count) {
    throw ("封包缺少 Sunshine 运行期资产（会导致 Platform failed to initialize）：`n  " + ($missingAssets -join "`n  "))
}
$missing = @($expected | Where-Object { -not (Test-Path -LiteralPath (Join-Path $stage $_)) })
if ($missing.Count) { throw ("封包缺少文件：`n  " + ($missing -join "`n  ")) }
$files = @(Get-ChildItem -LiteralPath $stage -Recurse -File -Force)
$totalMb = [math]::Round((($files | Measure-Object -Property Length -Sum).Sum) / 1MB, 1)
Write-Note "$($files.Count) 个文件 · $totalMb MB"

# ---------------------------------------------------------------- 4. 便携 zip
Write-Step '生成便携 zip'
$zipPath = Join-Path $OutDir "PocaRemote-Host-$Version.zip"
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zipPath, [IO.Compression.CompressionLevel]::Optimal, $false)
Write-Note "$(Split-Path -Leaf $zipPath) · $(Measure-File $zipPath) MB"

# ---------------------------------------------------------------- 5. 安装包
$installerPath = $null
if (-not $SkipInstaller) {
    Write-Step '生成 NSIS 安装包'
    $nsis = Resolve-Tool -What ' makensis（NSIS 3）' -Candidates @(
        $NsisExe,
        $env:POCA_MAKENSIS,
        (Join-Path ($env:MSYS2_ROOT ?? 'C:\msys64') 'ucrt64\bin\makensis.exe'),
        'C:\Program Files (x86)\NSIS\makensis.exe',
        'C:\Program Files\NSIS\makensis.exe',
        'makensis'
    )
    Write-Note "makensis: $nsis"
    # NSIS 的 VIProductVersion 必须是四段纯数字；把 0.1.0 这类语义化版本补成 0.1.0.0。
    $numeric = (($Version -split '[-+]')[0] -split '\.')
    while ($numeric.Count -lt 4) { $numeric += '0' }
    $viVersion = ($numeric[0..3] -join '.')
    & $nsis /V2 "/DSTAGE=$stage" "/DOUTDIR=$OutDir" "/DVERSION=$Version" "/DVI_VERSION=$viVersion" "/DICON=$iconPath" `
        (Join-Path $root 'deploy\nsis\pocaremote-host.nsi')
    if ($LASTEXITCODE -ne 0) { throw "NSIS 打包失败（exit $LASTEXITCODE）" }
    $installerPath = Join-Path $OutDir "PocaRemote-Host-$Version-Setup.exe"
    if (-not (Test-Path -LiteralPath $installerPath)) { throw "NSIS 没有产出安装包：$installerPath" }
    Write-Note "$(Split-Path -Leaf $installerPath) · $(Measure-File $installerPath) MB"
}

# ---------------------------------------------------------------- 6. 校验和
Write-Step '写校验和'
$lines = @()
foreach ($file in @($zipPath, $installerPath)) {
    if (-not $file) { continue }
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    $lines += "$hash  $(Split-Path -Leaf $file)"
}
$sumsPath = Join-Path $OutDir 'SHA256SUMS.txt'
Set-Content -LiteralPath $sumsPath -Value ($lines -join "`n") -Encoding utf8
$lines | ForEach-Object { Write-Note $_ }

if (-not $KeepStage) { Remove-Item -LiteralPath (Join-Path $OutDir '_stage') -Recurse -Force }
Write-Host "`n完成：$OutDir" -ForegroundColor Green
