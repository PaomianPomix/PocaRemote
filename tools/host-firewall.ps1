#Requires -Version 5.1
<#
.SYNOPSIS
    为 PocaRemote Windows 被控端写入/撤销「局域网直连」所需的 Windows 防火墙入站规则。

.DESCRIPTION
    Windows 防火墙默认丢弃入站连接。被控端的局域网直连是主控端直接连 Sunshine 的
    GameStream 端口（TCP 47984/47989/47990/48010），因此必须显式放行；否则主控端
    只能走账号服务中继，控制台里看到的链路永远是 relay。

    本脚本按「可执行文件路径」建规则，而不是按端口对任意程序放行：
      PocaRemote LAN Sunshine TCP（protected/user）  TCP 47984,47989,47990,48010
      PocaRemote LAN Sunshine UDP（protected/user）  UDP 47998,47999,48000,48002
      PocaRemote LAN Agent UDP（protected/user）     UDP 41200-41250（打洞区间）

    受保护服务模式（%ProgramFiles%\PocaRemote）与普通模式（%LOCALAPPDATA%）的
    sunshine.exe 是两份文件，脚本会为实际存在的路径各建一组；升级/换模式后重跑
    即可（同名规则先删后建，幂等）。

    默认只对「专用网络」（Private）放行：校园网/家用网通常就是 Private，公共 Wi-Fi
    不会被误放行。手机热点等场景确需放行时可显式追加 -NetworkProfile Private,Public。

    写规则需要管理员权限；-Status / -DryRun 不需要。

.PARAMETER Install
    默认动作：写入（或刷新）入站规则。

.PARAMETER Remove
    删除本脚本创建的全部规则（按显示名前缀 "PocaRemote LAN " 匹配，不碰其他规则）。

.PARAMETER Status
    只列出当前规则与端口，不修改任何东西。

.PARAMETER NetworkProfile
    规则生效的网络配置文件，默认 Private。可传 Private,Public 或 Domain。

.PARAMETER SunshinePath
    额外指定 sunshine.exe 路径（可多个）。默认会自动发现：
      %ProgramFiles%\PocaRemote\sunshine.exe
      %LOCALAPPDATA%\Programs\PocaRemote\sunshine.exe
    显式传入的路径只做追加，不会取消默认发现。

.PARAMETER AgentPath
    额外指定 pocahost-agent.exe 路径（可多个），默认同上目录自动发现。

.PARAMETER DryRun
    只打印将要做的事，不写系统。

.PARAMETER Quiet
    不打印成功摘要（供安装脚本调用）。

.EXAMPLE
    # 安装包勾选「允许局域网直连」时由 poca-launcher --allow-lan 提权执行
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\host-firewall.ps1 -Install

.EXAMPLE
    # 撤销
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\host-firewall.ps1 -Remove

.EXAMPLE
    # 只看现状（不需要管理员）
    .\tools\host-firewall.ps1 -Status
#>
[CmdletBinding()]
param(
    [switch]$Install,
    [switch]$Remove,
    [switch]$Status,
    [ValidateSet('Private', 'Public', 'Domain')]
    [string[]]$NetworkProfile = @('Private'),
    [string[]]$SunshinePath,
    [string[]]$AgentPath,
    [switch]$DryRun,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'

# 规则名前缀：撤销时只按这个前缀匹配，绝不批量删除别人的规则。
$RulePrefix = 'PocaRemote LAN '
$SunshineTcpPorts = @(47984, 47989, 47990, 48010)
$SunshineUdpPorts = @(47998, 47999, 48000, 48002)
$AgentUdpPorts = @('41200-41250')

$Action = 'Install'
$selected = 0
if ($Install) { $selected++ }
if ($Remove) { $selected++ }
if ($Status) { $selected++ }
if ($selected -gt 1) { throw '-Install、-Remove、-Status 只能选一个' }
if ($Remove) { $Action = 'Remove' }
if ($Status) { $Action = 'Status' }

function Write-Status([string]$Text) {
    if (-not $Quiet) { Write-Host $Text }
}

function Test-Admin {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-DefaultCandidates([string]$FileName) {
    $result = @()
    if ($env:ProgramFiles) {
        $result += (Join-Path $env:ProgramFiles ('PocaRemote\' + $FileName))
    }
    if (${env:ProgramFiles(x86)}) {
        $result += (Join-Path ${env:ProgramFiles(x86)} ('PocaRemote\' + $FileName))
    }
    if ($env:LOCALAPPDATA) {
        $result += (Join-Path $env:LOCALAPPDATA ('Programs\PocaRemote\' + $FileName))
    }
    return $result
}

function Resolve-Targets([string[]]$Explicit, [string]$FileName) {
    $all = @()
    if ($Explicit) { $all += $Explicit }
    $all += (Get-DefaultCandidates $FileName)
    $seen = @{}
    $resolved = @()
    foreach ($raw in $all) {
        if ([string]::IsNullOrWhiteSpace($raw)) { continue }
        if ($raw -match '[\x00\r\n"]') { throw "路径包含非法字符：$raw" }
        $full = [System.IO.Path]::GetFullPath($raw)
        $key = $full.ToLowerInvariant()
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
        $resolved += [pscustomobject]@{
            Path = $full
            Tag  = (Get-PathTag $full)
        }
    }
    return $resolved
}

# 规则名里带一个短标签，便于在「高级安全 Windows 防火墙」里分清受保护/普通模式。
function Get-PathTag([string]$FullPath) {
    $lower = $FullPath.ToLowerInvariant()
    if ($env:ProgramFiles -and $lower.StartsWith(([System.IO.Path]::GetFullPath($env:ProgramFiles)).ToLowerInvariant() + '\pocaremote\')) {
        return 'protected'
    }
    return 'user'
}

function Get-ExistingRules {
    $rules = @(Get-NetFirewallRule -Direction Inbound -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -like ($RulePrefix + '*') })
    return $rules
}

function Remove-AllRules {
    $rules = Get-ExistingRules
    if ($rules.Count -eq 0) {
        Write-Status '没有需要删除的 PocaRemote 局域网直连规则。'
        return 0
    }
    foreach ($rule in $rules) {
        if ($DryRun) {
            Write-Status ("  [计划] 删除规则：" + $rule.DisplayName)
            continue
        }
        Remove-NetFirewallRule -Name $rule.Name -ErrorAction Stop
        Write-Status ("  已删除规则：" + $rule.DisplayName)
    }
    return $rules.Count
}

function New-HostRule([string]$DisplayName, [string]$Protocol, [string[]]$Ports, [string]$Program, [string[]]$Profiles) {
    if ($DryRun) {
        Write-Status ("  [计划] 新建规则：" + $DisplayName + "（" + $Protocol + " " + ($Ports -join ',') + "，" + ($Profiles -join '/') + "，" + $Program + "）")
        return
    }
    $existing = @(Get-NetFirewallRule -DisplayName $DisplayName -ErrorAction SilentlyContinue)
    foreach ($rule in $existing) { Remove-NetFirewallRule -Name $rule.Name -ErrorAction Stop }
    New-NetFirewallRule -DisplayName $DisplayName -Direction Inbound -Action Allow `
        -Protocol $Protocol -LocalPort $Ports -Program $Program -Profile $Profiles `
        -Description 'PocaRemote 局域网直连（由安装程序/ tools\host-firewall.ps1 维护）' | Out-Null
    Write-Status ("  已放行：" + $DisplayName + "（" + $Protocol + " " + ($Ports -join ',') + "，" + $Program + "）")
}

function Show-Rules {
    $rules = Get-ExistingRules
    if ($rules.Count -eq 0) {
        Write-Host '当前没有 PocaRemote 局域网直连规则。'
        return
    }
    $rows = @()
    foreach ($rule in $rules) {
        $portFilter = $rule | Get-NetFirewallPortFilter
        $appFilter = $rule | Get-NetFirewallApplicationFilter
        $rows += [pscustomobject]@{
            Name    = $rule.DisplayName
            Enabled = [string]$rule.Enabled
            Action  = [string]$rule.Action
            Profile = [string]$rule.Profile
            Proto   = [string]$portFilter.Protocol
            Ports   = [string]$portFilter.LocalPort
            Program = [string]$appFilter.Program
        }
    }
    $rows | Format-Table -AutoSize -Wrap
}

if (-not (Get-Command New-NetFirewallRule -ErrorAction SilentlyContinue)) {
    throw '当前系统缺少 NetSecurity 模块（New-NetFirewallRule），无法写入防火墙规则；需要 Windows 8/Server 2012 及以上'
}

if ($Action -eq 'Status') {
    Show-Rules
    return
}

if ($Action -eq 'Remove') {
    Write-Status 'PocaRemote 局域网直连规则：撤销'
    if (-not $DryRun -and -not (Test-Admin)) {
        throw '撤销防火墙规则需要管理员权限：请从管理员 PowerShell 运行，或让安装程序通过 UAC 触发'
    }
    [void](Remove-AllRules)
    return
}

# ---------- Install ----------
$sunshineTargets = @(Resolve-Targets $SunshinePath 'sunshine.exe')
$agentTargets = @(Resolve-Targets $AgentPath 'pocahost-agent.exe')

Write-Status 'PocaRemote 局域网直连规则：写入'
Write-Status ("  网络配置文件：" + ($NetworkProfile -join ', '))
if ($sunshineTargets.Count -eq 0) {
    Write-Status '  [跳过] 未找到 sunshine.exe：请先安装被控端，或显式传 -SunshinePath'
}
if ($agentTargets.Count -eq 0) {
    Write-Status '  [跳过] 未找到 pocahost-agent.exe：局域网直连仍可用，只是不走打洞直连'
}

if ($sunshineTargets.Count -eq 0 -and $agentTargets.Count -eq 0) {
    throw '没有找到任何可放行的可执行文件：请在被控端安装目录下运行，或用 -SunshinePath 指定'
}

if (-not $DryRun -and -not (Test-Admin)) {
    throw '写入防火墙规则需要管理员权限：请从管理员 PowerShell 运行，或让安装程序通过 UAC 触发'
}

# 顺手清掉旧规则，避免换安装模式（受保护/普通）后留下指向旧路径的死规则。
if (-not $DryRun) { [void](Remove-AllRules) }

foreach ($target in $sunshineTargets) {
    $name = $RulePrefix + 'Sunshine TCP (' + $target.Tag + ')'
    New-HostRule -DisplayName $name -Protocol 'TCP' -Ports $SunshineTcpPorts -Program $target.Path -Profiles $NetworkProfile
    $name = $RulePrefix + 'Sunshine UDP (' + $target.Tag + ')'
    New-HostRule -DisplayName $name -Protocol 'UDP' -Ports $SunshineUdpPorts -Program $target.Path -Profiles $NetworkProfile
}

foreach ($target in $agentTargets) {
    $name = $RulePrefix + 'Agent UDP (' + $target.Tag + ')'
    New-HostRule -DisplayName $name -Protocol 'UDP' -Ports $AgentUdpPorts -Program $target.Path -Profiles $NetworkProfile
}

if ($DryRun) {
    Write-Status 'DryRun：未做任何修改。'
    return
}

Write-Status ''
Write-Status '完成。主控端重新发起一次会话即可看到局域网直连（控制台「链路」不再是 relay）。'
Write-Status '提示：手机必须与被控端在同一局域网，且该网络没有开启 AP 隔离。'
