#Requires -Version 5.1
<#
.SYNOPSIS
    PocaRemote 受保护服务模式（P1）安装/卸载脚本：把 poca-host-svc.exe、sunshine.exe 与
    assets 复制到 %ProgramFiles%\PocaRemote，创建 LocalSystem 服务 PocaHostSvc，并把控制
    token 写入 %ProgramData%\PocaRemote\service.json（限制 ACL）。

    这是**可选增强**：不安装服务时控制台仍按旧方式以当前用户权限拉起 Sunshine。

.DESCRIPTION
    安全说明（重要）：
      - 安装包（NSIS）**不会**自动提权调用本脚本，也不会从用户可写的安装目录自动 runas。
        本脚本必须由用户手动在管理员 PowerShell 中运行；`-Elevate` 只用于你在已明确
        知情的情况下让脚本自行请求一次 UAC（例如从资源管理器启动时）。
      - 受保护组件（poca-host-svc.exe / sunshine.exe / assets）只在 %ProgramFiles% 下运行，
        普通用户不可写；token 文件对 Users 只读。
      - 本脚本不修改 BCD / Secure Boot / UAC / 测试签名。
      - 安装时顺带写入「局域网直连」的 Windows 防火墙入站规则（默认只对专用网络），
        卸载时撤销；规则只放行本产品自己的 sunshine.exe / pocahost-agent.exe，不是按端口
        对任意程序放行。不想改防火墙请加 -NoFirewall。
      - 用户数据（%LOCALAPPDATA%\PocaRemote）不在此脚本管理范围内。

    推荐（管理员 PowerShell，用户手动执行一次）：
        powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<安装目录>\tools\install-host-service.ps1" `
            -SourceDir "<安装目录>"
    普通 PowerShell 中显式追加 -Elevate 会请求一次 UAC；不追加则只打印指引并退出。

.PARAMETER SourceDir
    包含 sunshine.exe / poca-host-svc.exe / assets\ 的目录。安装包场景为 $INSTDIR
    （本脚本位于 <安装目录>\tools\ 下时默认取上一级）。

.PARAMETER InstallDir
    受保护安装目录，默认 %ProgramFiles%\PocaRemote。

.PARAMETER DataDir
    service.json 所在目录，默认 %ProgramData%\PocaRemote。

.PARAMETER Port
    控制端口，默认 47810。不能是 47800（控制台）或 47984..48010（Sunshine）。

.PARAMETER Uninstall
    停止并删除 PocaHostSvc，删除受保护安装目录与 service.json（-KeepConfig 可保留配置）。

.PARAMETER NoStart
    创建服务后不立即启动。

.PARAMETER RotateToken
    重新生成 service.json 的 token（旧 daemon 需要重新读取配置；默认复用既有 token）。

.PARAMETER NoFirewall
    不写入/撤销「局域网直连」的 Windows 防火墙入站规则。
    默认安装写规则、卸载删规则；只想装服务、防火墙自己管时用这个开关。

.PARAMETER RemoveData
    卸载时同时删除 %ProgramData%\PocaRemote 配置/日志（默认删除 service.json 与 service.log）。

.PARAMETER KeepConfig
    卸载时保留 %ProgramData%\PocaRemote\service.json（用于保留 token/端口）。

.PARAMETER DryRun
    只校验并打印计划，不做任何修改（不需要管理员）。等价于 -WhatIf。

.PARAMETER Elevate
    显式允许脚本在非管理员会话中通过 Start-Process -Verb RunAs 请求一次 UAC。
    不加此开关且非管理员时：只打印手动提权指引并以退出码 2 结束。

.EXAMPLE
    # 管理员 PowerShell：安装/升级受保护服务
    .\install-host-service.ps1 -SourceDir "$env:LOCALAPPDATA\Programs\PocaRemote"

.EXAMPLE
    # 校验计划（不需要管理员，不修改系统）
    .\install-host-service.ps1 -SourceDir "$env:LOCALAPPDATA\Programs\PocaRemote" -DryRun

.EXAMPLE
    # 用户手动触发的单次 UAC 安装（脚本会先打印安全提示）
    .\install-host-service.ps1 -SourceDir "$env:LOCALAPPDATA\Programs\PocaRemote" -Elevate

.EXAMPLE
    # 卸载（同样需要管理员）
    .\install-host-service.ps1 -Uninstall
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$SourceDir,
    [string]$InstallDir = (Join-Path $env:ProgramFiles 'PocaRemote'),
    [string]$DataDir = (Join-Path $env:ProgramData 'PocaRemote'),
    [int]$Port = 47810,
    [switch]$Uninstall,
    [switch]$NoStart,
    [switch]$RotateToken,
    [switch]$RemoveData,
    [switch]$KeepConfig,
    [switch]$NoFirewall,
    [switch]$DryRun,
    [switch]$Elevate,
    [switch]$Elevated,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ServiceName = 'PocaHostSvc'
$ServiceDisplayName = 'PocaRemote 受保护服务'
$EffectiveDryRun = [bool]($DryRun -or $WhatIfPreference)
$InvalidExitCode = 1
$ElevationRequiredExitCode = 2

# 脚本作用域的显式参数快照：函数内的 $PSBoundParameters 只表示函数自身参数，
# 提权转发必须使用脚本级快照。
$ScriptBoundParameters = @{}
foreach ($entry in $PSBoundParameters.GetEnumerator()) {
    $ScriptBoundParameters[$entry.Key] = $entry.Value
}
$PortWasExplicitlySet = $ScriptBoundParameters.ContainsKey('Port')

function Write-Status([string]$Text) {
    if (-not $Quiet) { Write-Host $Text }
}

function Write-Plan([string]$Text) {
    Write-Host "  [计划] $Text" -ForegroundColor DarkCyan
}

function Write-Warn([string]$Text) {
    Write-Warning $Text
}

function Test-Admin {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-Admin {
    if (-not (Test-Admin)) {
        throw '需要管理员权限（LocalSystem 服务安装/卸载）。请从管理员 PowerShell 运行；详见 -DryRun 输出与 README。'
    }
}

function Get-WindowsPowerShell {
    $candidate = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if (Test-Path -LiteralPath $candidate) { return $candidate }
    $command = Get-Command powershell.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    throw '未找到 Windows PowerShell 5.1（powershell.exe）'
}

# 非管理员时的行为：DryRun 只打印计划；没有 -Elevate 就只给指引；显式 -Elevate 才请求一次 UAC。
function Invoke-SelfElevation {
    $psExe = Get-WindowsPowerShell
    $childArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Elevated')
    foreach ($entry in $ScriptBoundParameters.GetEnumerator()) {
        if (@('Elevate', 'Elevated', 'DryRun', 'Quiet') -contains $entry.Key) { continue }
        if ($entry.Value -is [System.Management.Automation.SwitchParameter]) {
            if ($entry.Value.IsPresent) { $childArgs += "-$($entry.Key)" }
        } else {
            $childArgs += "-$($entry.Key)"
            $childArgs += ('"' + [string]$entry.Value + '"')
        }
    }
    if ($Quiet) { $childArgs += '-Quiet' }
    Write-Status '正在请求管理员权限（UAC，仅本次手动安装）…'
    try {
        $process = Start-Process -FilePath $psExe -Verb RunAs -Wait -PassThru -ArgumentList $childArgs -ErrorAction Stop
    } catch {
        Write-Warn "未能获得管理员权限（UAC 被取消？）：$($_.Exception.Message)"
        exit $ElevationRequiredExitCode
    }
    exit [int]$process.ExitCode
}

function Resolve-AbsolutePath([string]$Value, [string]$Name) {
    if ([string]::IsNullOrWhiteSpace($Value)) { throw "$Name 不能为空" }
    if ($Value -match '[\x00\r\n"]') { throw "$Name 包含非法字符：$Value" }
    if (-not [System.IO.Path]::IsPathRooted($Value)) { throw "$Name 必须是绝对路径：$Value" }
    return [System.IO.Path]::GetFullPath($Value)
}

function Test-ReservedPort([int]$Value) {
    if ($Value -eq 47800) { return $true }
    if ($Value -ge 47984 -and $Value -le 48010) { return $true }
    return $false
}

function Assert-Port([int]$Value) {
    if ($Value -lt 1030 -or $Value -gt 65535) { throw "端口 $Value 超出 1030..65535" }
    if (Test-ReservedPort $Value) { throw "端口 $Value 与 PocaRemote 控制台/Sunshine 端口冲突，请换一个" }
}

function Resolve-SourceDir {
    param([string]$Explicit)
    if (-not [string]::IsNullOrWhiteSpace($Explicit)) {
        return Resolve-AbsolutePath $Explicit 'SourceDir'
    }
    $candidate = Split-Path -Parent $PSScriptRoot
    if (Test-Path -LiteralPath (Join-Path $candidate 'poca-host-svc.exe')) { return $candidate }
    throw '请用 -SourceDir 指定安装包根目录（需包含 poca-host-svc.exe / sunshine.exe / assets\）'
}

function Assert-SourceLayout([string]$Root) {
    # Sunshine 以自身 exe 所在目录解析 poca-display-guard.exe（poca_virtual.cpp 的 helper()）：
    # 服务模式下 sunshine 位于 %ProgramFiles%\PocaRemote，虚拟屏 helper 必须一起复制，
    # 否则虚拟/隐私显示会静默失败。缺文件时明确报错而不是留下半可用安装。
    $required = @(
        (Join-Path $Root 'poca-host-svc.exe'),
        (Join-Path $Root 'sunshine.exe'),
        (Join-Path $Root 'poca-display-guard.exe'),
        (Join-Path $Root 'assets\apps.json')
    )
    $missing = @($required | Where-Object { -not (Test-Path -LiteralPath $_) })
    if ($missing.Count -gt 0) {
        throw ("源目录缺少受保护服务文件（sunshine.exe 同目录的 poca-display-guard.exe 是虚拟屏必需项）：`n  " + ($missing -join "`n  "))
    }
}

function New-RandomToken {
    $bytes = New-Object 'System.Byte[]' 16
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return (-join ($bytes | ForEach-Object { $_.ToString('x2') }))
}

function Read-ServiceConfig([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $raw = [System.IO.File]::ReadAllText($Path)
        $config = $raw | ConvertFrom-Json
        if (-not $config -or $null -eq $config.port -or [string]::IsNullOrWhiteSpace([string]$config.token)) { return $null }
        return $config
    } catch {
        return $null
    }
}

function Write-ServiceConfig([string]$Path, [int]$ConfigPort, [string]$Token, [string]$Root) {
    $payload = [ordered]@{
        port       = $ConfigPort
        token      = $Token
        installDir = $Root
    }
    $json = ($payload | ConvertTo-Json -Compress)
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, ($json + "`n"), $encoding)
}

function Set-RestrictedAcl([string]$Directory, [string]$File) {
    # SYSTEM / Administrators 完全控制；Users 只能读（daemon 以普通用户读取 port/token）。
    $dirResult = & icacls.exe $Directory /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)R' 2>&1
    if ($LASTEXITCODE -ne 0) { throw "设置 $Directory ACL 失败：$dirResult" }
    $fileResult = & icacls.exe $File /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' '*S-1-5-32-545:R' 2>&1
    if ($LASTEXITCODE -ne 0) { throw "设置 $File ACL 失败：$fileResult" }
}

function Copy-ProtectedTree([string]$Source, [string]$Destination) {
    if (-not (Test-Path -LiteralPath $Destination)) {
        New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    }
    # sunshine.exe 与其同目录 helper（poca-display-guard.exe）必须成对复制。
    foreach ($file in @('poca-host-svc.exe', 'sunshine.exe', 'poca-display-guard.exe')) {
        Copy-Item -LiteralPath (Join-Path $Source $file) -Destination (Join-Path $Destination $file) -Force
    }
    Get-ChildItem -LiteralPath $Source -Filter '*.dll' -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $Destination $_.Name) -Force
    }
    $assetsSource = Join-Path $Source 'assets'
    $assetsTarget = Join-Path $Destination 'assets'
    if (Test-Path -LiteralPath $assetsTarget) { Remove-Item -LiteralPath $assetsTarget -Recurse -Force }
    Copy-Item -LiteralPath $assetsSource -Destination $assetsTarget -Recurse -Force
}

# 局域网直连需要放行 Sunshine 的入站端口。规则实现放在同目录的 host-firewall.ps1：
# 安装包（勾选「允许局域网直连」）、服务安装与管理员手动执行共用同一份逻辑。
# 失败只告警，不中断安装：没有规则时主控端会走账号服务中继，功能降级但不影响上线。
function Invoke-HostFirewall([string]$Action) {
    if ($NoFirewall) {
        Write-Status '  已跳过防火墙规则（-NoFirewall）'
        return
    }
    $script = Join-Path $PSScriptRoot 'host-firewall.ps1'
    if (-not (Test-Path -LiteralPath $script)) {
        Write-Warn "缺少 $script，跳过局域网直连放行（主控端将只能走中继）"
        return
    }
    try {
        if ($Action -eq 'Remove') {
            & $script -Remove -Quiet
        } else {
            & $script -Install -Quiet
        }
    } catch {
        Write-Warn "写入防火墙规则失败（局域网直连会被拦截，可稍后手动重跑 tools\host-firewall.ps1 -Install）：$($_.Exception.Message)"
    }
}

function Get-ServiceState {
    $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($null -eq $service) { return $null }
    return [string]$service.Status
}

function Wait-ServiceState([string]$Expected, [int]$TimeoutSeconds) {
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $state = Get-ServiceState
        if ($null -eq $state) { return $Expected -eq 'Absent' }
        if ($state -eq $Expected) { return $true }
        Start-Sleep -Milliseconds 300
    }
    return $false
}

function Invoke-Sc([string[]]$Arguments) {
    $output = & sc.exe @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw ("sc.exe " + ($Arguments -join ' ') + " 失败（exit=$LASTEXITCODE）：`n" + ($output -join "`n"))
    }
    return ($output -join "`n")
}

function Install-Service {
    $source = Resolve-SourceDir $Script:SourceDir
    Assert-SourceLayout $source
    $installRoot = Resolve-AbsolutePath $Script:InstallDir 'InstallDir'
    $dataRoot = Resolve-AbsolutePath $Script:DataDir 'DataDir'
    Assert-Port $Script:Port
    $serviceExe = Join-Path $installRoot 'poca-host-svc.exe'
    $configFile = Join-Path $dataRoot 'service.json'
    $existingConfig = Read-ServiceConfig $configFile

    $portWasBound = $PortWasExplicitlySet
    $configPort = $Script:Port
    if ($null -ne $existingConfig -and -not $portWasBound) {
        $existingPort = 0
        try { $existingPort = [int]$existingConfig.port } catch { $existingPort = 0 }
        if ($existingPort -ge 1030 -and $existingPort -le 65535 -and -not (Test-ReservedPort $existingPort)) {
            $configPort = $existingPort
        }
    }
    $token = New-RandomToken
    if ($null -ne $existingConfig -and -not $RotateToken -and $existingConfig.token -is [string] -and $existingConfig.token.Length -ge 16) {
        $existingToken = [string]$existingConfig.token
        if ($existingToken -match '^[\x21-\x7e]{16,128}$') { $token = $existingToken }
    }

    Write-Status "PocaRemote 受保护服务安装计划"
    Write-Status "  服务名：$ServiceName（LocalSystem，自动启动）"
    Write-Status "  源目录：$source"
    Write-Status "  安装到：$installRoot"
    Write-Status "  配置：  $configFile（端口 $configPort，token 长度 $($token.Length)）"

    if ($EffectiveDryRun) {
        Write-Plan "复制 poca-host-svc.exe / sunshine.exe / poca-display-guard.exe / *.dll / assets\ 到 $installRoot"
        Write-Plan "写入 $configFile 并限制 ACL（SYSTEM/Administrators 完全控制，Users 只读）"
        Write-Plan "sc.exe create $ServiceName binPath= `"$serviceExe`" start= auto obj= LocalSystem"
        Write-Plan "sc.exe privs $ServiceName SeAssignPrimaryTokenPrivilege/SeIncreaseQuotaPrivilege/SeTcbPrivilege"
        if (-not $NoStart) { Write-Plan "sc.exe start $ServiceName 并等待 RUNNING" }
        if (-not $NoFirewall) { Write-Plan '写入 Windows 防火墙入站规则：TCP 47984/47989/47990/48010、UDP 47998-48002（Sunshine）与 UDP 41200-41250（账号代理），仅专用网络' }
        Write-Status 'DryRun：未做任何修改。'
        return
    }

    Assert-Admin
    $runningState = Get-ServiceState
    if ($null -ne $runningState) {
        Write-Status "  检测到已安装的服务（状态 $runningState），先停止以替换受保护文件…"
        if ($runningState -ne 'Stopped') {
            & sc.exe stop $ServiceName | Out-Null
            if (-not (Wait-ServiceState -Expected 'Stopped' -TimeoutSeconds 20)) {
                throw '既有 PocaHostSvc 未在 20s 内停止；请检查是否有 Sunshine 未退出'
            }
        }
    }

    Write-Status '  复制受保护文件…'
    Copy-ProtectedTree -Source $source -Destination $installRoot

    Write-Status '  写入 service.json 并限制 ACL…'
    if (-not (Test-Path -LiteralPath $dataRoot)) {
        New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null
    }
    # service.log 也放在 DataDir：确保 daemon/服务可写，用户不可写。
    Write-ServiceConfig -Path $configFile -ConfigPort $configPort -Token $token -Root $installRoot
    Set-RestrictedAcl -Directory $dataRoot -File $configFile

    Write-Status '  创建/更新 Windows 服务…'
    if ($null -eq $runningState) {
        Invoke-Sc @('create', $ServiceName, 'binPath=', $serviceExe, 'start=', 'auto', 'obj=', 'LocalSystem', 'DisplayName=', $ServiceDisplayName) | Out-Null
    } else {
        Invoke-Sc @('config', $ServiceName, 'binPath=', $serviceExe, 'start=', 'auto', 'obj=', 'LocalSystem', 'DisplayName=', $ServiceDisplayName) | Out-Null
    }
    Invoke-Sc @('description', $ServiceName, 'PocaRemote 受保护主机服务：以 SYSTEM 在活动控制台会话启动 Sunshine（可选 P1 模式）') | Out-Null
    # CreateProcessAsUser 需要令牌特权；LocalSystem 具备这些特权，显式声明可避免 SCM 按最小特权裁剪。
    try {
        Invoke-Sc @('privs', $ServiceName, 'SeAssignPrimaryTokenPrivilege/SeIncreaseQuotaPrivilege/SeTcbPrivilege') | Out-Null
    } catch {
        Write-Warn "设置服务特权失败（LocalSystem 通常已具备，可继续）：$($_.Exception.Message)"
    }

    if (-not $NoStart) {
        Write-Status '  启动服务…'
        & sc.exe start $ServiceName | Out-Null
        if (-not (Wait-ServiceState -Expected 'Running' -TimeoutSeconds 25)) {
            $state = Get-ServiceState
            throw "PocaHostSvc 未在 25s 内进入 RUNNING（当前 $state）。查看 %ProgramData%\PocaRemote\service.log"
        }
    }

    Write-Status '  放行局域网直连（Windows 防火墙入站规则）…'
    Invoke-HostFirewall 'Install'

    $verify = Read-ServiceConfig $configFile
    if ($null -eq $verify -or [string]$verify.token -ne $token) {
        throw "service.json 写入后校验失败：$configFile"
    }

    Write-Status ''
    Write-Status "完成：$ServiceName 已安装并$(if ($NoStart) { '未启动（-NoStart）' } else { '运行中' })。"
    Write-Status "  service.json：$configFile（port=$configPort）"
    Write-Status '  控制台下次启动会自动探测该服务；服务不可用时自动回退旧模式。'
    Write-Status '  仍未实现：P3 的 Winlogon 画面采集/输入（UAC 串流需要 P3 + 本服务同时就位）。'
}

function Uninstall-Service {
    $installRoot = Resolve-AbsolutePath $Script:InstallDir 'InstallDir'
    $dataRoot = Resolve-AbsolutePath $Script:DataDir 'DataDir'
    $serviceExe = Join-Path $installRoot 'poca-host-svc.exe'

    $serviceState = Get-ServiceState
    $installExists = Test-Path -LiteralPath $installRoot
    Write-Status "PocaRemote 受保护服务卸载计划"
    Write-Status "  服务：$ServiceName（当前：$(if ($null -eq $serviceState) { '未安装' } else { $serviceState }))"
    Write-Status "  受保护目录：$installRoot"
    Write-Status "  配置：$dataRoot"

    if ($EffectiveDryRun) {
        if ($null -ne $serviceState) {
            Write-Plan "sc.exe stop $ServiceName 并等待 STOPPED"
            Write-Plan "sc.exe delete $ServiceName"
        }
        if (-not $NoFirewall) { Write-Plan '撤销局域网直连的 Windows 防火墙入站规则' }
        if ($installExists) { Write-Plan "删除受保护目录 $installRoot（仅限 Program Files 下的 PocaRemote）" }
        if ($RemoveData) {
            Write-Plan "删除 $dataRoot（-RemoveData）"
        } elseif (-not $KeepConfig) {
            Write-Plan "删除 $dataRoot\service.json 与 service.log（保留目录）"
        }
        Write-Status 'DryRun：未做任何修改。'
        return
    }

    if ($null -eq $serviceState -and -not $installExists) {
        Write-Status '未检测到 PocaHostSvc 或受保护安装目录，无需卸载。'
        return
    }
    Assert-Admin

    if ($null -ne $serviceState) {
        Write-Status '  停止服务…'
        if ($serviceState -ne 'Stopped') {
            & sc.exe stop $ServiceName | Out-Null
            if (-not (Wait-ServiceState -Expected 'Stopped' -TimeoutSeconds 20)) {
                throw 'PocaHostSvc 未在 20s 内停止；请先手动停止正在运行的 Sunshine 后重试'
            }
        }
        Write-Status '  删除服务…'
        Invoke-Sc @('delete', $ServiceName) | Out-Null
        if (-not (Wait-ServiceState -Expected 'Absent' -TimeoutSeconds 15)) {
            throw 'PocaHostSvc 服务删除后仍未消失，请重启后重试'
        }
    }

    Write-Status '  撤销局域网直连的防火墙规则…'
    Invoke-HostFirewall 'Remove'

    if ($installExists) {
        # 安全护栏：只删除 Program Files 下、且确实是 PocaRemote 受保护目录的路径。
        $programFiles = [System.IO.Path]::GetFullPath($env:ProgramFiles).TrimEnd('\')
        $resolved = [System.IO.Path]::GetFullPath($installRoot).TrimEnd('\')
        if ($resolved -eq $programFiles) { throw '拒绝删除 Program Files 根目录本身' }
        if (-not $resolved.StartsWith($programFiles + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "拒绝删除不在 %ProgramFiles% 下的目录：$resolved"
        }
        if ((Split-Path -Leaf $resolved) -ne 'PocaRemote') {
            throw "拒绝删除非 PocaRemote 目录：$resolved"
        }
        Write-Status "  删除受保护目录 $resolved…"
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }

    $configFile = Join-Path $dataRoot 'service.json'
    $logFile = Join-Path $dataRoot 'service.log'
    if ($RemoveData) {
        if (Test-Path -LiteralPath $dataRoot) {
            Write-Status "  删除配置目录 $dataRoot…"
            Remove-Item -LiteralPath $dataRoot -Recurse -Force
        }
    } elseif (-not $KeepConfig) {
        foreach ($file in @($configFile, $logFile)) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
        }
        if ((Test-Path -LiteralPath $dataRoot) -and -not (Get-ChildItem -LiteralPath $dataRoot -Force | Select-Object -First 1)) {
            Remove-Item -LiteralPath $dataRoot -Force
        }
    }

    Write-Status ''
    Write-Status "完成：$ServiceName 已移除。"
    Write-Status '  用户数据（%LOCALAPPDATA%\PocaRemote）未受影响；控制台将继续以旧模式运行。'
}

try {
    if (-not (Test-Admin)) {
        if ($EffectiveDryRun) {
            # DryRun 不需要提权：继续走校验 + 计划打印。
        } elseif ($Elevated) {
            throw '已请求 -Elevated 但仍不是管理员；请从管理员 PowerShell 运行。'
        } elseif ($Elevate) {
            # 仅在用户显式加 -Elevate 时请求一次 UAC（用户手动发起的安装动作）。
            Write-Warn '即将通过 Start-Process -Verb RunAs 请求管理员权限；脚本来自当前用户安装目录，请确认它未被他人替换。'
            Invoke-SelfElevation
        } else {
            $scriptPath = $PSCommandPath
            Write-Host '需要管理员权限：本脚本不自动提权（避免从用户可写目录自动 UAC）。' -ForegroundColor Yellow
            Write-Host '请任选其一：' -ForegroundColor Yellow
            Write-Host '  1) 以管理员身份打开 PowerShell（或 Windows Terminal），然后运行：'
            Write-Host ('     powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}"{1}' -f $scriptPath, $(if ($Uninstall) { ' -Uninstall' } else { ' -SourceDir "<安装目录>"' }))
            Write-Host '  2) 确认脚本来源可信后，在普通 PowerShell 里显式加 -Elevate（会请求一次 UAC）：'
            Write-Host ('     powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}" -Elevate{1}' -f $scriptPath, $(if ($Uninstall) { ' -Uninstall' } else { ' -SourceDir "<安装目录>"' }))
            Write-Host '  3) 只看计划不改系统：追加 -DryRun'
            exit $ElevationRequiredExitCode
        }
    }

    if ($Uninstall) {
        Uninstall-Service
    } else {
        Install-Service
    }
    exit 0
} catch {
    Write-Host ("错误：" + $_.Exception.Message) -ForegroundColor Red
    exit $InvalidExitCode
}
