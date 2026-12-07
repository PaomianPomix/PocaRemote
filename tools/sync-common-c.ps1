# 把 common/moonlight-common-c 的客户端协议改动同步到 Android 仓库内 vendored 副本。
#
# Android 构建使用 client-android/moonlight-android/app/src/main/jni/moonlight-core/moonlight-common-c
# 下的副本（该目录被 Android 补丁链视为本地内容，不进入补丁）。common/ 仓库的改动必须同步过去，
# Android 端才能用到新的 Limelight.h / ControlStream.c 接口。
#
# 用法：
#   .\tools\sync-common-c.ps1                # 同步 0031 补丁涉及的文件（幂等，只复制有差异的文件）
#   .\tools\sync-common-c.ps1 -CheckOnly     # 只检查差异，不写文件；有差异时退出码 1
#   .\tools\sync-common-c.ps1 -All           # 同步 common/moonlight-common-c/src 下所有文件
#   .\tools\sync-common-c.ps1 -Files src\ControlStream.c,src\Limelight.h
#   .\tools\sync-common-c.ps1 -TargetRoot <仓库>\client-android\...\moonlight-common-c
#
# 退出码：0 = 已同步/无差异；1 = CheckOnly 发现差异，或复制/校验失败。
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$All,
    [string[]]$Files = @(),
    [string]$TargetRoot = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$sourceRoot = Join-Path $repoRoot 'common\moonlight-common-c'
if (!$TargetRoot) {
    $TargetRoot = Join-Path $repoRoot 'client-android\moonlight-android\app\src\main\jni\moonlight-core\moonlight-common-c'
}

# poca-patches/0031-common-live-video-params.patch 涉及的文件。
$patchFiles = @(
    'src/Limelight.h',
    'src/Limelight-internal.h',
    'src/ControlStream.c',
    'src/FakeCallbacks.c'
)

if (!(Test-Path $sourceRoot)) {
    throw "找不到 common 库源码目录：$sourceRoot"
}
if (!(Test-Path $TargetRoot)) {
    throw "找不到 Android vendored 副本目录：$TargetRoot"
}

function Get-RelativeFiles {
    if ($Files.Count -gt 0) {
        return $Files
    }
    if ($All) {
        $root = Join-Path $sourceRoot 'src'
        return Get-ChildItem -Path $root -Recurse -File | ForEach-Object {
            $_.FullName.Substring($sourceRoot.Length + 1) -replace '\\', '/'
        }
    }
    return $patchFiles
}

function Get-FileHashHex([string]$Path) {
    return (Get-FileHash -Path $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Assert-WithinSource([string]$relative) {
    $normalized = $relative -replace '\\', '/'
    if ($normalized.StartsWith('/') -or $normalized.Contains('..')) {
        throw "拒绝同步可疑路径：$relative"
    }
    $full = [IO.Path]::GetFullPath((Join-Path $sourceRoot $normalized))
    $prefix = [IO.Path]::GetFullPath($sourceRoot) + [IO.Path]::DirectorySeparatorChar
    if (!$full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝同步 src 之外的路径：$relative"
    }
    return $normalized
}

$changed = @()
$missing = @()
$identical = 0

foreach ($relative in Get-RelativeFiles) {
    $normalized = Assert-WithinSource $relative
    $sourcePath = Join-Path $sourceRoot $normalized
    $targetPath = Join-Path $TargetRoot $normalized

    if (!(Test-Path $sourcePath)) {
        throw "源码文件不存在：$sourcePath"
    }
    if (!(Test-Path $targetPath)) {
        $missing += $normalized
        continue
    }

    if ((Get-FileHashHex $sourcePath) -eq (Get-FileHashHex $targetPath)) {
        $identical++
        continue
    }
    $changed += $normalized
}

Write-Host "common 源码：$sourceRoot"
Write-Host "Android 副本：$TargetRoot"
Write-Host ("相同 {0} · 有差异 {1} · 目标缺失 {2}" -f $identical, $changed.Count, $missing.Count)
if ($changed.Count) {
    $changed | ForEach-Object { Write-Host "  DIFF $_" }
}
if ($missing.Count) {
    $missing | ForEach-Object { Write-Host "  MISSING $_" }
}

if ($CheckOnly) {
    if ($changed.Count -or $missing.Count) {
        Write-Host 'CheckOnly：发现差异；未写入任何文件。'
        exit 1
    }
    Write-Host 'CheckOnly：Android vendored 副本与 common 源码一致。'
    exit 0
}

if ($missing.Count) {
    throw '目标目录缺少文件；请先确认 Android 树布局（本脚本不创建新文件）。'
}

foreach ($normalized in $changed) {
    $sourcePath = Join-Path $sourceRoot $normalized
    $targetPath = Join-Path $TargetRoot $normalized
    Copy-Item -Path $sourcePath -Destination $targetPath -Force

    $sourceHash = Get-FileHashHex $sourcePath
    $targetHash = Get-FileHashHex $targetPath
    if ($sourceHash -ne $targetHash) {
        throw "复制后校验失败：$normalized"
    }
}

if ($changed.Count -eq 0) {
    Write-Host '已是最新：无需同步。'
} else {
    Write-Host ("已同步 {0} 个文件。" -f $changed.Count)
}
exit 0
