# Offline launcher regression. No real processes are enumerated, started, or stopped.
param([string]$Launcher)
$ErrorActionPreference = 'Stop'
if (!$Launcher) { $Launcher = Join-Path $PSScriptRoot 'start-account-host.ps1' }
$root = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('poca owner test ' + [guid]::NewGuid().ToString('N')))).FullName
$bin = Join-Path $root 'bin'; $assets = Join-Path $bin 'assets'
$app = Join-Path $root 'PocaRemote'; $state = Join-Path $app 'AccountHost'
$grant = Join-Path $state 'poca-session.json'; $device = Join-Path $state 'device.json'
$hostLock = Join-Path $state 'host.lock'; $ownerLock = Join-Path $state 'signal-owner.lock'
$oldLocal = $env:LOCALAPPDATA
$fixture = @{ processes=@(); enumerations=0; denied=$false; sideEffects=0; cases=0 }
$marker = 'fixture-only-' + [guid]::NewGuid().ToString('N')
$sampleGrant = '{"fixture":"' + $marker + '"}'; $sampleDevice = '{"service":"https://other.invalid","sentinel":"' + $marker + '"}'
function Get-CimInstance {
    [CmdletBinding()] param($ClassName,$Filter)
    if ($ClassName -ne 'Win32_Process' -or $Filter -cne "Name='pocahost-agent.exe'") { throw 'unexpected CIM query' }
    $fixture.enumerations++
    if ($fixture.denied) { throw 'fixture access denied' }
    $fixture.processes
}
function Start-Process { $fixture.sideEffects++; throw 'unexpected process launch' }
function Invoke-RestMethod { $fixture.sideEffects++; throw 'unexpected network request' }
function Get-Credential { $fixture.sideEffects++; throw 'unexpected credential prompt' }
function Proc($id,$line) { [pscustomobject]@{ProcessId=$id; CommandLine=$line} }
function Check([string]$label,[object[]]$list,[string]$wanted) {
    $fixture.processes=$list; $message=''
    try { & $launcher -Server 'https://fixture.invalid' -BinDir $bin | Out-Null }
    catch { $message=$_.Exception.Message }
    if ($message.Contains($marker)) { throw "Unsafe diagnostic: $label" }
    if (!$message.Contains($wanted)) { throw "Wrong diagnostic ($label): $message" }
    if ([IO.File]::ReadAllText($grant) -cne $sampleGrant -or [IO.File]::ReadAllText($device) -cne $sampleDevice -or
        (Test-Path -LiteralPath (Join-Path $state 'sunshine.conf')) -or $fixture.sideEffects) { throw "Unexpected state change: $label" }
    $fixture.cases++
}
try {
    $env:LOCALAPPDATA=$root
    [IO.Directory]::CreateDirectory($assets) | Out-Null; [IO.Directory]::CreateDirectory($state) | Out-Null
    foreach ($file in @((Join-Path $bin 'sunshine.exe'),(Join-Path $bin 'pocahost-agent.exe'),(Join-Path $assets 'apps.json'))) { [IO.File]::WriteAllText($file,'fixture') }
    [IO.File]::WriteAllText($grant,$sampleGrant); [IO.File]::WriteAllText($device,$sampleDevice)
    $other = Join-Path $root 'other profile'
    $badIdentity='enrolled on a different service' # allowed through both guards, then fails before touching the fixtures
    Check 'same state, whitespace/quotes' @((Proc 301 ('agent --token '+$marker+' --state "'+$state+'"'))) '301'
    Check 'same state, case/equals' @((Proc 302 ('agent -state="'+$state.ToUpperInvariant()+'"'))) '302'
    Check 'unreadable command line' @((Proc 303 $null)) '303'
    Check 'relative state is ambiguous' @((Proc 304 'agent --state .\state')) '304'
    Check 'two state arguments' @((Proc 305 ('agent --state "'+$other+'" --state "'+$state+'"'))) '305'
    Check 'account flag without parseable state' @((Proc 306 'agent --stream-cert test.pem')) '306'
    Check 'separate absolute state' @((Proc 307 ('agent --stream-cert test.pem --state "'+$other+'"'))) $badIdentity
    Check 'legacy default temp state' @((Proc 308 'agent --caps {}')) $badIdentity
    Check 'no agents' @() $badIdentity
    $fixture.denied=$true; try { Check 'cannot enumerate' @() 'Windows CIM' } finally { $fixture.denied=$false }
    $held=[IO.File]::Open($ownerLock,'OpenOrCreate','ReadWrite','None')
    try { Check 'standalone agent holds owner lock' @() '信令状态目录已由其他代理使用或不可访问' } finally { $held.Dispose() }
    $calls=$fixture.enumerations; $held=[IO.File]::Open($hostLock,'OpenOrCreate','ReadWrite','None')
    try { Check 'other launcher holds host lock' @() '账号被控启动器已运行' } finally { $held.Dispose() }
    if ($fixture.enumerations -ne $calls) { throw 'Busy launcher guard was not first' }
    Check 'locks available again' @() $badIdentity
    # The state DACL and existing grant/device still grant access only to this user and SYSTEM.
    $userSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    foreach ($file in @($state,$grant,$device)) {
        $entry = if ($file -eq $state) { [IO.DirectoryInfo]::new($file) } else { [IO.FileInfo]::new($file) }
        $security = if ($PSVersionTable.PSEdition -eq 'Core') { [IO.FileSystemAclExtensions]::GetAccessControl($entry,'Access') } else { $entry.GetAccessControl('Access') }
        $ids=@($security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value })
        if (($file -eq $state -and !$security.AreAccessRulesProtected) -or $ids -notcontains $userSid -or $ids -notcontains 'S-1-5-18' -or @($ids | Where-Object { $_ -notin @($userSid,'S-1-5-18') }).Count) { throw 'Fixture state was not private' }
    }
    Write-Output "$($fixture.cases) launcher ownership checks passed; existing grant/device untouched."
} finally {
    $env:LOCALAPPDATA=$oldLocal
    foreach ($file in @($grant,$device,$hostLock,$ownerLock,(Join-Path $bin 'sunshine.exe'),(Join-Path $bin 'pocahost-agent.exe'),(Join-Path $assets 'apps.json'))) { [IO.File]::Delete($file) }
    foreach ($dir in @($state,$app,$assets,$bin,$root)) { if ([IO.Directory]::Exists($dir)) { [IO.Directory]::Delete($dir) } }
}
