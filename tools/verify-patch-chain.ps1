# 校验 poca-patches 补丁链：从基线重放补丁，与当前工作树逐文件比较（换行归一后的 SHA-256）。
# 用法：
#   .\tools\verify-patch-chain.ps1            # 校验 Android、Sunshine 与 common 三条链
#   .\tools\verify-patch-chain.ps1 -Chain android
#   .\tools\verify-patch-chain.ps1 -Chain sunshine
#   .\tools\verify-patch-chain.ps1 -Chain common
# 退出码 0 = 全部一致；1 = 有补丁应用失败或文件不一致。
[CmdletBinding()]
param(
    [ValidateSet('all', 'android', 'sunshine', 'common')]
    [string]$Chain = 'all',
    [string]$WorkDir = ''
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
if (!$WorkDir) { $WorkDir = Join-Path $repoRoot '.work\patch-chain-verify' }
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

# Windows PowerShell 会把原生命令的 stderr 当终止错误；统一走这个包装，按退出码判定。
function Invoke-Git {
    param([string[]]$Arguments, [string]$Cwd)
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($Cwd) { $output = & git -C $Cwd @Arguments 2>&1 } else { $output = & git @Arguments 2>&1 }
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $saved
    }
    return @{ code = $code; output = ($output | Out-String) }
}

$TEXT_EXT = @('.java', '.kt', '.xml', '.gradle', '.properties', '.md', '.txt', '.pro', '.json', '.kts',
    '.c', '.h', '.cpp', '.hpp', '.cmake', '.sh', '.yml', '.yaml', '.mk', '.py', '.in', '.conf',
    '.ps1', '.rc', '.objc', '.mm', '.toml', '.cfg', '.gitignore', '.gitmodules')

function ConvertTo-Lf([string]$Dir) {
    Get-ChildItem -Path $Dir -Recurse -File -Force | ForEach-Object {
        $ext = $_.Extension.ToLowerInvariant()
        if ($_.Name -eq '.gitignore' -or $_.Name -eq '.gitmodules' -or $TEXT_EXT -contains $ext) {
            $bytes = [IO.File]::ReadAllBytes($_.FullName)
            if ($bytes -contains 13) {
                $ms = New-Object IO.MemoryStream
                for ($i = 0; $i -lt $bytes.Length; $i++) {
                    if ($i + 1 -lt $bytes.Length -and $bytes[$i] -eq 13 -and $bytes[$i + 1] -eq 10) { continue }
                    $ms.WriteByte($bytes[$i])
                }
                [IO.File]::WriteAllBytes($_.FullName, $ms.ToArray())
                $ms.Dispose()
            }
        }
    }
}

function Get-NormalizedHash([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $ms = New-Object IO.MemoryStream
    for ($i = 0; $i -lt $bytes.Length; $i++) {
        if ($i + 1 -lt $bytes.Length -and $bytes[$i] -eq 13 -and $bytes[$i + 1] -eq 10) { continue }
        $ms.WriteByte($bytes[$i])
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = $sha.ComputeHash($ms.ToArray())
    $sha.Dispose(); $ms.Dispose()
    return ([BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
}

function Test-Skip([string]$Rel, [string[]]$SkipParts, [string[]]$SkipPrefixes) {
    foreach ($part in $Rel.Split('/')) {
        if ($SkipParts -contains $part) { return $true }
    }
    foreach ($prefix in $SkipPrefixes) { if ($Rel.StartsWith($prefix)) { return $true } }
    return $false
}

function Invoke-PatchChain {
    param(
        [string]$Name,
        [string]$RepoPath,
        [string]$Baseline,
        [string[]]$Patches,
        [string[]]$SkipParts,
        [string[]]$SkipPrefixes,
        [string[]]$KnownLocal
    )
    Write-Host "== $Name =="
    $dir = Join-Path $WorkDir $Name
    if (Test-Path $dir) { cmd /c rmdir /s /q "`"$dir`"" | Out-Null }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $tar = Join-Path $WorkDir "$Name-baseline.tar"
    if (!(Test-Path $tar)) {
        $archive = Invoke-Git -Arguments @('archive', '--format=tar', "--output=$tar", $Baseline) -Cwd $RepoPath
        if ($archive.code -ne 0) { throw "导出 $Name 基线失败（$Baseline）：$($archive.output)" }
    }
    & tar -xf $tar -C $dir
    if ($LASTEXITCODE -ne 0) { throw "解包 $Name 基线失败" }
    ConvertTo-Lf $dir

    $init = Invoke-Git -Arguments @('init', '-q') -Cwd $dir
    if ($init.code -ne 0) { throw "git init 失败：$($init.output)" }

    $failures = 0
    foreach ($patchName in $Patches) {
        $patch = Get-ChildItem (Join-Path $repoRoot 'poca-patches') -Filter "$patchName-*.patch" |
            Select-Object -First 1
        if (!$patch) { throw "缺少补丁 $patchName" }
        $check = Invoke-Git -Arguments @('-c', 'core.autocrlf=false', 'apply', '--check', '-p1', $patch.FullName) -Cwd $dir
        if ($check.code -ne 0) {
            Write-Host "  FAIL  $($patch.Name)"
            $failures++
            break
        }
        $apply = Invoke-Git -Arguments @('-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '-p1', $patch.FullName) -Cwd $dir
        if ($apply.code -ne 0) {
            Write-Host "  FAIL  $($patch.Name)"
            $failures++
            break
        }
        Write-Host "  ok    $($patch.Name)"
    }

    $matched = 0; $mismatch = @(); $missing = @()
    $replayFiles = @{}
    Get-ChildItem -Path $dir -Recurse -File -Force | ForEach-Object {
        $rel = $_.FullName.Substring($dir.Length + 1) -replace '\\', '/'
        if (Test-Skip $rel $SkipParts $SkipPrefixes) { return }
        $replayFiles[$rel] = $_.FullName
    }
    Get-ChildItem -Path $RepoPath -Recurse -File -Force | ForEach-Object {
        $rel = $_.FullName.Substring($RepoPath.Length + 1) -replace '\\', '/'
        if ($KnownLocal -contains $rel) { return }
        if (Test-Skip $rel $SkipParts $SkipPrefixes) { return }
        if (!$replayFiles.ContainsKey($rel)) { $missing += $rel; return }
        if ((Get-NormalizedHash $_.FullName) -eq (Get-NormalizedHash $replayFiles[$rel])) { $matched++ }
        else { $mismatch += $rel }
    }
    Write-Host ("  应用 {0}/{1} · 匹配 {2} · 不一致 {3} · 本地独有 {4}" -f ($Patches.Count - $failures), $Patches.Count, $matched, $mismatch.Count, $missing.Count)
    if ($mismatch.Count) { $mismatch | Select-Object -First 10 | ForEach-Object { Write-Host "  DIFF $_" } }
    if ($failures -or $mismatch.Count) { return $false }
    return $true
}

$androidPatches = @('0002', '0003', '0004', '0006', '0007', '0008', '0009', '0010', '0011', '0012',
    '0014', '0016', '0019', '0020', '0021', '0022', '0023', '0024', '0025', '0027', '0029',
    '0032', '0033', '0034', '0035', '0036', '0037', '0038', '0039', '0041', '0042', '0043', '0044', '0045', '0046', '0047', '0048', '0049',
    '0050', '0051', '0052', '0053', '0054', '0055', '0057', '0058')
$sunshinePatches = @('0001', '0005', '0013', '0015', '0017', '0018', '0026', '0028', '0030', '0040', '0056')
# common 链使用独立基线：moonlight-common-c 的改动由 0031 补丁承载。
$commonPatches = @('0031')

$ok = $true
if ($Chain -in @('all', 'android')) {
    $result = Invoke-PatchChain -Name 'android' `
        -RepoPath (Join-Path $repoRoot 'client-android\moonlight-android') -Baseline 'b48494c' `
        -Patches $androidPatches `
        -SkipParts @('.git', 'build', '.gradle', '.idea', '.cxx', 'node_modules') -SkipPrefixes @('app/src/main/jni/moonlight-core/moonlight-common-c') `
        -KnownLocal @('.gitignore', '.gitmodules', 'app/src/main/jni/moonlight-core/moonlight-common-c')
    $ok = $result -and $ok
}
if ($Chain -in @('all', 'sunshine')) {
    $result = Invoke-PatchChain -Name 'sunshine' `
        -RepoPath (Join-Path $repoRoot 'host\Sunshine') -Baseline '00a2994' `
        -Patches $sunshinePatches `
        -SkipParts @('.git', 'build', 'build-wsl', '.cache', '.idea', 'node_modules', 'third-party', 'dist', '.venv') `
        -SkipPrefixes @('cmake-build') -KnownLocal @('.gitignore')
    $ok = $result -and $ok
}
if ($Chain -in @('all', 'common')) {
    $result = Invoke-PatchChain -Name 'common' `
        -RepoPath (Join-Path $repoRoot 'common\moonlight-common-c') -Baseline '94c65fd' `
        -Patches $commonPatches `
        -SkipParts @('.git', 'build', '.github', 'enet', 'nanors') -SkipPrefixes @() `
        -KnownLocal @('.gitignore', '.gitmodules')
    $ok = $result -and $ok
}

if ($ok) { Write-Host '全部一致：补丁链可复现当前工作树。'; exit 0 }
Write-Host '存在失败项：补丁链与工作树不一致。'; exit 1
