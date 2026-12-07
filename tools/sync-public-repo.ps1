#Requires -Version 7
<#
.SYNOPSIS
把本仓库「会被发布出去的集合」同步到对外仓库目录。

.DESCRIPTION
发布集合 = `git ls-files --cached --others --exclude-standard`，也就是被跟踪的文件 + 未被
.gitignore 排除的新文件。内部材料、构建产物与第三方二进制天然不在集合里，所以同步不会把
它们带出去。

脚本只做文件同步与提交，不推远端；推送由维护者确认后执行（`git -C <目标> push`）。
提交身份默认用项目中性身份，避免把个人邮箱写进公开历史。

.EXAMPLE
pwsh tools\sync-public-repo.ps1 -Target D:\PocaRemote-release
pwsh tools\sync-public-repo.ps1 -Target D:\PocaRemote-release -DryRun
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Target,
    [string]$Message = '',
    [string]$Name = 'PocaRemote Maintainers',
    [string]$Email = 'maintainers@pocaremote.example',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$source = Split-Path -Parent $PSScriptRoot
$Target = [IO.Path]::GetFullPath($Target)
if (-not (Test-Path -LiteralPath (Join-Path $Target '.git'))) { throw "目标不是 git 仓库：$Target" }
if (-not (Test-Path -LiteralPath (Join-Path $source '.git'))) { throw "源仓库不是 git 仓库：$source" }

function Invoke-Git {
    param([string]$Repo, [string[]]$Arguments)
    $output = & git -C $Repo @Arguments 2>&1
    return @{ code = $LASTEXITCODE; output = @($output | ForEach-Object { "$_" }) }
}

$dirty = (Invoke-Git $source @('status', '--porcelain')).output
if ($dirty.Count) {
    Write-Warning ("源仓库有未提交改动（{0} 项）：同步的是工作树内容，视同把这些改动一起发布。" -f $dirty.Count)
}

$publish = @((Invoke-Git $source @('ls-files', '--cached', '--others', '--exclude-standard')).output |
    Sort-Object -Unique | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $source $_)) })
if (-not $publish.Count) { throw '发布集合为空，检查是否在正确的仓库根目录运行' }

Write-Host ("同步 {0} 个文件 → {1}" -f $publish.Count, $Target) -ForegroundColor Cyan

$removed = @()
$trackedTarget = @((Invoke-Git $Target @('ls-files')).output | Where-Object { $_ })
foreach ($relative in $trackedTarget) {
    if ($publish -notcontains $relative) { $removed += $relative }
}

if ($DryRun) {
    Write-Host ("将写入 {0} 个文件，删除 {1} 个已不存在于发布集合的文件" -f $publish.Count, $removed.Count)
    foreach ($relative in ($removed | Select-Object -First 20)) { Write-Host "  - $relative" }
    return
}

# 1) 删除目标仓库里已从发布集合消失的文件（例如改名/删除）。
foreach ($relative in $removed) {
    Remove-Item -LiteralPath (Join-Path $Target $relative) -Force -ErrorAction SilentlyContinue
    $parent = Split-Path -Parent (Join-Path $Target $relative)
    while ($parent -and $parent.Length -gt $Target.Length) {
        if (-not (Get-ChildItem -LiteralPath $parent -Force | Select-Object -First 1)) { Remove-Item -LiteralPath $parent -Force } else { break }
        $parent = Split-Path -Parent $parent
    }
}

# 2) 逐个复制（保留目录结构，不做行尾转换：源仓库已统一 LF）。
foreach ($relative in $publish) {
    $from = Join-Path $source $relative
    $to = Join-Path $Target $relative
    $dir = Split-Path -Parent $to
    if (-not (Test-Path -LiteralPath $dir)) { [IO.Directory]::CreateDirectory($dir) | Out-Null }
    if ((Test-Path -LiteralPath $to) -and (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash -eq
        (Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash) { continue }
    Copy-Item -LiteralPath $from -Destination $to -Force
}

# 3) 提交（中性身份；没有变化就不提交）。
$status = (Invoke-Git $Target @('status', '--porcelain')).output
if (-not $status.Count) {
    Write-Host '对外仓库已是最新，无改动。' -ForegroundColor Green
    return
}
if (-not $Message) {
    $version = (Get-Content -LiteralPath (Join-Path $source 'VERSION') -Raw).Trim()
    $Message = "sync: $version"
}
$add = Invoke-Git $Target @('add', '-A')
if ($add.code -ne 0) { throw ("git add 失败：`n" + ($add.output -join "`n")) }
$commit = Invoke-Git $Target @('-c', "user.name=$Name", '-c', "user.email=$Email", 'commit', '-m', $Message)
if ($commit.code -ne 0) { throw ("git commit 失败：`n" + ($commit.output -join "`n")) }
$commit.output | ForEach-Object { Write-Host "  $_" }

Write-Host ("完成：{0} 个文件已同步并提交；检查无误后推送。" -f $publish.Count) -ForegroundColor Green
