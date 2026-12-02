#Requires -Version 7
<#
.SYNOPSIS
给已构建的 Android APK 做 zipalign + apksigner 签名，并校验签名。

.DESCRIPTION
CI 与本地共用同一套逻辑：密码只经环境变量传给 apksigner（`--ks-pass env:...`），
不出现在命令行参数、日志或仓库里。默认从 ANDROID_HOME/ANDROID_SDK_ROOT 里找 build-tools。

.PARAMETER Apk
待签名的 APK（通常是 `:app:assembleNonRootRelease` 产出的未签名 APK）。

.PARAMETER Keystore
PKCS12/JKS 密钥库路径；默认取环境变量 ANDROID_KEYSTORE。

.PARAMETER Alias
密钥别名；默认取 ANDROID_KEY_ALIAS，再退回 pocaremote。

.PARAMETER StorePassEnv / KeyPassEnv
保存密钥库口令/私钥口令的环境变量名；默认 ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_PASSWORD。

.PARAMETER Out
输出路径；默认与输入同目录、文件名追加 `-signed`。

.EXAMPLE
$env:ANDROID_KEYSTORE = "$env:LOCALAPPDATA\PocaRemote\keys\pocaremote-release.p12"
$env:ANDROID_KEYSTORE_PASSWORD = '...'
$env:ANDROID_KEY_PASSWORD = '...'
pwsh tools\sign-android-apk.ps1 -Apk app\build\outputs\apk\nonRootRelease\app.apk
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Apk,
    [string]$Keystore = $env:ANDROID_KEYSTORE,
    [string]$Alias = $(if ($env:ANDROID_KEY_ALIAS) { $env:ANDROID_KEY_ALIAS } else { 'pocaremote' }),
    [string]$StorePassEnv = 'ANDROID_KEYSTORE_PASSWORD',
    [string]$KeyPassEnv = 'ANDROID_KEY_PASSWORD',
    [string]$Out,
    [string]$BuildTools,
    [switch]$NoAlign
)
$ErrorActionPreference = 'Stop'

$apkPath = [IO.Path]::GetFullPath($Apk)
if (-not (Test-Path -LiteralPath $apkPath)) { throw "找不到 APK：$apkPath" }
if (-not $Keystore) { throw '缺少密钥库：用 -Keystore 或设置 ANDROID_KEYSTORE' }
$Keystore = [IO.Path]::GetFullPath($Keystore)
if (-not (Test-Path -LiteralPath $Keystore)) { throw "找不到密钥库：$Keystore" }
foreach ($name in @($StorePassEnv, $KeyPassEnv)) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ([string]::IsNullOrEmpty($value)) { throw "缺少口令环境变量：$name" }
}

function Resolve-BuildTool([string]$Name) {
    if ($BuildTools) {
        foreach ($file in @($Name, "$Name.exe", "$Name.bat")) {
            $candidate = Join-Path $BuildTools $file
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
        throw "在 -BuildTools 下找不到 $Name：$BuildTools"
    }
    $roots = @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT)
    if ($env:LOCALAPPDATA) { $roots += (Join-Path $env:LOCALAPPDATA 'Android\Sdk') }
    foreach ($root in $roots) {
        if (-not $root) { continue }
        $dir = Join-Path $root 'build-tools'
        if (-not (Test-Path -LiteralPath $dir)) { continue }
        $newest = Get-ChildItem -LiteralPath $dir -Directory |
            Where-Object { $_.Name -match '^\d+(\.\d+)*' } |
            Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } -Descending |
            Select-Object -First 1
        if (-not $newest) { continue }
        foreach ($file in @($Name, "$Name.bat", "$Name.exe")) {
            $candidate = Join-Path $newest.FullName $file
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    }
    $fromPath = Get-Command $Name -ErrorAction SilentlyContinue
    if ($fromPath) { return $fromPath.Source }
    throw "找不到 $Name：请设置 ANDROID_HOME 或用 -BuildTools 指定 build-tools 目录"
}

$apksigner = Resolve-BuildTool 'apksigner'
$zipalign = if ($NoAlign) { $null } else { Resolve-BuildTool 'zipalign' }

if (-not $Out) {
    $dir = Split-Path -Parent $apkPath
    $leaf = [IO.Path]::GetFileNameWithoutExtension($apkPath)
    $Out = Join-Path $dir "$leaf-signed.apk"
}
$Out = [IO.Path]::GetFullPath($Out)
$outDir = Split-Path -Parent $Out
if (-not (Test-Path -LiteralPath $outDir)) { [IO.Directory]::CreateDirectory($outDir) | Out-Null }

$aligned = $apkPath
$temp = $null
if ($zipalign) {
    $temp = Join-Path ([IO.Path]::GetTempPath()) ("poca-zip-" + [guid]::NewGuid().ToString('N') + ".apk")
    & $zipalign -p -f 4 $apkPath $temp
    if ($LASTEXITCODE -ne 0) { throw "zipalign 失败（exit $LASTEXITCODE）" }
    $aligned = $temp
}

try {
    & $apksigner sign `
        --ks $Keystore `
        --ks-key-alias $Alias `
        --ks-pass "env:$StorePassEnv" `
        --key-pass "env:$KeyPassEnv" `
        --v1-signing-enabled true `
        --v2-signing-enabled true `
        --v3-signing-enabled true `
        --out $Out `
        $aligned
    if ($LASTEXITCODE -ne 0) { throw "apksigner sign 失败（exit $LASTEXITCODE）" }
} finally {
    if ($temp -and (Test-Path -LiteralPath $temp)) { Remove-Item -LiteralPath $temp -Force }
}

& $apksigner verify --verbose --print-certs $Out
if ($LASTEXITCODE -ne 0) { throw "签名校验失败（exit $LASTEXITCODE）" }
Write-Host "已签名：$Out" -ForegroundColor Green
