# 启动 PocaRemote 被控端控制台：本地 Node 守护 + 托盘 + Edge 应用窗口。
# 注意：本文件必须保存为 UTF-8 with BOM；Windows PowerShell 5.1 会按 ANSI 读取无 BOM 的 UTF-8。
# 用法：
#   .\start-console.ps1                  # 默认端口 47800，构建前端后启动守护/托盘并打开窗口
#   .\start-console.ps1 -DryRun          # 模拟模式（不启动真实 Sunshine/代理，用于演示/验收 UI）
#   .\start-console.ps1 -NoWindow        # 只起守护与托盘，不打开窗口（托盘里可随时打开主界面）
#   .\start-console.ps1 -NoTray          # 不启动托盘（只起守护；配合 -NoWindow 做后台服务）
#   .\start-console.ps1 -Stop            # 优雅停止守护（含下线），并关闭托盘与窗口（-Stop 不再请求提权）
#   .\start-console.ps1 -NoElevate       # 不请求管理员权限（默认会请求：原神等 requireAdministrator 游戏需要高完整性进程注入输入）
# 安装版的快捷方式/自启走 poca-launcher.exe（GUI 子系统，用 CREATE_NO_WINDOW 起本脚本，不创建控制台窗口）。
[CmdletBinding()]
param(
    [int]$Port = 47800,
    [switch]$DryRun,
    [switch]$NoWindow,
    [switch]$NoBuild,
    [switch]$NoTray,
    [switch]$Stop,
    [switch]$NoElevate,
    [string]$BinDir,
    [string]$NodeExe = 'node',
    [string]$DataDir
)
$ErrorActionPreference = 'Stop'

# 原神等 requireAdministrator 游戏运行在高完整性级别；Windows UIPI 会丢弃中完整性进程的 SendInput。
# 被控端（Sunshine）由本脚本拉起，因此在启动控制台时统一请求管理员权限，让 Sunshine 也以高完整性运行。
# 已提权时不会再请求；-DryRun 不启动真实被控端、-Stop 只做下线清理，两者都不需要提权。
function Test-IsElevated {
    try {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        return (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole(
            [Security.Principal.WindowsBuiltInRole]::Administrator)
    } catch {
        return $false
    }
}

if (!$NoElevate -and !$DryRun -and !$Stop -and !(Test-IsElevated)) {
    # 提权副本必须隐藏：它是控制台子系统程序，-WindowStyle Hidden 让 UAC 同意后不再持续显示 PowerShell 窗口。
    $relaunchArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $PSCommandPath)
    foreach ($name in $PSBoundParameters.Keys) {
        if ($name -eq 'NoElevate') { continue }
        $value = $PSBoundParameters[$name]
        if ($value -is [switch]) {
            if ($value.IsPresent) { $relaunchArgs += @("-$name") }
        } else {
            $relaunchArgs += @("-$name", [string]$value)
        }
    }
    $relaunchText = (($relaunchArgs | ForEach-Object {
        if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
    }) -join ' ')
    # 不让子进程继承本机的 PS 7 模块目录（托盘脚本要用 Windows PowerShell 5.1）。
    $savedModulePath = $env:PSModulePath
    $savedPSHome = $env:PSHOME
    try {
        Remove-Item Env:\PSModulePath -ErrorAction SilentlyContinue
        Remove-Item Env:\PSHOME -ErrorAction SilentlyContinue
        Write-Host '正在请求管理员权限（串流原神等管理员权限游戏需要；取消则仍以普通权限启动，游戏内输入可能无效）…'
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $relaunchText | Out-Null
        return
    } catch {
        Write-Warning "未获得管理员权限，继续以普通权限启动：$($_.Exception.Message)"
    } finally {
        if ($null -ne $savedModulePath) { $env:PSModulePath = $savedModulePath } else { Remove-Item Env:\PSModulePath -ErrorAction SilentlyContinue }
        if ($null -ne $savedPSHome) { $env:PSHOME = $savedPSHome } else { Remove-Item Env:\PSHOME -ErrorAction SilentlyContinue }
    }
}

$here = $PSScriptRoot
$repo = (Resolve-Path -LiteralPath (Join-Path $here '..\..')).Path
# 安装包把 Node 运行时放在安装根下的 runtime\ 目录；优先用它，免去用户安装 Node。
if ($NodeExe -eq 'node') {
    $bundledNode = Join-Path $here '..\runtime\node.exe'
    if (Test-Path -LiteralPath $bundledNode) { $NodeExe = (Resolve-Path -LiteralPath $bundledNode).Path }
}
$daemon = Join-Path $here 'daemon\main.mjs'
$webDir = Join-Path $here 'web'
$dist = Join-Path $webDir 'dist'
if (!$DataDir) { $DataDir = Join-Path $env:LOCALAPPDATA 'PocaRemote\Console' }
$DataDir = [IO.Path]::GetFullPath($DataDir)
[IO.Directory]::CreateDirectory($DataDir) | Out-Null
$pidFile = Join-Path $DataDir 'console.pid'
$trayPidFile = Join-Path $DataDir 'tray.pid'
$logFile = Join-Path $DataDir 'daemon.log'
. (Join-Path $here 'console-window.ps1')

function Get-ProcessFromPidFile([string]$File, [string]$NamePattern) {
    if (!(Test-Path -LiteralPath $File)) { return $null }
    $raw = (Get-Content -Raw -LiteralPath $File -ErrorAction SilentlyContinue).Trim()
    if (!$raw) { return $null }
    $id = 0
    if (![int]::TryParse($raw, [ref]$id)) { return $null }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (!$proc) { return $null }
    if ($NamePattern -and $proc.ProcessName -notmatch $NamePattern) { return $null }
    return $proc
}

function Get-ConsoleProcess { return (Get-ProcessFromPidFile $pidFile '^(node|nodejs)$') }
function Get-TrayProcess { return (Get-ProcessFromPidFile $trayPidFile '^(powershell|pwsh)$') }

# Start-Process 不会替数组元素补引号；带空格的路径必须自己转成命令行参数。
function ConvertTo-ArgumentText([string]$Value) {
    if ([string]::IsNullOrEmpty($Value)) { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    return '"' + $Value.Replace('"', '\"') + '"'
}

function ConvertTo-ArgumentListText([string[]]$Values) {
    return (($Values | ForEach-Object { ConvertTo-ArgumentText $_ }) -join ' ')
}

function Test-ConsoleUp([int]$p) {
    try {
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:$p/api/healthz" -TimeoutSec 2 -UseBasicParsing
        return ($r.status -eq 'ok')
    } catch { return $false }
}

function Wait-ProcessExit($Process, [int]$TimeoutSeconds) {
    if (!$Process) { return $true }
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $Process.Refresh()
            if ($Process.HasExited) { return $true }
        } catch { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}

function Stop-Tray {
    $tray = Get-TrayProcess
    if (!$tray) {
        Remove-Item -LiteralPath $trayPidFile -Force -ErrorAction SilentlyContinue
        return
    }
    # 托盘的隐藏窗体就是它的主窗口；先走 WM_CLOSE 让它自己清理 pid 与图标。
    try {
        $tray.Refresh()
        if ($tray.MainWindowHandle -ne [IntPtr]::Zero) { [void]$tray.CloseMainWindow() }
    } catch {
        # 没有窗口句柄时直接结束。
    }
    if (Wait-ProcessExit $tray 1) {
        Write-Host '托盘已退出。'
    } else {
        Stop-Process -Id $tray.Id -Force -ErrorAction SilentlyContinue
        Write-Host "已结束托盘（PID $($tray.Id)）。"
    }
    Remove-Item -LiteralPath $trayPidFile -Force -ErrorAction SilentlyContinue
}

function Stop-Console {
    # 先把主界面关掉，再等守护下线；真实模式下线 Sunshine/代理可能要数秒。
    try {
        [void](Close-ConsoleWindow -Port $Port -DataDir $DataDir -TimeoutMs 1500)
    } catch {
        Write-Host "关闭主界面失败：$($_.Exception.Message)"
    }
    $proc = Get-ConsoleProcess
    $up = Test-ConsoleUp $Port
    if (!$proc -and !$up) {
        Write-Host '控制台守护未在运行。'
    } else {
        $graceful = $false
        if ($up) {
            try {
                Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/api/console/quit" -TimeoutSec 5 -UseBasicParsing | Out-Null
                $graceful = $true
                Write-Host '已请求控制台优雅退出（下线被控端并关闭服务）…'
            } catch {
                Write-Host "优雅退出不可用：$($_.Exception.Message)"
                # 旧守护没有退出接口：先让它下线被控端，避免随后强杀进程留下 Sunshine/代理。
                try {
                    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$Port/api/host/stop" -TimeoutSec 30 -UseBasicParsing | Out-Null
                    Write-Host '已通过 /api/host/stop 让被控端下线。'
                } catch {
                    Write-Host "下线被控端失败：$($_.Exception.Message)"
                }
            }
        }

        $daemonGone = $false
        if ($graceful) {
            if ($proc) {
                # 有 PID 时直接等进程；比 HTTP 轮询更快，也不会卡在 keep-alive 超时上。
                $daemonGone = Wait-ProcessExit $proc 25
            }
            if (-not $daemonGone) {
                $deadline = [DateTime]::UtcNow.AddSeconds(5)
                while ([DateTime]::UtcNow -lt $deadline) {
                    if (!(Test-ConsoleUp $Port)) { $daemonGone = $true; break }
                    Start-Sleep -Milliseconds 200
                }
            }
        }

        if (-not $daemonGone) {
            if ($proc) {
                $proc.Refresh()
                if (!$proc.HasExited) {
                    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
                    Write-Host "控制台守护仍在运行，已强制结束（PID $($proc.Id)）。"
                } else {
                    $daemonGone = $true
                }
            } else {
                Write-Host '控制台守护仍在响应，但没有可用的 PID 文件；请手动结束 node 进程。'
            }
        }
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    Stop-Tray
}

if ($Stop) { Stop-Console; return }

function Start-Tray {
    if ($NoTray) { return }
    $trayScript = Join-Path $here 'tray.ps1'
    if (!(Test-Path -LiteralPath $trayScript)) {
        Write-Warning "缺少托盘脚本，未启动托盘：$trayScript"
        return
    }
    $existing = Get-TrayProcess
    if ($existing) {
        Write-Host "托盘已在运行（PID $($existing.Id)）。"
        return
    }
    $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (!(Test-Path -LiteralPath $ps)) {
        Write-Warning '未找到 Windows PowerShell，未启动托盘。'
        return
    }

    # Windows PowerShell 5.1 不能继承 PowerShell 7 的模块目录，否则 CimCmdlets 等模块会加载失败。
    $savedModulePath = $env:PSModulePath
    $savedPSHome = $env:PSHOME
    try {
        Remove-Item Env:\PSModulePath -ErrorAction SilentlyContinue
        Remove-Item Env:\PSHOME -ErrorAction SilentlyContinue
        $trayArgs = @(
            '-NoProfile',
            '-STA',
            '-WindowStyle', 'Hidden',
            '-ExecutionPolicy', 'Bypass',
            '-File', $trayScript,
            '-Port', "$Port",
            '-DataDir', $DataDir
        )
        Clear-InheritableHandles
        $trayProc = Start-Process -FilePath $ps -ArgumentList (ConvertTo-ArgumentListText $trayArgs) -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $DataDir 'tray.out.log') `
            -RedirectStandardError (Join-Path $DataDir 'tray.err.log')
    } finally {
        if ($null -ne $savedModulePath) { $env:PSModulePath = $savedModulePath } else { Remove-Item Env:\PSModulePath -ErrorAction SilentlyContinue }
        if ($null -ne $savedPSHome) { $env:PSHOME = $savedPSHome } else { Remove-Item Env:\PSHOME -ErrorAction SilentlyContinue }
    }

    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    while ([DateTime]::UtcNow -lt $deadline) {
        $existing = Get-TrayProcess
        if ($existing) { break }
        try {
            $trayProc.Refresh()
            if ($trayProc.HasExited) { break }
        } catch {
            break
        }
        Start-Sleep -Milliseconds 100
    }
    $existing = Get-TrayProcess
    if ($existing) {
        Write-Host "托盘已启动（PID $($existing.Id)）。"
    } else {
        try { $trayProc.Refresh() } catch { /* ignore */ }
        if ($trayProc.HasExited) {
            Write-Warning "托盘未能启动（exit=$($trayProc.ExitCode)），查看 $DataDir\tray.log。"
        } else {
            Write-Host "托盘启动中（PID $($trayProc.Id)）。"
        }
    }
}

# 1) 前端产物
if (!$NoBuild -and !(Test-Path -LiteralPath (Join-Path $dist 'index.html'))) {
    Write-Host '构建控制台前端…'
    Push-Location $webDir
    try {
        if (!(Test-Path -LiteralPath (Join-Path $webDir 'node_modules'))) { & pnpm install }
        & pnpm build
        if ($LASTEXITCODE -ne 0) { throw '前端构建失败（pnpm build）。' }
    } finally { Pop-Location }
}
if (!(Test-Path -LiteralPath (Join-Path $dist 'index.html'))) {
    throw "缺少前端产物：$dist。请先执行 pnpm build（或去掉 -NoBuild）。"
}

# 2) 已在运行则复用
if (Test-ConsoleUp $Port) {
    Write-Host "控制台已在 http://127.0.0.1:$Port 运行。"
} else {
    $node = (Get-Command $NodeExe -ErrorAction Stop).Source
    $daemonArgs = @($daemon, '--port', "$Port", '--dist', (Resolve-Path -LiteralPath $dist).Path, '--data-dir', $DataDir)
    if ($DryRun) { $daemonArgs += '--dry-run' }
    if ($BinDir) { $daemonArgs += @('--bin-dir', (Resolve-Path -LiteralPath $BinDir).Path) }
    Clear-InheritableHandles
    $proc = Start-Process -FilePath $node -ArgumentList (ConvertTo-ArgumentListText $daemonArgs) -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $logFile -RedirectStandardError "$logFile.err"
    [IO.File]::WriteAllText($pidFile, "$($proc.Id)")
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ([DateTime]::UtcNow -lt $deadline -and !(Test-ConsoleUp $Port)) {
        if ($proc.HasExited) { break }
        Start-Sleep -Milliseconds 250
    }
    if (!(Test-ConsoleUp $Port)) {
        throw "控制台守护未就绪。查看 $logFile 与 $logFile.err。"
    }
    Write-Host "控制台已启动：http://127.0.0.1:$Port（PID $($proc.Id)）"
}

# 3) 托盘：常驻通知区，提供打开主界面、状态速览与退出程序
Start-Tray

if ($NoWindow) { return }

# 4) Edge 应用窗口（独立 profile，避免影响用户浏览器；已有窗口时只激活）
$result = Open-ConsoleWindow -Port $Port -DataDir $DataDir -Reuse
if ($result -eq 'activated') {
    Write-Host '窗口已激活。'
} else {
    Write-Host '窗口已打开。'
}
