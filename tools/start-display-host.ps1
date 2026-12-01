# Optional, explicitly local display opt-in. Does not install drivers or change the topology at startup.
[CmdletBinding()]
param([switch]$AllowPrivacy,[uri]$Server,[string]$Name,[ValidateRange(1030,65514)][int]$Port,[string]$BinDir)
$ErrorActionPreference='Stop'
if (!$BinDir) { $BinDir=$PSScriptRoot }
$bin=(Resolve-Path -LiteralPath $BinDir).Path
$guard=(Get-Item -LiteralPath (Join-Path $bin 'poca-display-guard.exe')).FullName
& $guard --probe
if ($LASTEXITCODE -ne 0) { throw '虚拟屏未就绪，未启动或更改显示。请查看 UPDATE-324.txt；仍可用原脚本启动普通被控。' }
$old=[Environment]::GetEnvironmentVariable('POCA_DISPLAY_TOOLS','Process')
try {
    $env:POCA_DISPLAY_TOOLS=if($AllowPrivacy){'privacy'}else{'virtual'}
    if($AllowPrivacy){Write-Host '已允许本次会话使用隐私屏。本机 Ctrl+Alt+Shift+F11 可退出虚拟桌面并还原物理输出。'}
    $opts=@{BinDir=$bin}; foreach($key in 'Name','Port'){if($PSBoundParameters.ContainsKey($key)){$opts[$key]=$PSBoundParameters[$key]}}
    if($Server){& (Join-Path $bin 'start-account-host.ps1') -Server $Server @opts}
    else {& (Join-Path $bin 'start-ip-host.ps1') @opts}
} finally { [Environment]::SetEnvironmentVariable('POCA_DISPLAY_TOOLS',$old,'Process') }
