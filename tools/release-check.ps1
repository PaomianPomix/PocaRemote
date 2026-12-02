#Requires -Version 7
<#
发布前检查（release gate）。在开源/发布任何版本前跑一次，退出码 0 才算可以发。

用法：
  pwsh -File tools/release-check.ps1
  pwsh -File tools/release-check.ps1 -Repo <仓库路径> -IncludeHistory
  pwsh -File tools/release-check.ps1 -SecretsFile <本机凭据样本文件>

检查对象是「会被发布出去的集合」= git 跟踪 + 未忽略的新文件，而不是只看索引。
  1. 内容泄露：真实 IPv4、内部域名、个人邮箱、硬编码凭据、本机绝对路径、图片文本块
  2. 内部产物：逆向/决策/证据类文档、运行数据、编译产物、第三方二进制
  3. 体积：单文件过大、发布集合总量
  4. 许可证：LICENSE、第三方声明、README 声明与实际一致
  5. 索引一致性：被 ignore 却仍跟踪、关键 ignore 规则缺失
  6. 历史（-IncludeHistory）：提交身份、历史提交中的凭据/IP/域名、对象体积

设计原则：脚本本身不含任何真实地址、口令或内部标识，只用通用模式；
本机确实存在真实凭据时，通过 -SecretsFile 传入（该文件必须已被 ignore）。
#>
[CmdletBinding()]
param(
    [string]$Repo = '.',
    [string]$SecretsFile = '',
    [switch]$IncludeHistory,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$script:Findings = [System.Collections.Generic.List[object]]::new()

function Add-Finding {
    param([string]$Level, [string]$Area, [string]$Detail)
    $script:Findings.Add([pscustomobject]@{ Level = $Level; Area = $Area; Detail = $Detail })
    if (-not $Quiet) {
        $color = switch ($Level) { 'BLOCK' { 'Red' } 'WARN' { 'Yellow' } default { 'DarkGray' } }
        Write-Host ("[{0,-5}] {1,-14} {2}" -f $Level, $Area, $Detail) -ForegroundColor $color
    }
}

function Invoke-Git {
    param([string[]]$GitArgs)
    $out = & git -C $Repo @GitArgs 2>&1
    if ($LASTEXITCODE -ne 0) { return @() }
    return @($out | ForEach-Object { "$_" })
}

if (-not (Test-Path (Join-Path $Repo '.git'))) { throw "不是 git 仓库：$Repo" }
$Repo = (Resolve-Path $Repo).Path

$tracked = Invoke-Git @('ls-files')
$publish = @(Invoke-Git @('ls-files', '--cached', '--others', '--exclude-standard') | Sort-Object -Unique)
if (-not $publish) { throw "没有可发布文件：$Repo" }

Write-Host "`n=== 发布前检查 ===" -ForegroundColor Cyan
Write-Host ("仓库: {0}`n索引文件: {1}`n发布集合: {2}" -f $Repo, $tracked.Count, $publish.Count)

# ---------- 通用模式与允许清单 ----------
$ipRe = '(?:\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b)'
$domRe = '\b(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+(?:icu|top|xyz|cn|com|net|org|dev|io|me|cc|site|online|app|cloud|link|test)\b'
$mailRe = '\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b'
$credRe = '(?i)\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\b\s*[:=]\s*[''"]([^''"\s]{4,})[''"]'
$pathRe = '(?i)\b[a-z]:\\\\(?:Users|Projects?|work|src|dev|ProgramData)\b'

# 允许出现的地址：回环、RFC1918 示例、RFC5737 文档网段、公共 DNS、版本号误报
$ipAllow = @('127.0.0.1', '0.0.0.0', '255.255.255.255', '::1', '1.0.0.1',
    '1.2.3.4', '2.2.2.2', '8.8.8.8', '1.1.1.1', '119.29.29.29', '223.5.5.5')
function Test-AllowedIp([string]$ip) {
    if ($ipAllow -contains $ip) { return $true }
    if ($ip -match '^127\.') { return $true }
    if ($ip -match '^192\.0\.2\.') { return $true }
    if ($ip -match '^198\.51\.100\.') { return $true }
    if ($ip -match '^203\.0\.113\.') { return $true }
    if ($ip -match '^10\.\d+\.\d+\.\d+$') { return $true }
    if ($ip -match '^192\.168\.\d+\.\d+$') { return $true }
    if ($ip -match '^172\.(1[6-9]|2\d|3[01])\.') { return $true }
    if ($ip -match '^(0|[1-9]\d{0,2})\.(0|1)\.0\.0$') { return $true }
    return $false
}
# 允许出现的域名：上游项目、依赖仓库、RFC 文档、示例域、镜像站
$domAllow = @('github.com', 'raw.githubusercontent.com', 'docs.lizardbyte.dev', 'lizardbyte.dev',
    'moonlight-stream.org', 'example.org', 'example.com', 'example.net', 'example.test',
    'localhost', 'golang.org', 'go.dev', 'google.golang.org', 'go.uber.org', 'cloud.google.com',
    'gopkg.in', 'npmjs.com', 'registry.npmjs.org', 'nodejs.org', 'pnpm.io',
    'datatracker.ietf.org', 'tools.ietf.org', 'w3.org', 'www.w3.org', 'w3c.github.io', 'arxiv.org',
    'tencent.cn', 'tencentyun.com', 'cloud.tencent.com', 'nginx.org', 'letsencrypt.org',
    'acme-v02.api.letsencrypt.org', 'acme-staging-v02.api.letsencrypt.org',
    'gh-proxy.com', 'ghfast.top', 'ghproxy.net', 'mirrors.cloud.tencent.com',
    'gradle.org', 'services.gradle.org', 'modernc.org', 'mirror.msys2.org', 'repo.msys2.org', 'mirrors.tuna.tsinghua.edu.cn', 'maven.apache.org', 'apache.org', 'nefarius.github.io', 'jitpack.io', 'maven.aliyun.com', 'repo.maven.apache.org', 'api.me', 'bar.top', 'body.top', 'bounds.top', 'cli.dev', 'device.online', 'frame.top', 'javax.net', 'options.dev', 'pending.online', 'state.host.online', 'tsconfig.app', 'video.top', 'wheel.top', 'window.top')
$mailAllow = @('noreply@', 'users.noreply.github.com', 'example', '.local', '.invalid')
$manifestSkip = @('go.sum', 'go.mod', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock')

$textExt = @('.md', '.txt', '.go', '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.yml', '.yaml',
    '.ps1', '.sh', '.py', '.html', '.css', '.conf', '.in', '.service', '.timer', '.patch', '.mod', '.sum',
    '.toml', '.java', '.kt', '.xml', '.cmake', '.gradle', '.properties')
$imgExt = @('.png', '.jpg', '.jpeg', '.webp', '.gif')
$binExt = @('.exe', '.dll', '.so', '.dylib', '.apk', '.jar', '.zip', '.7z', '.tar', '.gz', '.tgz',
    '.pyc', '.db', '.db-shm', '.db-wal', '.key', '.pem', '.pfx', '.p12', '.keystore', '.chm', '.sfx',
    '.bin', '.dmg', '.msi', '.a', '.lib', '.obj', '.o')
$internalDir = '(?i)^(analysis/|internal/|\.work/|test-gate/|docs/research/)'
$internalDoc = '(?i)(project-status|selection-and-plan|product-roadmap|p2p-handshake|server-p2p-evidence|android-p2p-flow|symmetric-nat|oss-remote-desktop-landscape|crossdesk-review|reference-report|build-info|patch-chain-replay|host-console-qa|ui-principles|account-p2p-preview|lan-ipv4-account|punch-plan|uuyc|uu-live|uu-virtual)'

# 本机真实凭据样本（可选）
$secretSamples = [System.Collections.Generic.List[string]]::new()
if ($SecretsFile -and (Test-Path $SecretsFile)) {
    foreach ($line in Get-Content $SecretsFile) {
        foreach ($m in [regex]::Matches($line, '[:=\s]([^\s:]{6,})$')) {
            $v = $m.Groups[1].Value.Trim()
            if ($v -notmatch '^\d{1,3}(?:\.\d{1,3}){3}$') { $secretSamples.Add($v) }
        }
    }
    if ($secretSamples.Count -eq 0) { Add-Finding 'WARN' 'secrets' "凭据样本文件没有解析出可用样本：$SecretsFile" }
}

function Test-Line {
    param([string]$File, [int]$LineNo, [string]$Line, [switch]$SkipDomain)
    foreach ($s in $secretSamples) {
        if ($Line.Contains($s)) { Add-Finding 'BLOCK' 'secret-token' "${File}:${LineNo} 含本机真实凭据" }
    }
    foreach ($m in [regex]::Matches($Line, $ipRe)) {
        if (-not (Test-AllowedIp $m.Value)) { Add-Finding 'BLOCK' 'ip' "${File}:${LineNo} 真实 IPv4 $($m.Value)" }
    }
    if (-not $SkipDomain) {
        foreach ($m in [regex]::Matches($Line, $domRe)) {
            if ($m.Index -gt 0 -and $Line[$m.Index - 1] -eq '.') { continue }
            $d = $m.Value.ToLowerInvariant()
            if ($domAllow -contains $d) { continue }
            if ($d -match '\.(example|invalid|test|local|internal)$') { continue }
            if ($d -match '\.(?:example\.(?:org|com|net|test)|github\.(?:com|io)|msys2\.org|tsinghua\.edu\.cn|modernc\.org|googleapis\.com|google\.com|golang\.org|uber\.org|gradle\.org|amyuni\.com|nodesource\.com|android\.com)$') { continue }
            if ($d -in @('java.io','android.app','java.net','java.util','poca.example.org')) { continue }
            if ($d -match '^[a-z0-9]\.') { continue }
            if ($d -match '^(?:www\.)?(?:github|gitlab)\.') { continue }
            if ($Line -match '^\s*(?:#include|#import)') { continue }
            if ($Line -match '^\s*[\w.-]+/[\w-]+ v[\d.]+') { continue }
            Add-Finding 'WARN' 'domain' "${File}:${LineNo} 域名 $d"
        }
    }
    foreach ($m in [regex]::Matches($Line, $mailRe)) {
        $e = $m.Value.ToLowerInvariant()
        if (@($mailAllow | Where-Object { $e.Contains($_) }).Count -gt 0) { continue }
        if ($e -match '\.(png|jpg|jpeg|svg|webp|gif|ico|json|md|go|tsx?|mjs|ps1|py|sh|yml|yaml|toml|lock|java|kt|xml)$') { continue }
        Add-Finding 'WARN' 'email' "${File}:${LineNo} 邮箱 $e"
    }
    foreach ($m in [regex]::Matches($Line, $credRe)) {
        $v = $m.Groups[1].Value
        if ($v -match '^(?:\$|\{\{|<|null|none|true|false|changeme|redacted|\*+$|\.\.\.)') { continue }
        if ($v -match '^(?:password|secret|token|bearer|string|env|val)$') { continue }
        if ($Line -match '(?i)(example|placeholder|your[-_]|<\w+>|xxx|dummy|sample|mock|fixture|test)') { continue }
        Add-Finding 'WARN' 'credential' "${File}:${LineNo} 疑似硬编码凭据（值已省略）"
    }
    # 内容里引用未发布的内部文档（悬空引用，会让公开读者看到不存在的路径）
    if ($File -ne 'tools/release-check.ps1' -and $File -match 'docs/(?:research/[\w-]+\.md|(?:project-status|selection-and-plan|product-roadmap|p2p-handshake|server-p2p-evidence|android-p2p-flow|symmetric-nat|oss-remote-desktop-landscape|crossdesk-review|reference-report|patch-chain-replay|host-console-qa|ui-principles|account-p2p-preview|lan-ipv4-account|punch-plan|session-[a-z0-9-]+|account-m1|android-ui-sync|hdr-to-sdr-tonemap|windows-ticket-stability)\.md)') { Add-Finding 'WARN' 'internal-ref' "${File}:${LineNo} 引用了未发布的内部文档" }
    foreach ($m in [regex]::Matches($Line, $pathRe)) {
        Add-Finding 'WARN' 'local-path' "${File}:${LineNo} 本机绝对路径"
    }
}

# ---------- 1. 内容 ----------
Write-Host "`n-- 1. 内容泄露 --" -ForegroundColor Cyan
foreach ($f in $publish) {
    $full = Join-Path $Repo $f
    if (-not (Test-Path -LiteralPath $full)) { continue }
    $ext = [System.IO.Path]::GetExtension($f).ToLowerInvariant()
    if ($f -match '\.tar\.gz$') { $ext = '.tar.gz' }
    $name = [System.IO.Path]::GetFileName($f)
    if ($textExt -contains $ext) {
        $lines = @(Get-Content -LiteralPath $full -Encoding utf8 -ErrorAction SilentlyContinue)
        if (-not $lines.Count) { continue }
        $skipDomain = $manifestSkip -contains $name
        for ($i = 0; $i -lt $lines.Count; $i++) { Test-Line -File $f -LineNo ($i + 1) -Line $lines[$i] -SkipDomain:$skipDomain }
    } elseif ($imgExt -contains $ext) {
        # 图片文本块（tEXt/iTXt/EXIF）里可能带 URL/主机名
        $bytes = [IO.File]::ReadAllBytes($full)
        $s = [Text.Encoding]::Latin1.GetString($bytes)
        foreach ($m in [regex]::Matches($s, $ipRe)) {
            if (-not (Test-AllowedIp $m.Value)) { Add-Finding 'BLOCK' 'image-metadata' "${f} 图片文本块含真实 IPv4 $($m.Value)" }
        }
        foreach ($m in [regex]::Matches($s, 'https?://([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})')) {
            $d = $m.Groups[1].Value.ToLowerInvariant()
            if ($domAllow -contains $d) { continue }
            if ($d -match '\.(example|invalid|test|local)$') { continue }
            Add-Finding 'WARN' 'image-metadata' "${f} 图片内嵌域名 $d"
        }
    }
}

# ---------- 2. 内部产物 / 二进制 / 体积 ----------
Write-Host "`n-- 2. 内部产物、二进制与体积 --" -ForegroundColor Cyan
$total = 0
foreach ($f in $publish) {
    if ($f -match $internalDir) { Add-Finding 'BLOCK' 'internal-dir' "内部目录会被发布：$f" }
    elseif ($f -notmatch '^poca-patches/' -and $f -match $internalDoc) { Add-Finding 'BLOCK' 'internal-doc' "内部文档会被发布：$f" }
    $ext = [System.IO.Path]::GetExtension($f).ToLowerInvariant()
    if ($f -match '\.tar\.gz$') { $ext = '.tar.gz' }
    if ($binExt -contains $ext) { Add-Finding 'BLOCK' 'binary' "二进制/运行数据会入库：$f" }
    $full = Join-Path $Repo $f
    if (-not (Test-Path -LiteralPath $full)) { continue }
    # .NET 的 FileInfo 在 Windows/Linux 上都按字面路径判断，比 Get-Item 稳；
    # 若发布集合里有磁盘上不存在的路径（例如大小写不一致的检出），报 INFO 而不是崩掉。
    $info = [System.IO.FileInfo]::new($full)
    if (-not $info.Exists) { Add-Finding 'INFO' 'missing' "发布集合中的路径在磁盘上不存在：$f"; continue }
    $len = $info.Length
    $total += $len
    if ($len -gt 1MB) { Add-Finding 'BLOCK' 'size' ("大文件会入库：{0}（{1:N1} MB）" -f $f, ($len / 1MB)) }
    elseif ($len -gt 300KB -and $imgExt -notcontains $ext) { Add-Finding 'WARN' 'size' ("偏大文件：{0}（{1:N0} KB）" -f $f, ($len / 1KB)) }
}
Add-Finding 'INFO' 'size' ("发布集合总计 {0:N1} MB" -f ($total / 1MB))
if ($total -gt 200MB) { Add-Finding 'WARN' 'size' '发布集合超过 200 MB，克隆成本偏高' }

# ---------- 3. 索引一致性 ----------
Write-Host "`n-- 3. 索引一致性 --" -ForegroundColor Cyan
foreach ($f in (Invoke-Git @('ls-files', '-ci', '--exclude-standard'))) {
    Add-Finding 'BLOCK' 'index' "被 ignore 却仍跟踪：$f"
}
$gi = Join-Path $Repo '.gitignore'
if (Test-Path $gi) {
    $giText = Get-Content $gi -Raw
    foreach ($need in '/internal/', 'linux_server.txt', 'dist/', 'analysis/', 'test-gate/', '.work/') {
        if ($giText -notmatch [regex]::Escape($need)) { Add-Finding 'BLOCK' 'gitignore' ".gitignore 缺少规则：$need" }
    }
    if ($giText -match '(?m)^internal/\s*$') { Add-Finding 'BLOCK' 'gitignore' 'internal/ 未锚定根目录，会误伤 server/internal 等同名目录' }
} else { Add-Finding 'BLOCK' 'gitignore' '缺少 .gitignore' }

# ---------- 4. 许可证 ----------
Write-Host "`n-- 4. 许可证与声明 --" -ForegroundColor Cyan
foreach ($need in 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'README.md') {
    if (-not (Test-Path (Join-Path $Repo $need))) { Add-Finding 'BLOCK' 'license' "缺少 $need" }
}
if (Test-Path (Join-Path $Repo 'LICENSE')) {
    $lic = Get-Content (Join-Path $Repo 'LICENSE') -TotalCount 3
    if (($lic -join ' ') -notmatch 'GNU GENERAL PUBLIC LICENSE') { Add-Finding 'WARN' 'license' 'LICENSE 不是 GPL 文本' }
}
if (Test-Path (Join-Path $Repo 'README.md')) {
    $rd = Get-Content (Join-Path $Repo 'README.md') -Raw
    if ($rd -match 'ADR-\d+') { Add-Finding 'BLOCK' 'readme' 'README 引用了仓库中不存在的 ADR 文档' }
    if ($rd -match 'CI license') { Add-Finding 'BLOCK' 'readme' 'README 声称有 CI license 扫描，但仓库没有对应 CI' }
    if ($rd -notmatch 'THIRD-PARTY-NOTICES') { Add-Finding 'WARN' 'readme' 'README 未链接 THIRD-PARTY-NOTICES.md' }
}

# ---------- 5. 历史 ----------
Write-Host "`n-- 5. git 身份与历史 --" -ForegroundColor Cyan
foreach ($a in @(Invoke-Git @('log', '--all', '--format=%ae') | Sort-Object -Unique)) {
    if ($a -match '(?i)(qq\.com|163\.com|126\.com|gmail\.com|hotmail\.com|outlook\.com)') {
        Add-Finding 'BLOCK' 'git-author' "提交身份含个人邮箱：$a"
    }
}
if ($IncludeHistory) {
    $revs = @(Invoke-Git @('rev-list', '--all'))
    Add-Finding 'INFO' 'history' "提交数 $($revs.Count)"
    if ($revs.Count -gt 0) {
        $hits = & git -C $Repo grep -Iac -E $ipRe @revs 2>$null
        if ($hits) { Add-Finding 'WARN' 'history' '历史提交中出现 IPv4（需人工确认真实性）' }
        $hits = & git -C $Repo grep -Iac -E '\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b' @revs 2>$null
        if ($hits) { Add-Finding 'WARN' 'history' '历史提交中出现邮箱（需人工确认是否个人邮箱）' }
    }
    $obj = (Invoke-Git @('count-objects', '-vH')) -join "`n"
    if ($obj -match 'size:\s*([\d.]+)\s*(KiB|MiB|GiB)') {
        $sz = [double]$Matches[1]
        $mb = switch ($Matches[2]) { 'KiB' { $sz / 1024 } 'MiB' { $sz } 'GiB' { $sz * 1024 } }
        if ($mb -gt 50) { Add-Finding 'BLOCK' 'history-size' ("历史对象 {0:N0} MB，公开 clone 成本过高；应导出干净快照" -f $mb) }
    }
}

# ---------- 汇总 ----------
$block = @($script:Findings | Where-Object Level -eq 'BLOCK')
$warn = @($script:Findings | Where-Object Level -eq 'WARN')
Write-Host "`n=== 汇总 ===" -ForegroundColor Cyan
Write-Host ("BLOCK {0} · WARN {1} · 发布集合 {2} 个文件" -f $block.Count, $warn.Count, $publish.Count)
if ($block.Count) {
    Write-Host "`nBLOCK 级问题（按类别）：" -ForegroundColor Red
    $block | Group-Object Area | Sort-Object Count -Descending | ForEach-Object {
        Write-Host ("  {0}（{1}）" -f $_.Name, $_.Count) -ForegroundColor Red
        $_.Group | Select-Object -First 10 | ForEach-Object { Write-Host "    - $($_.Detail)" }
        if ($_.Count -gt 10) { Write-Host "    … 另 $($_.Count - 10) 条" }
    }
    exit 1
}
Write-Host "通过：没有 BLOCK 级问题。" -ForegroundColor Green
exit 0
