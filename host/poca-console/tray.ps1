# PocaRemote 控制台托盘：打开主界面 / 状态速览 / 退出程序。
# 由 start-console.ps1 以隐藏窗口启动；Windows PowerShell 5.1（STA）。
# 注意：本文件必须保存为 UTF-8 with BOM；Windows PowerShell 5.1 会按 ANSI 读取无 BOM 的 UTF-8。
# 状态只经回环 API 读取（GET /api/state），不读令牌、不写控制台设置。
[CmdletBinding()]
param(
    [int]$Port = 47800,
    [string]$DataDir,
    [switch]$SelfTest,
    [switch]$Probe,
    [int]$TestQuitAfterMs = 0
)

$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 会继承父进程（可能是 PowerShell 7）的 PSModulePath，
# 在里面找同名模块会加载失败；托盘只用 CimCmdlets，固定回 5.1 自带模块目录。
$env:PSModulePath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
$script:Utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false

if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $DataDir = Join-Path $env:LOCALAPPDATA 'PocaRemote\Console'
}
$script:DataDir = [IO.Path]::GetFullPath($DataDir)
$script:Port = $Port
$script:LogFile = Join-Path $script:DataDir 'tray.log'
$script:PidFile = Join-Path $script:DataDir 'tray.pid'
$script:ConsolePidFile = Join-Path $script:DataDir 'console.pid'
$script:ToneColors = @{
    ok     = '#2B7365'
    busy   = '#6CA6BC'
    warn   = '#7C561D'
    danger = '#993833'
    idle   = '#73848C'
}
$script:Icons = @{}
$script:TrayBrandImage = $null
$script:View = $null
$script:State = $null
$script:Quitting = $false
$script:AppExiting = $false
$script:Armed = $false
$script:WasAlive = $false
$script:LastAliveAt = [datetime]::MinValue
$script:StartedAt = Get-Date
$script:Notify = $null
$script:Form = $null
$script:Menu = $null
$script:StatusMenu = $null
$script:PollTimer = $null
$script:TestTimer = $null

try {
    [IO.Directory]::CreateDirectory($script:DataDir) | Out-Null
} catch {
    # 数据目录不可写时仍允许读状态与打开窗口；pid/log 写入会在下面静默失败。
}

. (Join-Path $PSScriptRoot 'console-window.ps1')

function Write-TrayLog {
    param(
        [string]$Message,
        [ValidateSet('info', 'warn', 'error')][string]$Level = 'info'
    )
    try {
        if (Test-Path -LiteralPath $script:LogFile) {
            if ((Get-Item -LiteralPath $script:LogFile).Length -gt 512KB) {
                Move-Item -LiteralPath $script:LogFile -Destination ($script:LogFile + '.1') -Force
            }
        }
        $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
        $line = '[' + $stamp + '] [' + $Level + '] ' + $Message + "`r`n"
        [IO.File]::AppendAllText($script:LogFile, $line, $script:Utf8NoBom)
    } catch {
        # 日志是诊断辅助，失败不影响托盘本体。
    }
}

function Get-StateValue {
    param($State, [string[]]$Path)
    $current = $State
    foreach ($key in $Path) {
        if ($null -eq $current) { return $null }
        if ($current -is [System.Collections.IDictionary]) {
            if (-not $current.Contains($key)) { return $null }
            $current = $current[$key]
        } else {
            $prop = $current.PSObject.Properties[$key]
            if ($null -eq $prop) { return $null }
            $current = $prop.Value
        }
    }
    return $current
}

function Format-PhaseLabel {
    param([string]$Phase)
    switch ($Phase) {
        'online' { return '在线' }
        'starting' { return '启动中' }
        'stopping' { return '停止中' }
        'error' { return '错误' }
        default { return '离线' }
    }
}

function Format-PathLabel {
    param([string]$Path)
    switch ($Path) {
        'lan' { return '局域网' }
        'p2p-direct' { return '直连' }
        'relay' { return '中继' }
        default { return '—' }
    }
}

function Format-ModeLabel {
    param([string]$Mode)
    switch ($Mode) {
        'virtual' { return '虚拟' }
        'privacy' { return '隐私' }
        default { return '物理' }
    }
}

function Parse-StateTime {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    try {
        return ([DateTimeOffset]::Parse($Text, [Globalization.CultureInfo]::InvariantCulture)).LocalDateTime
    } catch {
        return $null
    }
}

function Format-ElapsedText {
    param([datetime]$Started, [datetime]$Now)
    $span = $Now - $Started
    if ($span.Ticks -lt 0) { $span = [TimeSpan]::Zero }
    $hours = [int][Math]::Floor($span.TotalHours)
    if ($hours -gt 0) {
        return ('{0}:{1:00}:{2:00}' -f $hours, $span.Minutes, $span.Seconds)
    }
    return ('{0}:{1:00}' -f [int][Math]::Floor($span.TotalMinutes), $span.Seconds)
}

function Format-Bitrate {
    param($Kbps)
    if ($null -eq $Kbps) { return '—' }
    $value = [double]$Kbps
    if ($value -le 0) { return '—' }
    if ($value -ge 1000) { return ('{0:0.0} Mbps' -f ($value / 1000)) }
    return ('{0:0} kbps' -f $value)
}

function Format-ServiceValue {
    param($State)
    $url = Get-StateValue $State @('host', 'service', 'url')
    if ([string]::IsNullOrWhiteSpace([string]$url)) { return '未配置' }
    $reachable = Get-StateValue $State @('host', 'service', 'reachable')
    if ($reachable -eq $false) { return '不可达' }
    if ($null -eq $reachable) { return '探测中' }
    $latency = Get-StateValue $State @('host', 'service', 'latencyMs')
    if ($null -ne $latency) { return ('可达 · {0} ms' -f [int]([Math]::Round([double]$latency))) }
    return '可达'
}

function Format-DisplayValue {
    param($State)
    $mode = Get-StateValue $State @('display', 'mode')
    $ready = Get-StateValue $State @('display', 'guardReady')
    $driverState = Get-StateValue $State @('driver', 'state')
    $stateText = '—'
    if ($driverState -eq 'not-installed') {
        $stateText = '未安装'
    } elseif ($driverState -eq 'staged') {
        $stateText = '待安装'
    } elseif ($driverState -eq 'installed-disabled') {
        $stateText = '已禁用'
    } elseif ($ready -eq $true) {
        $stateText = '就绪'
    } elseif ($ready -eq $false) {
        $stateText = '未就绪'
    }
    return ('{0} · {1}' -f $stateText, (Format-ModeLabel $mode))
}

function Format-SessionValue {
    param($State)
    $phase = Get-StateValue $State @('host', 'phase')
    $active = Get-StateValue $State @('session', 'active')
    if ($active -ne $true) {
        if ($phase -eq 'online') { return '无会话' }
        return '—'
    }
    $parts = @()
    $id = Get-StateValue $State @('session', 'id')
    if ($null -ne $id -and "$id" -ne '') { $parts += ('#{0}' -f $id) }
    $parts += (Format-PathLabel (Get-StateValue $State @('session', 'path')))
    $bitrate = Format-Bitrate (Get-StateValue $State @('session', 'metrics', 'bitrateKbps'))
    if ($bitrate -ne '—') { $parts += $bitrate }
    $fps = Get-StateValue $State @('session', 'metrics', 'fps')
    if ($null -ne $fps) { $parts += ('{0} fps' -f [int]([Math]::Round([double]$fps))) }
    return ($parts -join ' · ')
}

function Format-ConsoleValue {
    param($State)
    $version = Get-StateValue $State @('console', 'version')
    $dryRun = Get-StateValue $State @('console', 'dryRun')
    $started = Parse-StateTime ([string](Get-StateValue $State @('console', 'startedAt')))
    $parts = @()
    if ([string]::IsNullOrWhiteSpace([string]$version)) {
        $parts += '—'
    } else {
        $parts += ('v{0}' -f $version)
    }
    if ($dryRun -eq $true) { $parts += '模拟' }
    if ($null -ne $started) { $parts += ('运行 ' + (Format-ElapsedText -Started $started -Now (Get-Date))) }
    return ($parts -join ' · ')
}

function Format-DeviceValue {
    param($State)
    $enrolled = Get-StateValue $State @('host', 'enrolled')
    if ($null -eq $enrolled) { return '未登记' }
    $name = Get-StateValue $State @('host', 'name')
    if ([string]::IsNullOrWhiteSpace([string]$name)) { $name = Get-StateValue $enrolled @('name') }
    if ([string]::IsNullOrWhiteSpace([string]$name)) { return '—' }
    return [string]$name
}

function Get-TooltipText {
    param([string]$PhaseText, [string]$PathText, $LatencyMs)
    $parts = @('PocaRemote', $PhaseText)
    if (-not [string]::IsNullOrWhiteSpace($PathText)) { $parts += $PathText }
    if ($null -ne $LatencyMs) { $parts += ('{0}ms' -f [int]([Math]::Round([double]$LatencyMs))) }
    $text = $parts -join ' · '
    # NotifyIcon.Text 上限 126，但 Windows 通知区实际只显示约 63 个字符。
    if ($text.Length -gt 63) { $text = $text.Substring(0, 62) + '…' }
    return $text
}

function Get-ConsoleView {
    param($State)
    if ($null -eq $State) {
        return @{
            alive   = $false
            tone    = 'idle'
            phase   = '未连接'
            tooltip = 'PocaRemote · 控制台未运行'
            lines   = @(
                @{ label = '被控端'; value = '未连接' },
                @{ label = '设备　'; value = '—' },
                @{ label = '会话　'; value = '—' },
                @{ label = '服务端'; value = '—' },
                @{ label = '虚拟屏'; value = '—' },
                @{ label = '控制台'; value = '未连接' }
            )
        }
    }

    $phase = [string](Get-StateValue $State @('host', 'phase'))
    $phaseText = Format-PhaseLabel $phase
    if ($phase -eq 'online' -and (Get-StateValue $State @('host', 'online')) -eq $false) {
        $phaseText = '在线（不可用）'
    }
    $serviceReachable = Get-StateValue $State @('host', 'service', 'reachable')
    $sessionActive = (Get-StateValue $State @('session', 'active')) -eq $true
    $sessionPath = [string](Get-StateValue $State @('session', 'path'))
    $sessionId = Get-StateValue $State @('session', 'id')

    $tone = 'idle'
    if ($phase -eq 'error') {
        $tone = 'danger'
    } elseif ($phase -eq 'starting' -or $phase -eq 'stopping') {
        $tone = 'busy'
    } elseif ($phase -eq 'online') {
        if ((Get-StateValue $State @('host', 'online')) -eq $false -or $serviceReachable -eq $false) {
            $tone = 'warn'
        } elseif ($sessionActive -and $sessionPath -eq 'relay') {
            $tone = 'warn'
        } else {
            $tone = 'ok'
        }
    }

    $pathText = ''
    $latency = $null
    if ($sessionActive) {
        if ($null -ne $sessionId -and "$sessionId" -ne '') { $pathText = '会话 #' + $sessionId }
        if ($sessionPath) {
            if ($pathText) { $pathText += ' · ' } else { $pathText = '' }
            $pathText += Format-PathLabel $sessionPath
        }
        if ($serviceReachable -eq $true) { $latency = Get-StateValue $State @('host', 'service', 'latencyMs') }
    } elseif ($phase -eq 'online' -and $serviceReachable -eq $true) {
        $latency = Get-StateValue $State @('host', 'service', 'latencyMs')
    }

    return @{
        alive   = $true
        tone    = $tone
        phase   = $phaseText
        tooltip = (Get-TooltipText -PhaseText $phaseText -PathText $pathText -LatencyMs $latency)
        lines   = @(
            @{ label = '被控端'; value = $phaseText },
            @{ label = '设备　'; value = (Format-DeviceValue $State) },
            @{ label = '会话　'; value = (Format-SessionValue $State) },
            @{ label = '服务端'; value = (Format-ServiceValue $State) },
            @{ label = '虚拟屏'; value = (Format-DisplayValue $State) },
            @{ label = '控制台'; value = (Format-ConsoleValue $State) }
        )
    }
}

function ConvertTo-MenuText {
    param([string]$Text)
    if ($null -eq $Text) { return '' }
    return $Text.Replace('&', '&&')
}

function New-RoundedRectPath {
    param([single]$X, [single]$Y, [single]$Width, [single]$Height, [single]$Radius)
    $r = [single]($Radius * 2)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($X, $Y, $r, $r, 180, 90)
    $path.AddArc($X + $Width - $r, $Y, $r, $r, 270, 90)
    $path.AddArc($X + $Width - $r, $Y + $Height - $r, $r, $r, 0, 90)
    $path.AddArc($X, $Y + $Height - $r, $r, $r, 90, 90)
    $path.CloseFigure()
    return $path
}

# 托盘图标：品牌方标（brand\poca-tray-32.png，由 tools/generate-icons.py 生成），
# 右下角小圆点表示状态色。图标缺失时退化为纯色圆角块，托盘功能不受影响。
function Get-TrayBrandImage {
    if ($script:TrayBrandImage) { return $script:TrayBrandImage }
    $candidates = @(
        (Join-Path $PSScriptRoot 'brand\poca-tray-32.png'),
        (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'assets\branding\windows\poca-tray-32.png')
    )
    foreach ($candidate in $candidates) {
        if (-not (Test-Path -LiteralPath $candidate)) { continue }
        $loaded = [System.Drawing.Image]::FromFile((Resolve-Path -LiteralPath $candidate).Path)
        try { $script:TrayBrandImage = New-Object System.Drawing.Bitmap $loaded } finally { $loaded.Dispose() }
        return $script:TrayBrandImage
    }
    return $null
}

function New-TrayIcon {
    param([string]$Tone)
    if ([string]::IsNullOrWhiteSpace($Tone)) { $Tone = 'idle' }
    if ($script:Icons.ContainsKey($Tone)) { return $script:Icons[$Tone] }
    $color = $script:ToneColors[$Tone]
    if (-not $color) { $color = $script:ToneColors.idle }

    $bitmap = New-Object System.Drawing.Bitmap 32, 32
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.Clear([System.Drawing.Color]::Transparent)

        $brand = Get-TrayBrandImage
        if ($null -ne $brand) {
            $graphics.DrawImage($brand, 0, 0, 32, 32)
        } else {
            $badge = New-RoundedRectPath -X 0 -Y 0 -Width 32 -Height 32 -Radius 7
            $badgeBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#144D5C'))
            $graphics.FillPath($badgeBrush, $badge)
            $badgeBrush.Dispose()
            $badge.Dispose()
            $mark = New-RoundedRectPath -X 9 -Y 9 -Width 14 -Height 14 -Radius 3
            $markBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#82CB6E'))
            $graphics.FillPath($markBrush, $mark)
            $markBrush.Dispose()
            $mark.Dispose()
        }

        $ringBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
        $dotBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($color))
        $graphics.FillEllipse($ringBrush, 20, 20, 11, 11)
        $graphics.FillEllipse($dotBrush, 22, 22, 7, 7)
        $ringBrush.Dispose()
        $dotBrush.Dispose()

        $handle = $bitmap.GetHicon()
        $icon = [System.Drawing.Icon]::FromHandle($handle)
        try {
            $clone = $icon.Clone()
        } finally {
            [void][PocaConsoleWindowNative]::DestroyIcon($handle)
            $icon.Dispose()
        }
        $script:Icons[$Tone] = $clone
        return $clone
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}

function Get-ConsoleState {
    try {
        return Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/state" -f $script:Port) -TimeoutSec 2 -ErrorAction Stop
    } catch {
        return $null
    }
}

function Test-ConsoleHealth {
    try {
        $health = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/healthz" -f $script:Port) -TimeoutSec 2 -ErrorAction Stop
        return ($health.status -eq 'ok')
    } catch {
        return $false
    }
}

function Update-StatusMenu {
    if ($script:Quitting) { return }
    if ($null -eq $script:StatusMenu) { return }
    $script:StatusMenu.Items.Clear()
    $view = $script:View
    if ($null -eq $view) { $view = Get-ConsoleView -State $null }
    foreach ($row in $view.lines) {
        $item = New-Object System.Windows.Forms.ToolStripMenuItem
        $item.Text = ConvertTo-MenuText ($row.label + '　' + $row.value)
        $item.Enabled = $false
        [void]$script:StatusMenu.Items.Add($item)
    }
    [void]$script:StatusMenu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
    $refresh = New-Object System.Windows.Forms.ToolStripMenuItem
    $refresh.Text = '刷新状态'
    $refresh.add_Click({
        Update-TrayStatus
        Update-StatusMenu
    })
    [void]$script:StatusMenu.Items.Add($refresh)
}

function Update-TrayStatus {
    if ($script:Quitting) { return }
    $state = Get-ConsoleState
    $previous = $script:View
    $view = Get-ConsoleView -State $state
    $script:State = $state
    $script:View = $view

    if ($null -ne $state) {
        if (-not $script:WasAlive) {
            Write-TrayLog ('控制台守护已连接（{0}）' -f $view.phase)
            $script:WasAlive = $true
        }
        $script:LastAliveAt = Get-Date
    } elseif ($script:WasAlive) {
        Write-TrayLog '控制台守护无响应' 'warn'
        $script:WasAlive = $false
    }

    if ($null -ne $previous -and $previous.phase -ne $view.phase) {
        Write-TrayLog ('状态：{0} → {1}' -f $previous.phase, $view.phase)
    }

    if ($null -ne $script:Notify) {
        try {
            $script:Notify.Text = $view.tooltip
            $script:Notify.Icon = New-TrayIcon -Tone $view.tone
        } catch {
            Write-TrayLog ("更新托盘图标失败：{0}" -f $_.Exception.Message) 'warn'
        }
    }

    if (-not $script:Armed) { return }

    # 守护退出/失联后，托盘跟随关闭，避免留下点不动的图标。
    if ($null -eq $state) {
        $reference = $script:LastAliveAt
        if ($reference -eq [datetime]::MinValue) { $reference = $script:StartedAt }
        if (((Get-Date) - $reference).TotalSeconds -ge 8) {
            Write-TrayLog '控制台守护未运行，关闭主界面并退出托盘' 'warn'
            $script:Quitting = $true
            try {
                [void](Close-ConsoleWindow -Port $script:Port -DataDir $script:DataDir -TimeoutMs 4000)
            } catch {
                Write-TrayLog ("关闭主界面失败：{0}" -f $_.Exception.Message) 'warn'
            }
            Finish-Tray
        }
    }
}

function Open-MainInterface {
    if ($script:Quitting) { return }
    try {
        $result = Open-ConsoleWindow -Port $script:Port -DataDir $script:DataDir -Reuse
        Write-TrayLog ('打开主界面：{0}' -f $result)
    } catch {
        Write-TrayLog ("打开主界面失败：{0}" -f $_.Exception.Message) 'error'
        try {
            [void][System.Windows.Forms.MessageBox]::Show(
                ("无法打开主界面：`r`n{0}" -f $_.Exception.Message),
                'PocaRemote',
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Error
            )
        } catch {
            # 没有交互桌面时只写日志。
        }
    }
}

function Stop-ConsoleProcess {
    if (-not (Test-Path -LiteralPath $script:ConsolePidFile)) { return $false }
    $raw = ''
    try {
        $raw = [IO.File]::ReadAllText($script:ConsolePidFile).Trim()
    } catch {
        return $false
    }
    $targetPid = 0
    if (-not [int]::TryParse($raw, [ref]$targetPid)) { return $false }
    try {
        $proc = Get-Process -Id $targetPid -ErrorAction Stop
        if ($proc.ProcessName -notmatch '^(node|nodejs|poca-console)$') {
            Write-TrayLog ("PID {0} 不是控制台守护（{1}），跳过强制结束" -f $targetPid, $proc.ProcessName) 'warn'
            return $false
        }
        Stop-Process -Id $targetPid -Force
        Write-TrayLog ("已强制结束控制台守护（PID {0}）" -f $targetPid) 'warn'
        return $true
    } catch {
        return $false
    }
}

function Invoke-ConsoleQuit {
    param([switch]$SkipConfirm)
    if ($script:Quitting) { return }
    if (-not $SkipConfirm) {
        $phase = Get-StateValue $script:State @('host', 'phase')
        $sessionActive = (Get-StateValue $script:State @('session', 'active')) -eq $true
        if ($sessionActive) {
            $text = "退出将断开当前会话，并让被控端下线。`r`n`r`n确定退出？"
        } elseif ($phase -eq 'online') {
            $text = "退出将让被控端下线，并关闭主界面。`r`n`r`n确定退出？"
        } else {
            $text = "退出将关闭控制台守护、托盘与主界面。`r`n`r`n确定退出？"
        }
        $choice = [System.Windows.Forms.MessageBox]::Show(
            $text,
            'PocaRemote',
            [System.Windows.Forms.MessageBoxButtons]::YesNo,
            [System.Windows.Forms.MessageBoxIcon]::Warning,
            [System.Windows.Forms.MessageBoxDefaultButton]::Button2
        )
        if ($choice -ne [System.Windows.Forms.DialogResult]::Yes) { return }
    }

    $script:Quitting = $true
    Write-TrayLog '执行退出程序'
    if ($null -ne $script:PollTimer) { $script:PollTimer.Stop() }
    if ($null -ne $script:Notify) {
        try { $script:Notify.Visible = $false } catch { /* ignore */ }
    }

    $requested = $false
    try {
        Invoke-RestMethod -Method Post -Uri ("http://127.0.0.1:{0}/api/console/quit" -f $script:Port) -TimeoutSec 5 -ErrorAction Stop | Out-Null
        $requested = $true
        Write-TrayLog '已请求控制台守护退出'
    } catch {
        Write-TrayLog ("退出请求失败：{0}" -f $_.Exception.Message) 'warn'
        # 兼容还没有 /api/console/quit 的旧守护：至少先让被控端优雅下线，再结束进程。
        $phase = Get-StateValue $script:State @('host', 'phase')
        if ($null -ne $phase -and $phase -ne 'idle') {
            try {
                Invoke-RestMethod -Method Post -Uri ("http://127.0.0.1:{0}/api/host/stop" -f $script:Port) -TimeoutSec 30 -ErrorAction Stop | Out-Null
                Write-TrayLog '已调用 /api/host/stop 让被控端下线（退出接口不可用）'
            } catch {
                Write-TrayLog ("下线被控端失败：{0}" -f $_.Exception.Message) 'warn'
            }
        }
    }

    # 主界面先关：真实模式下线 Sunshine/代理可能要数秒，不必让窗口停在断连页上等。
    try {
        [void](Close-ConsoleWindow -Port $script:Port -DataDir $script:DataDir -TimeoutMs 1500)
    } catch {
        Write-TrayLog ("关闭主界面失败：{0}" -f $_.Exception.Message) 'warn'
    }

    # 有 PID 时直接等进程退出；HTTP 轮询在守护刚退出时会卡在 keep-alive 超时上。
    $daemonPid = Get-StateValue $script:State @('console', 'pid')
    $pidKnown = $null -ne $daemonPid
    $daemonGone = $false
    if ($pidKnown) {
        if (-not $requested) {
            # 退出接口不可用（旧守护）：已经尽量用 /api/host/stop 下线，直接走强制结束。
            $daemonGone = $false
        } else {
            try {
                $daemonProcess = Get-Process -Id ([int]$daemonPid) -ErrorAction Stop
                Write-TrayLog ("等待控制台守护进程退出（PID {0}）" -f $daemonPid)
                if ($daemonProcess.WaitForExit(25000)) {
                    $daemonGone = $true
                }
            } catch {
                # 请求发出后进程已经退出（最常见）：直接视为完成。
                $daemonGone = $true
            }
        }
    }
    if (-not $pidKnown -and $requested) {
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        while ([DateTime]::UtcNow -lt $deadline -and (Test-ConsoleHealth)) {
            Start-Sleep -Milliseconds 300
        }
        $daemonGone = -not (Test-ConsoleHealth)
    }
    if (-not $daemonGone) {
        if ($requested) {
            Write-TrayLog '控制台守护未在 25s 内退出，尝试强制结束' 'warn'
        } else {
            Write-TrayLog '退出接口不可用，尝试强制结束控制台守护' 'warn'
        }
        [void](Stop-ConsoleProcess)
    } elseif ($requested) {
        Write-TrayLog '控制台守护已退出'
    }
    Finish-Tray
}

function Finish-Tray {
    if ($script:AppExiting) { return }
    $script:AppExiting = $true
    if ($null -ne $script:PollTimer) { $script:PollTimer.Stop() }
    if ($null -ne $script:TestTimer) { $script:TestTimer.Stop() }
    if ($null -ne $script:Notify) {
        try { $script:Notify.Visible = $false } catch { /* ignore */ }
    }
    [System.Windows.Forms.Application]::Exit()
}

function New-TrayMenu {
    $menu = New-Object System.Windows.Forms.ContextMenuStrip
    $menu.Font = New-Object System.Drawing.Font -ArgumentList @('Microsoft YaHei UI', [single]9)
    $menu.ShowImageMargin = $false
    $menu.ShowCheckMargin = $false

    $openItem = New-Object System.Windows.Forms.ToolStripMenuItem
    $openItem.Text = '打开主界面'
    $openItem.Font = New-Object System.Drawing.Font -ArgumentList @($menu.Font, [System.Drawing.FontStyle]::Bold)
    $openItem.add_Click({ Open-MainInterface })
    [void]$menu.Items.Add($openItem)
    [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

    $statusRoot = New-Object System.Windows.Forms.ToolStripMenuItem
    $statusRoot.Text = '状态速览'
    $script:StatusMenu = New-Object System.Windows.Forms.ContextMenuStrip
    $script:StatusMenu.Font = New-Object System.Drawing.Font -ArgumentList @('Microsoft YaHei UI', [single]9)
    $script:StatusMenu.ShowImageMargin = $false
    $script:StatusMenu.ShowCheckMargin = $false
    $statusRoot.DropDown = $script:StatusMenu
    [void]$menu.Items.Add($statusRoot)
    [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

    $quitItem = New-Object System.Windows.Forms.ToolStripMenuItem
    $quitItem.Text = '退出程序'
    $quitItem.add_Click({ Invoke-ConsoleQuit })
    [void]$menu.Items.Add($quitItem)

    $menu.add_Opening({ Update-StatusMenu })
    return $menu
}

function Start-TrayApp {
    $mutex = $null
    $owned = $false
    try {
        try {
            $mutex = New-Object -TypeName System.Threading.Mutex -ArgumentList @($false, ('Local\PocaConsoleTray-{0}' -f $script:Port))
            $owned = $mutex.WaitOne(0)
        } catch [System.Threading.AbandonedMutexException] {
            $owned = $true
        } catch {
            Write-TrayLog ("托盘单实例检查失败，按独立实例继续：{0}" -f $_.Exception.Message) 'warn'
            $owned = $true
            $mutex = $null
        }
        if (-not $owned) {
            Write-TrayLog '已有托盘实例，本实例退出'
            return
        }

        try {
            [IO.File]::WriteAllText($script:PidFile, [string]$PID, $script:Utf8NoBom)
        } catch {
            Write-TrayLog ("写入 tray.pid 失败：{0}" -f $_.Exception.Message) 'warn'
        }
        Write-TrayLog ('托盘启动（PID {0}，端口 {1}）' -f $PID, $script:Port)

        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        [System.Windows.Forms.Application]::EnableVisualStyles()
        [System.Windows.Forms.Application]::SetCompatibleTextRenderingDefault($false)

        $script:Form = New-Object System.Windows.Forms.Form
        $script:Form.Text = 'PocaRemote'
        $script:Form.ShowInTaskbar = $false
        $script:Form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
        $script:Form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
        $script:Form.Location = New-Object System.Drawing.Point(-32000, -32000)
        $script:Form.Size = New-Object System.Drawing.Size(1, 1)
        $script:Form.Opacity = 0

        $script:Menu = New-TrayMenu

        $script:Notify = New-Object System.Windows.Forms.NotifyIcon
        $script:Notify.Icon = New-TrayIcon -Tone 'idle'
        $script:Notify.Text = 'PocaRemote · 启动中'
        $script:Notify.ContextMenuStrip = $script:Menu
        $script:Notify.Visible = $false
        $script:Notify.add_MouseClick({
            if ($_.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-MainInterface }
        })
        $script:Notify.add_DoubleClick({ Open-MainInterface })

        $script:PollTimer = New-Object System.Windows.Forms.Timer
        $script:PollTimer.Interval = 2000
        $script:PollTimer.add_Tick({ Update-TrayStatus })
        $script:PollTimer.Start()

        Update-TrayStatus
        Update-StatusMenu
        $script:Notify.Visible = $true
        $script:Armed = $true

        if ($TestQuitAfterMs -gt 0) {
            $script:TestTimer = New-Object System.Windows.Forms.Timer
            $script:TestTimer.Interval = $TestQuitAfterMs
            $script:TestTimer.add_Tick({
                $script:TestTimer.Stop()
                Write-TrayLog ('验收模式：{0}ms 后执行退出程序' -f $TestQuitAfterMs)
                Invoke-ConsoleQuit -SkipConfirm
            })
            $script:TestTimer.Start()
        }

        [System.Windows.Forms.Application]::Run($script:Form)
    } finally {
        if ($null -ne $script:PollTimer) {
            try { $script:PollTimer.Stop(); $script:PollTimer.Dispose() } catch { /* ignore */ }
        }
        if ($null -ne $script:TestTimer) {
            try { $script:TestTimer.Stop(); $script:TestTimer.Dispose() } catch { /* ignore */ }
        }
        if ($null -ne $script:Notify) {
            try { $script:Notify.Visible = $false; $script:Notify.Dispose() } catch { /* ignore */ }
        }
        if ($null -ne $script:Menu) {
            try { $script:Menu.Dispose() } catch { /* ignore */ }
        }
        if ($null -ne $script:StatusMenu) {
            try { $script:StatusMenu.Dispose() } catch { /* ignore */ }
        }
        foreach ($icon in @($script:Icons.Values)) {
            try { $icon.Dispose() } catch { /* ignore */ }
        }
        if ($null -ne $script:TrayBrandImage) {
            try { $script:TrayBrandImage.Dispose() } catch { /* ignore */ }
            $script:TrayBrandImage = $null
        }
        if ($null -ne $script:Form) {
            try { if (-not $script:Form.IsDisposed) { $script:Form.Dispose() } } catch { /* ignore */ }
        }
        try {
            if (Test-Path -LiteralPath $script:PidFile) {
                $current = ([IO.File]::ReadAllText($script:PidFile)).Trim()
                if ($current -eq [string]$PID) { Remove-Item -LiteralPath $script:PidFile -Force }
            }
        } catch { /* ignore */ }
        if ($null -ne $mutex) {
            if ($owned) {
                try { [void]$mutex.ReleaseMutex() } catch { /* ignore */ }
            }
            try { $mutex.Dispose() } catch { /* ignore */ }
        }
        Write-TrayLog '托盘已退出'
    }
}

function Assert-TrayEqual {
    param($Expected, $Actual, [string]$Label)
    if ($Expected -ne $Actual) {
        throw ("{0}：期望「{1}」，实际「{2}」" -f $Label, $Expected, $Actual)
    }
}

function Assert-TrayMatch {
    param([string]$Text, [string]$Pattern, [string]$Label)
    if ($Text -notmatch $Pattern) {
        throw ("{0}：「{1}」不匹配 {2}" -f $Label, $Text, $Pattern)
    }
}

function New-TrayFixture {
    param(
        [string]$Phase = 'online',
        [string]$Path = 'p2p-direct',
        [bool]$Reachable = $true,
        [bool]$DryRun = $false,
        [bool]$Online = $true
    )
    $active = $Phase -eq 'online'
    return [pscustomobject]@{
        console   = [pscustomobject]@{
            version   = '0.1.0'
            startedAt = (Get-Date).AddMinutes(-10).ToString('o')
            dryRun    = $DryRun
        }
        host      = [pscustomobject]@{
            name     = 'DESKTOP-DEMO'
            phase    = $Phase
            online   = $Online
            enrolled = [pscustomobject]@{ deviceId = '25'; name = 'DESKTOP-DEMO'; service = 'https://example.test' }
            service  = [pscustomobject]@{ url = 'https://example.test'; reachable = $Reachable; latencyMs = 38; version = '0.2.3'; checkedAt = $null }
        }
        display   = [pscustomobject]@{ mode = 'virtual'; guardReady = $true }
        driver    = [pscustomobject]@{ state = 'installed-enabled'; ready = $true }
        session   = [pscustomobject]@{
            active  = $active
            id      = if ($active) { 87 } else { $null }
            path    = if ($active) { $Path } else { $null }
            metrics = [pscustomobject]@{ bitrateKbps = 21400; rttMs = 21; fps = 60 }
        }
    }
}

function Get-TrayLineValue {
    param($View, [string]$Label)
    foreach ($row in $View.lines) {
        if ($row.label.Trim() -eq $Label) { return $row.value }
    }
    return $null
}

function Invoke-TraySelfTest {
    Add-Type -AssemblyName System.Drawing
    Add-Type -AssemblyName System.Windows.Forms
    $script:TestPass = 0
    $script:TestFail = 0

    function Test-Case {
        param([string]$Name, [scriptblock]$Body)
        try {
            & $Body
            $script:TestPass += 1
            Write-Host ("PASS  {0}" -f $Name)
        } catch {
            $script:TestFail += 1
            Write-Host ("FAIL  {0}`n      {1}" -f $Name, $_.Exception.Message)
        }
    }

    Test-Case '无状态（守护未运行）→ 灰色离线' {
        $view = Get-ConsoleView -State $null
        Assert-TrayEqual 'idle' $view.tone 'tone'
        Assert-TrayEqual '未连接' $view.phase 'phase'
        Assert-TrayMatch $view.tooltip '控制台未运行' 'tooltip'
        Assert-TrayEqual 6 @($view.lines).Count '状态行数'
        Assert-TrayEqual '未连接' (Get-TrayLineValue $view '被控端') '被控端'
    }

    Test-Case '在线直连 → 绿色、会话与服务端明细' {
        $view = Get-ConsoleView -State (New-TrayFixture)
        Assert-TrayEqual 'ok' $view.tone 'tone'
        Assert-TrayEqual '在线' $view.phase 'phase'
        Assert-TrayMatch $view.tooltip '在线' 'tooltip'
        if ($view.tooltip.Length -gt 63) { throw ('tooltip 超长：{0}' -f $view.tooltip.Length) }
        Assert-TrayMatch (Get-TrayLineValue $view '会话') '直连' '会话路径'
        Assert-TrayMatch (Get-TrayLineValue $view '会话') '21\.4 Mbps' '会话码率'
        Assert-TrayMatch (Get-TrayLineValue $view '服务端') '38 ms' '服务端延迟'
        Assert-TrayMatch (Get-TrayLineValue $view '控制台') '运行' '控制台运行时长'
        Assert-TrayEqual 'DESKTOP-DEMO' (Get-TrayLineValue $view '设备') '设备名'
    }

    Test-Case '中继会话 → 琥珀色警告' {
        $view = Get-ConsoleView -State (New-TrayFixture -Path 'relay')
        Assert-TrayEqual 'warn' $view.tone 'tone'
        Assert-TrayMatch (Get-TrayLineValue $view '会话') '中继' '会话路径'
    }

    Test-Case '启动中/停止中 → 水青色进行中' {
        Assert-TrayEqual 'busy' (Get-ConsoleView -State (New-TrayFixture -Phase 'starting')).tone 'starting'
        Assert-TrayEqual 'busy' (Get-ConsoleView -State (New-TrayFixture -Phase 'stopping')).tone 'stopping'
        Assert-TrayEqual '启动中' (Get-ConsoleView -State (New-TrayFixture -Phase 'starting')).phase 'phase'
    }

    Test-Case '错误 → 红色' {
        $view = Get-ConsoleView -State (New-TrayFixture -Phase 'error')
        Assert-TrayEqual 'danger' $view.tone 'tone'
        Assert-TrayEqual '错误' $view.phase 'phase'
    }

    Test-Case '服务端不可达 / 在线不可用 → 琥珀色' {
        $view = Get-ConsoleView -State (New-TrayFixture -Reachable $false)
        Assert-TrayEqual 'warn' $view.tone 'service tone'
        Assert-TrayMatch (Get-TrayLineValue $view '服务端') '不可达' '服务端'
        $view2 = Get-ConsoleView -State (New-TrayFixture -Online $false)
        Assert-TrayEqual 'warn' $view2.tone 'host tone'
        Assert-TrayEqual '在线（不可用）' $view2.phase 'phase'
    }

    Test-Case 'dry-run 在控制台行标注「模拟」' {
        $view = Get-ConsoleView -State (New-TrayFixture -DryRun $true)
        Assert-TrayMatch (Get-TrayLineValue $view '控制台') '模拟' '控制台'
    }

    Test-Case '离线状态行不出现会话细节' {
        $view = Get-ConsoleView -State (New-TrayFixture -Phase 'idle')
        Assert-TrayEqual 'idle' $view.tone 'tone'
        Assert-TrayEqual '—' (Get-TrayLineValue $view '会话') '会话'
        Assert-TrayMatch (Get-TrayLineValue $view '控制台') '运行' '控制台'
    }

    Test-Case '托盘图标五种状态均可生成' {
        foreach ($tone in @('ok', 'busy', 'warn', 'danger', 'idle')) {
            $icon = New-TrayIcon -Tone $tone
            if ($null -eq $icon) { throw ("{0} 图标为空" -f $tone) }
            Assert-TrayEqual 32 $icon.Width ("{0} 宽度" -f $tone)
            Assert-TrayEqual 32 $icon.Height ("{0} 高度" -f $tone)
        }
    }

    Test-Case '菜单文本转义 & 并生成状态菜单' {
        Assert-TrayEqual 'A&&B' (ConvertTo-MenuText 'A&B') '转义'
        $script:StatusMenu = New-Object System.Windows.Forms.ContextMenuStrip
        $script:StatusMenu.ShowImageMargin = $false
        $script:View = Get-ConsoleView -State (New-TrayFixture)
        Update-StatusMenu
        # 6 行状态 + 分隔线 + 刷新 = 8 项
        Assert-TrayEqual 8 $script:StatusMenu.Items.Count '菜单项数'
        Assert-TrayEqual $false $script:StatusMenu.Items[0].Enabled '状态行只读'
        Assert-TrayMatch $script:StatusMenu.Items[0].Text '被控端' '首行'
        Assert-TrayEqual '刷新状态' $script:StatusMenu.Items[7].Text '刷新项'
        $script:StatusMenu.Dispose()
        $script:StatusMenu = $null
    }

    Test-Case '时长格式与悬停提示截断' {
        $now = Get-Date '2026-11-26 12:00:00'
        Assert-TrayEqual '1:30' (Format-ElapsedText -Started $now.AddSeconds(-90) -Now $now) '90s'
        Assert-TrayEqual '1:02:03' (Format-ElapsedText -Started $now.AddSeconds(-3723) -Now $now) '3723s'
        $long = Get-TooltipText -PhaseText ('长' * 40) -PathText ('长' * 40) -LatencyMs 38
        if ($long.Length -gt 63) { throw ('tooltip 截断失败：{0}' -f $long.Length) }
    }

    foreach ($icon in @($script:Icons.Values)) { $icon.Dispose() }
    $script:Icons.Clear()
    if ($null -ne $script:TrayBrandImage) { $script:TrayBrandImage.Dispose(); $script:TrayBrandImage = $null }

    $total = $script:TestPass + $script:TestFail
    if ($script:TestFail -gt 0) {
        Write-Host ("SELFTEST FAIL {0}/{1}" -f $script:TestPass, $total)
        return 1
    }
    Write-Host ("SELFTEST OK {0}/{1}" -f $script:TestPass, $total)
    return 0
}

function Invoke-TrayProbe {
    $state = Get-ConsoleState
    $view = Get-ConsoleView -State $state
    $lines = @()
    foreach ($row in $view.lines) {
        $lines += ($row.label + '　' + $row.value)
    }
    $payload = [pscustomobject]@{
        ok      = ($null -ne $state)
        port    = $script:Port
        tone    = $view.tone
        phase   = $view.phase
        tooltip = $view.tooltip
        lines   = $lines
    }
    $json = $payload | ConvertTo-Json -Depth 4
    # 直接写 UTF-8 字节：Windows PowerShell 5.1 在管道/重定向下按 OEM 代码页输出，中文会乱码。
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json + [Environment]::NewLine)
    $stream = [Console]::OpenStandardOutput()
    try {
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
    } finally {
        $stream.Dispose()
    }
    if ($null -eq $state) { return 1 }
    return 0
}

if ($SelfTest) {
    $testExit = Invoke-TraySelfTest
    exit $testExit
}
if ($Probe) {
    $probeExit = Invoke-TrayProbe
    exit $probeExit
}

try {
    Start-TrayApp
} catch {
    Write-TrayLog ("托盘异常退出：{0}" -f $_.Exception.Message) 'error'
    exit 1
}
