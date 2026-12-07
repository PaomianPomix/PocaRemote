#Requires -Version 5.1
<#
  poca-console virtual display driver installer (launched elevated through UAC by the daemon).

  ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less .ps1 files with the system ANSI
  code page, so non-ASCII text here would break parsing on some locales.

  Only four things:
    1. verify the staged driver package and nefcon (SHA-256 + Authenticode signer thumbprint
       from driver-manifest.json);
    2. import the catalog signer certificate into LocalMachine\TrustedPublisher (only when the
       signature is not trusted yet; missing CA certificates are imported into LocalMachine\CA);
    3. install one ROOT\MttVDD indirect display device with nefcon;
    4. read the device back and write a JSON result.

  It never uninstalls drivers, removes devices, changes Secure Boot/test signing/GPO, reboots,
  or modifies the display topology.
  -CheckOnly: only step 1 (no admin required), used for engineering checks/troubleshooting.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$StageDir,
  [Parameter(Mandatory = $true)][string]$ResultFile,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$script:logFile = Join-Path $StageDir 'install.log'
$script:warnings = New-Object System.Collections.ArrayList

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
    if ($script:warnings.Count -gt 0) { $payload.warnings = @($script:warnings) }
    $json = $payload | ConvertTo-Json -Depth 8 -Compress
    [IO.File]::WriteAllText($ResultFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  } catch {
    try { [Console]::Error.Write('cannot write result file: ' + $_.Exception.Message) } catch { }
  }
}

function Fail([string]$code, [string]$message) {
  Write-Log ('STOP [' + $code + '] ' + $message)
  Write-Result @{ status = 'error'; action = 'install'; error = @{ code = $code; message = $message } }
  exit 30
}

function Get-StageChildPath([string]$relativeOrAbsolute) {
  if ([string]::IsNullOrWhiteSpace($relativeOrAbsolute)) { Fail 'invalid_request' 'empty staging path' }
  $root = [IO.Path]::GetFullPath($StageDir)
  $full = [IO.Path]::GetFullPath([string]$relativeOrAbsolute)
  $prefix = $root.TrimEnd('\') + '\'
  if (-not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    Fail 'invalid_request' ('path outside staging directory: ' + $full)
  }
  return $full
}

function Test-FileHash([string]$file, [string]$expected, [string]$label) {
  if (-not (Test-Path -LiteralPath $file)) { Fail 'package_invalid' ($label + ' is missing') }
  $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected.ToLowerInvariant()) {
    Fail 'package_invalid' ($label + ' SHA-256 mismatch (actual ' + $actual + ')')
  }
  Write-Log ($label + ' SHA-256 OK')
}

function Assert-Signature([string]$file, [string]$expectedThumbprint, [string]$expectedSubject, [string]$label) {
  $sig = Get-AuthenticodeSignature -LiteralPath $file
  if ($null -eq $sig.SignerCertificate) { Fail 'signature_missing' ($label + ' has no signer certificate') }
  if ($sig.Status -eq 'HashMismatch' -or $sig.Status -eq 'NotSigned') {
    Fail 'signature_invalid' ($label + ' signature status is ' + $sig.Status)
  }
  if ([string]$sig.SignerCertificate.Thumbprint -ne $expectedThumbprint) {
    Fail 'signature_unexpected' ($label + ' signer thumbprint mismatch: ' + $sig.SignerCertificate.Thumbprint)
  }
  if ($expectedSubject -and -not ([string]$sig.SignerCertificate.Subject).StartsWith($expectedSubject, [StringComparison]::OrdinalIgnoreCase)) {
    Fail 'signature_unexpected' ($label + ' signer subject mismatch: ' + $sig.SignerCertificate.Subject)
  }
  Write-Log ($label + ' signature OK (status=' + $sig.Status + ', thumbprint=' + $sig.SignerCertificate.Thumbprint + ')')
  return $sig
}

function Invoke-Logged([string]$exe, [string[]]$argv) {
  Write-Log ('run: ' + $exe + ' ' + ($argv -join ' '))
  $output = & $exe @argv 2>&1
  $code = $LASTEXITCODE
  foreach ($line in @($output)) { Write-Log ('  ' + [string]$line) }
  Write-Log ('exit code ' + $code)
  return $code
}

function Test-MttVddDevice {
  # Read-only existence check for Root\MttVDD; returns nefcon exit code (0 = found).
  $output = & $script:nefconExe --find-hwid --hardware-id $script:hardwareId 2>&1
  $code = $LASTEXITCODE
  foreach ($line in @($output)) { Write-Log ('  find-hwid: ' + [string]$line) }
  return $code
}

try {
  Write-Log ('poca-console MttVDD installer start (CheckOnly=' + [string]$CheckOnly + ')')
  $root = [IO.Path]::GetFullPath($StageDir)
  $requestPath = Join-Path $root 'request.json'
  $manifestPath = Join-Path $root 'driver-manifest.json'
  if (-not (Test-Path -LiteralPath $requestPath)) { Fail 'invalid_request' 'request.json is missing' }
  if (-not (Test-Path -LiteralPath $manifestPath)) { Fail 'invalid_request' 'driver-manifest.json is missing' }
  $request = Get-Content -LiteralPath $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

  $arch = [string]$request.arch
  $device = $manifest.device
  $asset = $manifest.assets.$arch
  $tool = $manifest.tool
  if (-not $asset) { Fail 'unsupported_platform' ('driver manifest has no architecture: ' + $arch) }
  if (-not $device -or -not $device.hardwareId -or -not $device.classGuid) {
    Fail 'invalid_request' 'driver manifest has no device definition'
  }

  $script:hardwareId = [string]$device.hardwareId
  $script:nefconExe = Get-StageChildPath ([string]$request.nefconExe)
  $packageRoot = Get-StageChildPath ([string]$request.packageRoot)
  $infPath = Get-StageChildPath ([string]$request.infPath)
  if (-not (Test-Path -LiteralPath $infPath)) { Fail 'package_invalid' 'MttVDD.inf is missing' }

  # Step 1: hashes and signatures.
  Write-Log 'verifying driver package hashes and signers'
  foreach ($name in @($asset.files.hashes.PSObject.Properties.Name)) {
    $file = Join-Path $packageRoot $name
    Test-FileHash $file ([string]$asset.files.hashes.$name) $name
  }
  $dllSignature = Assert-Signature (Join-Path $packageRoot ([string]$asset.files.dll)) ([string]$asset.signer.thumbprint) ([string]$asset.signer.subject) ([string]$asset.files.dll)
  $catSignature = Assert-Signature (Join-Path $packageRoot ([string]$asset.files.cat)) ([string]$asset.signer.thumbprint) ([string]$asset.signer.subject) ([string]$asset.files.cat)

  if (-not (Test-Path -LiteralPath $script:nefconExe)) { Fail 'package_invalid' 'nefconc.exe is missing' }
  $toolExe = $tool.exe.$arch
  if (-not $toolExe) { Fail 'unsupported_platform' ('driver manifest has no nefcon for ' + $arch) }
  Test-FileHash $script:nefconExe ([string]$toolExe.sha256) 'nefconc.exe'
  Assert-Signature $script:nefconExe ([string]$tool.signer.thumbprint) ([string]$tool.signer.subject) 'nefconc.exe' | Out-Null

  Write-Result @{ status = 'checked'; action = 'check'; arch = $arch; driverSignature = [string]$dllSignature.Status; catalogSignature = [string]$catSignature.Status; message = 'driver package and installer tool verified; no system change was made' }
  if ($CheckOnly) {
    Write-Log 'CheckOnly: verification passed, exiting without changes'
    exit 0
  }

  # Step 2: administrator rights.
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail 'elevation_required' 'administrator privileges are required'
  }
  Write-Log 'administrator confirmed; no Secure Boot, test signing or GPO change; no reboot'

  # Step 3: refuse duplicate installation.
  $existing = Test-MttVddDevice
  if ($existing -eq 0) {
    Fail 'already_installed' ('a ' + $script:hardwareId + ' device already exists; duplicate installation refused')
  }

  # Step 4: trust the SignPath catalog certificate when the signature is not trusted yet.
  $certImported = $false
  $trustedPublisher = New-Object System.Security.Cryptography.X509Certificates.X509Store('TrustedPublisher', 'LocalMachine')
  $caStore = New-Object System.Security.Cryptography.X509Certificates.X509Store('CA', 'LocalMachine')
  $rootStore = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root', 'LocalMachine')
  $trustedPublisher.Open('ReadWrite')
  try {
    if ($dllSignature.Status -ne 'Valid' -or $catSignature.Status -ne 'Valid') {
      Write-Log ('driver signature status is ' + $dllSignature.Status + '; importing catalog certificates into LocalMachine\TrustedPublisher')
      $catPath = Join-Path $packageRoot ([string]$asset.files.cat)
      $certificates = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2Collection
      $certificates.Import($catPath)
      $caStore.Open('ReadWrite')
      $rootStore.Open('ReadWrite')
      try {
        foreach ($cert in $certificates) {
          $isSigner = ([string]$cert.Thumbprint -eq [string]$asset.signer.thumbprint)
          if ($isSigner) {
            $present = @($trustedPublisher.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint })
            if ($present.Count -eq 0) { $trustedPublisher.Add($cert); $certImported = $true }
            continue
          }
          $selfSigned = ([string]$cert.Subject -eq [string]$cert.Issuer)
          if ($selfSigned) {
            $inRoot = @($rootStore.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint })
            if ($inRoot.Count -eq 0) { $rootStore.Add($cert); Write-Log ('imported root certificate ' + $cert.Thumbprint) }
          } else {
            $inCa = @($caStore.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint })
            if ($inCa.Count -eq 0) { $caStore.Add($cert); Write-Log ('imported intermediate certificate ' + $cert.Thumbprint) }
          }
        }
      } finally {
        $caStore.Close()
        $rootStore.Close()
      }
      $dllSignature = Get-AuthenticodeSignature -LiteralPath (Join-Path $packageRoot ([string]$asset.files.dll))
      $catSignature = Get-AuthenticodeSignature -LiteralPath $catPath
      if ($dllSignature.Status -ne 'Valid' -or $catSignature.Status -ne 'Valid') {
        Fail 'signature_untrusted' ('signature still untrusted after certificate import (dll=' + $dllSignature.Status + ', cat=' + $catSignature.Status + ')')
      }
    } else {
      Write-Log 'driver signature already trusted; no certificate import needed'
    }
  } finally {
    $trustedPublisher.Close()
  }

  # Step 5: create and install one ROOT\MttVDD device with nefcon.
  Write-Log 'starting nefcon install (create ROOT\MttVDD, no reboot)'
  $installCode = Invoke-Logged $script:nefconExe @('install', $infPath, $script:hardwareId)
  if ($installCode -ne 0) {
    Write-Log ('nefcon install returned ' + $installCode + '; waiting for device enumeration anyway (a reboot may be requested)')
  }

  $found = $false
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    if ((Test-MttVddDevice) -eq 0) { $found = $true; break }
  }
  if (-not $found) {
    Fail 'install_failed' ('nefcon install exit ' + $installCode + '; device ' + $script:hardwareId + ' not found within 60s')
  }

  Start-Sleep -Seconds 2
  Write-Log 'device enumerated; installer done (no display topology or reboot operation)'
  Write-Result @{
    status = 'ok'
    action = 'install'
    arch = $arch
    exitCode = $installCode
    deviceFound = $true
    certImported = $certImported
    driverSignature = [string]$dllSignature.Status
    catalogSignature = [string]$catSignature.Status
    message = 'driver installed'
  }
  exit 0
} catch {
  Fail 'install_failed' ($_.Exception.Message)
}
