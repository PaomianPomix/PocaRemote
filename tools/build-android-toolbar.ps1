[CmdletBinding()]
param(
    [string]$JavaHome = $env:JAVA_HOME,
    [string]$SdkRoot,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
$project = Join-Path $root 'client-android\moonlight-android'
if (!$JavaHome) { $JavaHome = Join-Path $env:ProgramFiles 'Java\jdk-21' }
if (!$SdkRoot) {
    $SdkRoot = Join-Path $root 'tools\android-sdk'
    if (!(Test-Path -LiteralPath $SdkRoot) -and $env:ANDROID_HOME) { $SdkRoot = $env:ANDROID_HOME }
}
$signer = Join-Path $SdkRoot 'build-tools\37.0.0\apksigner.bat'
if (!(Test-Path -LiteralPath (Join-Path $JavaHome 'bin\javac.exe')) -or !(Test-Path -LiteralPath $signer)) {
    throw 'Provide JDK 21 and the project Android SDK (build-tools 37.0.0).'
}
function Get-SignerDigest([string]$Path) {
    $lines = & $signer verify --verbose --print-certs $Path
    if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed: $Path" }
    $digests = @($lines | ForEach-Object {
        if ($_ -match '^(?:V\d+ Signer|Signer #\d+):? certificate SHA-256 digest:\s*([0-9a-f]{64})\s*$') { $Matches[1].ToLowerInvariant() }
    } | Select-Object -Unique)
    if ($digests.Count -ne 1) { throw "Expected one APK signer: $Path" }
    $digests[0]
}
$oldJava = $env:JAVA_HOME; $oldAndroid = $env:ANDROID_HOME
Push-Location -LiteralPath $project
try {
    $env:JAVA_HOME = $JavaHome; $env:ANDROID_HOME = $SdkRoot
    $flags = @('--console=plain'); if ($Offline) { $flags += '--offline' }
    # Gradle 的 javac 提示写在 stderr；Windows PowerShell 在 $ErrorActionPreference='Stop'
    # 下会把原生命令的 stderr 当成终止错误。这里临时放宽、合并捕获后再按退出码判定，
    # 避免把「有提示但构建成功」误判成失败。
    $savedPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $buildLog = & .\gradlew.bat @flags :app:testNonRootDebugUnitTest :app:assembleNonRootDebug 2>&1
        $buildExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $savedPreference
    }
    $buildLog | ForEach-Object { Write-Host $_ }
    if ($buildExit -ne 0) { throw 'Android tests or assembly failed; no APK was published.' }
    $out = Join-Path $project 'app\build\outputs\apk\nonRoot\debug'
    $metadata = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $out 'output-metadata.json') | ConvertFrom-Json
    $element = @($metadata.elements)
    $p2p = $element.Count -eq 1 -and $element[0].versionName -like '*-poca.p2p.*' -and $element[0].versionCode -ge 327
    if ($metadata.applicationId -cne 'io.pocaremote.android.debug' -or $element.Count -ne 1 -or
        (!$p2p -and $element[0].versionName -notlike '*-poca.toolbar.*') -or $element[0].versionCode -le 318 -or
        $element[0].outputFile -cne 'app-nonRoot-debug.apk') { throw 'Not the expected account-toolbar debug APK.' }
    $apk = Join-Path $out 'app-nonRoot-debug.apk'; $digest = Get-SignerDigest $apk
    $baseline = Join-Path $root 'dist\m1\PocaRemote-Android-M1-debug.apk'
    if ((Test-Path -LiteralPath $baseline) -and (Get-SignerDigest $baseline) -cne $digest) {
        throw 'Candidate has a different signer from the installed-test baseline. No APK was published.'
    }
    if ($p2p) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead($apk)
        try { foreach ($abi in @('arm64-v8a','armeabi-v7a','x86','x86_64')) {
            if (!$zip.GetEntry("lib/$abi/libpocadirect.so")) { throw "Missing P2P library: $abi" }
        } } finally { $zip.Dispose() }
    }
    $kind = if ($p2p) { 'P2P' } else { 'Toolbar' }
    $folder = if ($p2p) { 'dist\p2p-preview' } else { 'dist\toolbar-preview' }
    $dest = Join-Path $root $folder; [void][IO.Directory]::CreateDirectory($dest)
    $name = "PocaRemote-Android-$kind-$($element[0].versionCode)-debug.apk"
    $pattern = "PocaRemote-Android-$kind-*-debug.apk"
    foreach ($previous in (Get-ChildItem -LiteralPath $dest -File -Filter $pattern)) {
        if ((Get-SignerDigest $previous.FullName) -cne $digest) { throw "Signer differs from $($previous.Name); no APK was published." }
    }
    $target = Join-Path $dest $name; Copy-Item -LiteralPath $apk -Destination $target -Force
    $sums = @(Get-ChildItem -LiteralPath $dest -File -Filter $pattern | Sort-Object Name | ForEach-Object {
        $fileHash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        "$fileHash  $($_.Name)"
    })
    [IO.File]::WriteAllText((Join-Path $dest $(if ($p2p) { 'Android-SHA256SUMS.txt' } else { 'SHA256SUMS.txt' })), (($sums -join "`n") + "`n"), [Text.Encoding]::ASCII)
    $hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
    "Verified $($element[0].versionName) ($($element[0].versionCode)); signer $digest"
    "SHA-256 $hash  $target"
} finally {
    Pop-Location
    $env:JAVA_HOME = $oldJava; $env:ANDROID_HOME = $oldAndroid
}
