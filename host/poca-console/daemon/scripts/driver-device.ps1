#Requires -Version 5.1
<#
  poca-console virtual display driver enable/disable script (launched elevated through UAC).

  ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less .ps1 files with the system ANSI
  code page, so non-ASCII text here would break parsing on some locales.

  Only pnputil /enable-device or /disable-device on an existing ROOT-enumerated display device
  instance, then read the device state back and write a JSON result. It never uninstalls drivers,
  removes devices, reboots, or changes the display topology.
  -CheckOnly: read-only state check (no admin required).
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$StageDir,
  [Parameter(Mandatory = $true)][string]$ResultFile,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$script:logFile = Join-Path $StageDir 'device.log'
$script:action = ''
$script:instanceId = ''
$script:pnputil = Join-Path $env:SystemRoot 'System32\pnputil.exe'

function Write-Log([string]$message) {
  $line = (Get-Date -Format 'yyyy-MM-ddTHH:mm:ss.fffzzz') + ' ' + $message
  try { Add-Content -LiteralPath $script:logFile -Value $line -Encoding UTF8 } catch { }
}

function Get-LogTail([int]$count = 40) {
  if (-not (Test-Path -LiteralPath $script:logFile)) { return '' }
  try {
    return ((Get-Content -LiteralPath $script:logFile -Encoding UTF8 -ErrorAction Stop | Select-Object -Last $count) -join "`n")
  } catch {
    return ''
  }
}

function Write-Result([hashtable]$payload) {
  try {
    $payload.logFile = $script:logFile
    if (-not $payload.ContainsKey('logTail')) { $payload.logTail = Get-LogTail }
    [IO.File]::WriteAllText($ResultFile, ($payload | ConvertTo-Json -Depth 8 -Compress), (New-Object System.Text.UTF8Encoding($false)))
  } catch {
    try { [Console]::Error.Write('cannot write result file: ' + $_.Exception.Message) } catch { }
  }
}

function Fail([string]$code, [string]$message) {
  Write-Log ('STOP [' + $code + '] ' + $message)
  Write-Result @{ status = 'error'; action = [string]$script:action; instanceId = [string]$script:instanceId; error = @{ code = $code; message = $message } }
  exit 30
}

function Invoke-Logged([string]$exe, [string[]]$argv) {
  Write-Log ('run: ' + $exe + ' ' + ($argv -join ' '))
  $output = & $exe @argv 2>&1
  $code = $LASTEXITCODE
  foreach ($line in @($output)) { Write-Log ('  ' + [string]$line) }
  Write-Log ('exit code ' + $code)
  return $code
}

function Get-DeviceRow {
  param([string]$classGuid)
  $argv = @('/enum-devices', '/format', 'csv')
  if ($classGuid) { $argv = @('/enum-devices', '/class', $classGuid, '/format', 'csv') }
  $output = & $script:pnputil @argv 2>&1
  $code = $LASTEXITCODE
  if ($code -ne 0) { Fail 'device_query_failed' ('device enumeration failed (exit ' + $code + ')') }
  $csvText = (($output | ForEach-Object { [string]$_ }) -join "`n")
  $rows = @($csvText | ConvertFrom-Csv)
  $match = @($rows | Where-Object { [string]$_.InstanceId -eq [string]$script:instanceId })
  if ($match.Count -eq 0) { return $null }
  return $match[0]
}

function Get-StateOf([object]$row) {
  if ($null -eq $row) { return @{ status = 'missing'; enabled = $false; problemCode = 0 } }
  $status = [string]$row.Status
  $problem = 0
  if ($row.ProblemCode -ne $null -and [string]$row.ProblemCode -ne '') {
    [int]::TryParse([string]$row.ProblemCode, [ref]$problem) | Out-Null
  }
  $enabled = ($status -eq 'Started' -and $problem -eq 0)
  return @{ status = $status; enabled = $enabled; problemCode = $problem }
}

try {
  $root = [IO.Path]::GetFullPath($StageDir)
  $requestPath = Join-Path $root 'request.json'
  if (-not (Test-Path -LiteralPath $requestPath)) { Fail 'invalid_request' 'request.json is missing' }
  $request = Get-Content -LiteralPath $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $script:action = [string]$request.action
  $script:instanceId = [string]$request.instanceId
  $classGuid = [string]$request.classGuid
  if ($script:action -ne 'enable' -and $script:action -ne 'disable') {
    Fail 'invalid_action' ('unknown action: ' + $script:action)
  }
  if ($script:instanceId -notmatch '^ROOT\\[A-Za-z0-9_]+\\[A-Za-z0-9]+$') {
    Fail 'invalid_instance' ('instance id is not a root-enumerated device: ' + $script:instanceId)
  }
  Write-Log ('poca-console device action: ' + $script:action + ' ' + $script:instanceId + ' (CheckOnly=' + [string]$CheckOnly + ')')

  $before = Get-DeviceRow -classGuid $classGuid
  if ($null -eq $before) { Fail 'not_installed' 'target device instance not found' }
  $beforeState = Get-StateOf $before
  Write-Log ('state before: ' + $beforeState.status + ' (enabled=' + [string]$beforeState.enabled + ')')

  if ($CheckOnly) {
    Write-Result @{ status = 'checked'; action = $script:action; instanceId = $script:instanceId; deviceStatus = $beforeState.status; enabled = $beforeState.enabled; message = 'read-only state check; no change was made' }
    exit 0
  }

  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail 'elevation_required' 'administrator privileges are required'
  }

  $wantEnabled = ($script:action -eq 'enable')
  if ($beforeState.enabled -eq $wantEnabled) {
    Write-Result @{ status = 'ok'; action = $script:action; instanceId = $script:instanceId; deviceStatus = $beforeState.status; enabled = $beforeState.enabled; changed = $false; message = 'device already in requested state' }
    exit 0
  }

  $verb = if ($wantEnabled) { '/enable-device' } else { '/disable-device' }
  $code = Invoke-Logged $script:pnputil @($verb, $script:instanceId)
  if ($code -ne 0) {
    Write-Log ('pnputil ' + $verb + ' exit ' + $code + '; trying PowerShell PnP fallback')
    try {
      if ($wantEnabled) {
        Enable-PnpDevice -InstanceId $script:instanceId -Confirm:$false -ErrorAction Stop
      } else {
        Disable-PnpDevice -InstanceId $script:instanceId -Confirm:$false -ErrorAction Stop
      }
      $code = 0
      Write-Log 'PowerShell PnP fallback succeeded'
    } catch {
      Write-Log ('PowerShell PnP fallback failed: ' + $_.Exception.Message)
    }
  }

  $deadline = (Get-Date).AddSeconds(30)
  $after = $null
  $afterState = $null
  do {
    Start-Sleep -Milliseconds 800
    $after = Get-DeviceRow -classGuid $classGuid
    $afterState = Get-StateOf $after
    if ($null -ne $after -and $afterState.enabled -eq $wantEnabled) { break }
  } while ((Get-Date) -lt $deadline)

  if ($null -eq $after) {
    Fail 'device_change_failed' ('device ' + $script:instanceId + ' disappeared after the action')
  }
  if ($afterState.enabled -ne $wantEnabled) {
    Fail 'device_change_failed' ('device state did not reach the requested value (now ' + $afterState.status + ', exit ' + $code + ')')
  }

  Write-Log ('state after: ' + $afterState.status + ' (enabled=' + [string]$afterState.enabled + ')')
  Write-Result @{
    status = 'ok'
    action = $script:action
    instanceId = $script:instanceId
    deviceStatus = $afterState.status
    enabled = $afterState.enabled
    changed = $true
    exitCode = $code
    message = if ($wantEnabled) { 'virtual display driver enabled' } else { 'virtual display driver disabled' }
  }
  exit 0
} catch {
  Fail 'device_change_failed' ($_.Exception.Message)
}
