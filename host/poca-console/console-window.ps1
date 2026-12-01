# 控制台主窗口（Edge --app）的查找、打开、激活与关闭。
# start-console.ps1 与 tray.ps1 共用；只认带本控制台 --app 和独立 edge-profile 的 msedge.exe，
# 不会碰用户自己的浏览器窗口。
# 注意：本文件必须保存为 UTF-8 with BOM；Windows PowerShell 5.1 会按 ANSI 读取无 BOM 的 UTF-8。

if (-not ('PocaConsoleWindowNative' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PocaConsoleWindowNative
{
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetHandleInformation(IntPtr hObject, out uint lpdwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    // 清掉本进程所有“可继承”句柄。只清 STD_* 不够：Windows PowerShell 5.1 的宿主
    // 会为输出额外保留可继承句柄，后台常驻子进程拿到它就会让调用方的管道/日志重定向等 EOF。
    public static int ClearInheritableHandles()
    {
        int cleared = 0;
        for (uint handle = 4; handle < 65536; handle++)
        {
            uint flags = 0;
            if (!GetHandleInformation((IntPtr)handle, out flags)) continue;
            if ((flags & 1) == 0) continue;
            if (SetHandleInformation((IntPtr)handle, 1, 0)) cleared++;
        }
        return cleared;
    }
}
'@
}

# 后台常驻进程会继承调用方的 stdout/stderr 句柄，导致 `script.ps1 *> log` 或管道捕获
# 一直等到应用退出（EOF）。启动常驻进程前清掉本进程所有可继承句柄；
# Start-Process 显式重定向给子进程的文件句柄不受影响。
function Clear-InheritableHandles {
    try {
        [void][PocaConsoleWindowNative]::ClearInheritableHandles()
    } catch {
        # 非 Windows 或受约束的宿主：忽略。
    }
}

# 控制台主窗口使用的独立浏览器 profile；与用户日常 Edge 完全隔离。
function Get-ConsoleWindowProfilePath {
    param([Parameter(Mandatory = $true)][string]$DataDir)
    $full = [IO.Path]::GetFullPath($DataDir)
    return (Join-Path $full 'edge-profile')
}

function Get-ConsoleEdgePath {
    $candidates = @()
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe') }
    if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe') }
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe') }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
    throw '未找到 Microsoft Edge。请安装 Edge，或手动打开本地控制台地址。'
}

# 与 start-console.ps1 原先写死的窗口参数保持一致：独立 profile、固定尺寸与位置。
function Get-ConsoleWindowArguments {
    param([Parameter(Mandatory = $true)][int]$Port, [Parameter(Mandatory = $true)][string]$Profile)
    return @(
        "--app=http://127.0.0.1:$Port/",
        "--user-data-dir=`"$Profile`"",
        '--window-size=1440,900',
        '--window-position=80,40',
        '--no-first-run',
        '--no-default-browser-check'
    )
}

function Test-ConsoleWindowCommandLine {
    param([string]$CommandLine, [int]$Port, [string]$Profile)
    if ([string]::IsNullOrEmpty($CommandLine)) { return $false }
    $appPrefix = "--app=http://127.0.0.1:$Port"
    $appIndex = $CommandLine.IndexOf($appPrefix, [StringComparison]::OrdinalIgnoreCase)
    if ($appIndex -lt 0) { return $false }
    # 端口前缀必须完整：4780 不能命中 47801 或 4780x。
    $tail = $CommandLine.Substring($appIndex + $appPrefix.Length)
    if ($tail -notmatch '^(?:/|\s|$|")') { return $false }
    $normalized = $Profile.Replace('\', '/')
    if ($CommandLine.IndexOf($Profile, [StringComparison]::OrdinalIgnoreCase) -lt 0 -and
        $CommandLine.IndexOf($normalized, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
        return $false
    }
    return $true
}

# 只返回仍存活的、属于本控制台的 Edge 进程（通常只有一个浏览器进程带完整命令行）。
function Get-ConsoleWindowProcesses {
    param([Parameter(Mandatory = $true)][int]$Port, [Parameter(Mandatory = $true)][string]$DataDir)
    $profile = Get-ConsoleWindowProfilePath -DataDir $DataDir
    $result = @()
    try {
        $entries = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='msedge.exe'" -ErrorAction Stop)
    } catch {
        return @()
    }
    foreach ($entry in $entries) {
        if (-not (Test-ConsoleWindowCommandLine -CommandLine $entry.CommandLine -Port $Port -Profile $profile)) { continue }
        try {
            $proc = Get-Process -Id ([int]$entry.ProcessId) -ErrorAction Stop
            if (-not $proc.HasExited) { $result += $proc }
        } catch {
            # 进程在查询与匹配之间退出：忽略。
        }
    }
    return $result
}

function Show-ConsoleWindow {
    param([Parameter(Mandatory = $true)][int]$Port, [Parameter(Mandatory = $true)][string]$DataDir)
    $procs = @(Get-ConsoleWindowProcesses -Port $Port -DataDir $DataDir)
    if ($procs.Count -eq 0) { return $false }

    $shown = $false
    $deadline = [DateTime]::UtcNow.AddSeconds(2)
    while ([DateTime]::UtcNow -lt $deadline) {
        $pending = $false
        foreach ($proc in $procs) {
            try {
                if ($proc.HasExited) { continue }
                $proc.Refresh()
                $handle = $proc.MainWindowHandle
            } catch {
                continue
            }
            if ($handle -eq [IntPtr]::Zero) {
                $pending = $true
                continue
            }
            if ([PocaConsoleWindowNative]::IsIconic($handle)) {
                [void][PocaConsoleWindowNative]::ShowWindowAsync($handle, 9) # SW_RESTORE
            }
            [void][PocaConsoleWindowNative]::SetForegroundWindow($handle)
            $shown = $true
        }
        if ($shown -or -not $pending) { break }
        Start-Sleep -Milliseconds 100
    }

    if (-not $shown) {
        # Edge 应用窗口可能挂在子进程上；按 PID 激活一次作为兜底。
        try {
            Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop
            foreach ($proc in $procs) {
                try {
                    if ($proc.HasExited) { continue }
                    [Microsoft.VisualBasic.Interaction]::AppActivate($proc.Id) | Out-Null
                    $shown = $true
                    break
                } catch {
                    # 该进程没有可激活的窗口，试下一个。
                }
            }
        } catch {
            # Microsoft.VisualBasic 不可用时保持原结果。
        }
    }
    return $shown
}

# 打开主界面：已有窗口则激活并前置，否则用独立 profile 起一个新的 Edge 应用窗口。
function Open-ConsoleWindow {
    param(
        [int]$Port = 47800,
        [Parameter(Mandatory = $true)][string]$DataDir,
        [switch]$Reuse
    )
    if ($Reuse -and (Show-ConsoleWindow -Port $Port -DataDir $DataDir)) {
        return 'activated'
    }
    $edge = Get-ConsoleEdgePath
    $profile = Get-ConsoleWindowProfilePath -DataDir $DataDir
    [IO.Directory]::CreateDirectory($profile) | Out-Null
    $edgeArgs = @(Get-ConsoleWindowArguments -Port $Port -Profile $profile)
    # 重定向到文件，避免后台 Edge 继承调用方的 stdout/stderr（脚本被管道捕获时会一直等 EOF）。
    Clear-InheritableHandles
    Start-Process -FilePath $edge -ArgumentList $edgeArgs `
        -RedirectStandardOutput (Join-Path ([IO.Path]::GetFullPath($DataDir)) 'edge.out.log') `
        -RedirectStandardError (Join-Path ([IO.Path]::GetFullPath($DataDir)) 'edge.err.log') | Out-Null
    return 'opened'
}

# 关闭主界面：先正常关窗，超时后只强杀属于本控制台的 Edge 进程。
function Close-ConsoleWindow {
    param([int]$Port = 47800, [Parameter(Mandatory = $true)][string]$DataDir, [int]$TimeoutMs = 5000)
    $procs = @(Get-ConsoleWindowProcesses -Port $Port -DataDir $DataDir)
    if ($procs.Count -eq 0) { return $false }

    foreach ($proc in $procs) {
        try {
            if (-not $proc.HasExited) { [void]$proc.CloseMainWindow() }
        } catch {
            # 窗口已消失。
        }
    }

    $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(500, $TimeoutMs))
    while ([DateTime]::UtcNow -lt $deadline) {
        $alive = 0
        foreach ($proc in $procs) {
            try {
                if (-not $proc.HasExited) { $alive += 1 }
            } catch {
                # 视为已退出。
            }
        }
        if ($alive -eq 0) { return $true }
        Start-Sleep -Milliseconds 150
    }

    foreach ($proc in $procs) {
        try {
            if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
        } catch {
            # 进程已经退出。
        }
    }
    return $true
}
