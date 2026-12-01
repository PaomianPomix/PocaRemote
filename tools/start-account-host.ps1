# Start the account-managed Windows host. Run in an interactive Windows user session.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][uri]$Server,
    [string]$Name = $env:COMPUTERNAME,
    [string]$BinDir,
    [ValidateRange(1030,65514)][int]$Port = 47989,
    [switch]$TestConnection
)
$ErrorActionPreference = 'Stop'
if (!$Server.IsAbsoluteUri -or $Server.Scheme -ne 'https' -or $Server.UserInfo -or $Server.Query -or $Server.Fragment) { throw 'A verified HTTPS account service URL is required.' }
$base = $Server.AbsoluteUri.TrimEnd('/')

function Invoke-AccountRequest([string]$Path, [string]$Step, [hashtable]$Options) {
    try {
        Invoke-RestMethod -Uri "$base$Path" -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 15 -ErrorAction Stop @Options
    } catch {
        # Windows PowerShell uses WebException; PowerShell 7 wraps HttpClient errors.
        # Never echo server bodies, headers, credentials or tokens in diagnostics.
        $code = 0; $reason = $null
        for ($e = $_.Exception; $null -ne $e; $e = $e.InnerException) {
            $response = $e.PSObject.Properties['Response']
            if ($response -and $null -ne $response.Value -and $null -ne $response.Value.StatusCode) { $code = [int]$response.Value.StatusCode; break }
            $status = $e.PSObject.Properties['StatusCode']
            if ($status -and $null -ne $status.Value) { $code = [int]$status.Value; break }
            if ($e -is [Net.WebException]) { $reason = $e.Status.ToString() }
            if ($e -is [Net.Sockets.SocketException]) { $reason = $e.SocketErrorCode.ToString() }
            if ($e -is [Security.Authentication.AuthenticationException]) { $reason = 'TLS' }
            if ($e -is [OperationCanceledException] -or $e -is [TimeoutException]) { $reason = 'Timeout' }
        }
        if (($code -ge 300 -and $code -lt 400) -or $_.FullyQualifiedErrorId -like '*MaximumRedirect*') { throw "${Step}：服务返回重定向，未跟随。请确认 HTTPS 服务根地址。" }
        if ($code -eq 401 -and $Path -eq '/api/auth/login') { throw "${Step}：HTTP 401，服务未接受此账号密码，请确认账号、密码及启用状态。" }
        if ($code) { throw "${Step}：服务返回 HTTP $code。" }
        $detail = if ($reason) { " ($reason)" } else { '' }
        throw "${Step}：未收到 HTTP 响应$detail。请检查这台 Windows 到 $base 的网络、代理或 TLS 连接；这不表示密码错误。"
    }
}

function Test-AccountService {
    $health = Invoke-AccountRequest '/api/healthz' 'HTTPS 健康检查（未发送账号密码）' @{Method='Get'}
    if ($null -eq $health -or !$health.PSObject.Properties['status'] -or $health.status -cne 'ok' -or !$health.PSObject.Properties['version'] -or $health.version -isnot [string] -or [string]::IsNullOrWhiteSpace($health.version)) {
        throw 'HTTPS 健康检查收到响应，但不是预期的 PocaRemote 健康数据。请检查服务根地址和反向代理；未发送账号密码。'
    }
    "OK - PocaRemote $($health.version)：账号服务 HTTPS 可达（未发送账号密码）。"
}

if ($TestConnection) { Test-AccountService; return }
# Mixed-version guard: old agents do not own signal-owner.lock. Never evict a
# process by name; report just its PID if we cannot exclude this state directory.
function Find-ConflictingAccountAgent([object[]]$Processes, [string]$StateDir) {
    $expected = [IO.Path]::GetFullPath($StateDir).TrimEnd('\')
    foreach ($p in $Processes) {
        $line = $p.CommandLine
        if ([string]::IsNullOrWhiteSpace($line)) { $p.ProcessId; continue }
        $arg = [regex]::Matches($line, '(?i)(?:^|\s)-{1,2}state(?:=|\s+)(?:"([^"]+)"|([^"\s]+))(?=\s|$)')
        if ($arg.Count -eq 0) {
            # Older non-account agents with no --state use the temp directory.
            if ($line -match '(?i)(?:^|\s)"?-{1,2}(?:stream-cert|state)\b') { $p.ProcessId }
            continue
        }
        if ($arg.Count -ne 1) { $p.ProcessId; continue }
        $argPath = if ($arg[0].Groups[1].Success) { $arg[0].Groups[1].Value } else { $arg[0].Groups[2].Value }
        if ($argPath -notmatch '^(?:[a-zA-Z]:[\\/]|\\\\)') { $p.ProcessId; continue }
        try { $other = [IO.Path]::GetFullPath($argPath).TrimEnd('\') } catch { $p.ProcessId; continue }
        if ([StringComparer]::OrdinalIgnoreCase.Equals($expected,$other)) { $p.ProcessId }
    }
}

# On Windows PowerShell 5.1 -File, $PSScriptRoot is not set during parameter binding.
if (-not $PSBoundParameters.ContainsKey('BinDir')) {
    $BinDir = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'sunshine.exe')) { $PSScriptRoot } else { Join-Path $PSScriptRoot '..\dist\m1' }
}
$bin = (Resolve-Path -LiteralPath $BinDir).Path
$agent = (Get-Item -LiteralPath (Join-Path $bin 'pocahost-agent.exe')).FullName
$sun = (Get-Item -LiteralPath (Join-Path $bin 'sunshine.exe')).FullName
if (!(Test-Path -LiteralPath (Join-Path $bin 'assets\apps.json'))) { throw 'Missing Sunshine runtime assets.' }
$state = Join-Path $env:LOCALAPPDATA 'PocaRemote\AccountHost'
[IO.Directory]::CreateDirectory($state) | Out-Null
if ((Get-Item -LiteralPath $state).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing a redirected credential directory.' }
# Prevent two launchers racing credential enrollment or replacing each other's grant.
try { $lock = [IO.File]::Open((Join-Path $state 'host.lock'),'OpenOrCreate','ReadWrite','None') }
catch { throw '该账号被控启动器已运行或无法锁定状态目录；未更改票据。请检查原启动窗口。' }
$ownerFile = Join-Path $state 'signal-owner.lock'
$grantFile = Join-Path $state 'poca-session.json'
$owner = $null; $preparedGrant = $false
$oldEnv = @{}
foreach ($key in @('POCAREMOTE_ACCOUNT_HOST','POCAREMOTE_SESSION_FILE','POCA_DEVICE_TOKEN')) { $oldEnv[$key] = [Environment]::GetEnvironmentVariable($key,'Process') }
$sunProc = $agentProc = $null
try {
    try { $running = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='pocahost-agent.exe'" -ErrorAction Stop) }
    catch { throw '无法确认是否已有信令代理。请检查 Windows CIM 服务；没有清除票据。' }
    $conflicts = @(Find-ConflictingAccountAgent $running $state)
    if ($conflicts.Count) {
        throw "可能有旧信令代理仍使用这个账号目录（PID：$($conflicts -join ', ')）。请先退出对应旧启动器；若无法确认进程归属，请保存工作并重启 Windows。未停止任何进程，也未清除票据。"
    }
    # The same exclusive OS lock protects standalone agents and the launcher's cleanup.
    try { $owner = [IO.File]::Open($ownerFile,'OpenOrCreate','ReadWrite','None') }
    catch { throw '信令状态目录已由其他代理使用或不可访问。没有清除票据。' }
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true,$false)
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($id in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))) {
        $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
    }
    # Set only discretionary access (user + SYSTEM). Do not read/write the audit ACL.
    $stateInfo = [IO.DirectoryInfo]::new($state)
    if ($PSVersionTable.PSEdition -eq 'Core') { [IO.FileSystemAclExtensions]::SetAccessControl($stateInfo,$acl) }
    else { $stateInfo.SetAccessControl($acl) }
    $credentialFile = Join-Path $state 'device.json'
    if (Test-Path -LiteralPath $credentialFile) {
        $identity = Get-Content -Raw -Encoding UTF8 -LiteralPath $credentialFile | ConvertFrom-Json
        if ($identity.service -ne $base) { throw 'This Windows profile is enrolled on a different service. Remove the old device before switching accounts.' }
        $protected = ConvertTo-SecureString $identity.protected_token
    } else {
        Test-AccountService | Write-Host
        $cred = Get-Credential -Message "Log in to your PocaRemote account: $base"
        if (!$cred) { throw 'Login cancelled.' }
        $login = Invoke-AccountRequest '/api/auth/login' '账号登录' @{Method='Post'; ContentType='application/json; charset=utf-8'; Body=[Text.Encoding]::UTF8.GetBytes((@{name=$cred.UserName;password=$cred.GetNetworkCredential().Password} | ConvertTo-Json))}
        if ([string]::IsNullOrWhiteSpace($login.token)) { throw '登录响应中没有账号令牌，请检查是否连接到 PocaRemote 账号服务。' }
        $headers = @{Authorization="Bearer $($login.token)"}
        try {
            $device = Invoke-AccountRequest '/api/me/devices' '登记被控设备' @{Method='Post'; Headers=$headers; ContentType='application/json; charset=utf-8'; Body=[Text.Encoding]::UTF8.GetBytes((@{name=$Name;platform='windows'} | ConvertTo-Json))}
            if (!$device.id -or [string]::IsNullOrWhiteSpace($device.device_token)) { throw '登记响应中缺少设备身份，没有在本机保存设备凭据。' }
            $protected = ConvertTo-SecureString $device.device_token -AsPlainText -Force
            $identity = @{service=$base;id=$device.id;protected_token=(ConvertFrom-SecureString $protected)}
            [IO.File]::WriteAllText("$credentialFile.new",($identity | ConvertTo-Json))
            [IO.File]::Move("$credentialFile.new",$credentialFile)
        } finally { try { Invoke-AccountRequest '/api/auth/logout' '账号登出' @{Method='Post'; Headers=$headers} | Out-Null } catch { Write-Warning 'Login token logout failed; it will expire.' } }
    }
    $cfg = Join-Path $state 'sunshine.conf'
    $cert = Join-Path $state 'stream-cert.pem'
    # 原生触摸（337 起默认触控）：Sunshine 必须开启 native_pen_touch 才会把 SS_TOUCH_PACKET
    # 注入 Windows 触摸指针；控制台生成的配置要保持同一默认值（两边都是 true）。
    $settings = @("port = $Port",'origin_web_ui_allowed = pc','native_pen_touch = true',"cert = $cert", "pkey = $state\stream-key.pem", "file_state = $state\sunshine-state.json", "file_apps = $state\apps.json", "log_path = $state\sunshine.log")
    [IO.File]::WriteAllLines($cfg,$settings,[Text.UTF8Encoding]::new($false))
    $env:POCAREMOTE_SESSION_FILE = $grantFile
    if (Test-Path -LiteralPath $grantFile) { Remove-Item -LiteralPath $grantFile }
    $preparedGrant = $true
    $env:POCAREMOTE_ACCOUNT_HOST = '1'
    $sunProc = Start-Process -FilePath $sun -WorkingDirectory $bin -ArgumentList "`"$cfg`"" -WindowStyle Hidden -PassThru
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while (!(Test-Path -LiteralPath $cert) -and !$sunProc.HasExited -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 250 }
    if (!(Test-Path -LiteralPath $cert) -or $sunProc.HasExited) { throw "Sunshine did not start. Check $state\sunshine.log (including port conflicts)." }
    $ws = [UriBuilder]::new("$base/api/ws"); $ws.Scheme='wss'
    $env:POCA_DEVICE_TOKEN = [Net.NetworkCredential]::new('', $protected).Password
    # Release our bootstrap lock: the actual agent must obtain it before its first WSS dial.
    $owner.Dispose(); $owner = $null
    $agentProc = Start-Process -FilePath $agent -WorkingDirectory $bin -ArgumentList @('--server',"`"$($ws.Uri.AbsoluteUri)`"",'--state',"`"$state`"",'--stream-cert',"`"$cert`"",'--stream-port',$Port,'--launcher-pid',$PID) -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $state 'agent.log')
    [Environment]::SetEnvironmentVariable('POCA_DEVICE_TOKEN',$oldEnv['POCA_DEVICE_TOKEN'],'Process')
    Write-Host "Host started. Look for '$Name' in the Android account directory. Ctrl+C stops this host."
    while (!$sunProc.HasExited -and !$agentProc.HasExited) { Start-Sleep -Seconds 1 }
    if ($agentProc.HasExited -and $agentProc.ExitCode -eq 24) {
        $preparedGrant = $false # The child never owned a grant; do not clean another agent's state.
        throw '另一个账号代理已经取得信令状态锁。未修改现有代理的票据。'
    }
    if ($agentProc.HasExited -and $agentProc.ExitCode -eq 23) {
        Remove-Item -LiteralPath $credentialFile
        throw 'The account server rejected this device. Sign in again to explicitly enroll a new device.'
    }
    throw "A host component exited; inspect sunshine.log and agent.log under $state."
} finally {
    try {
        foreach ($proc in @($agentProc,$sunProc)) {
            if ($null -eq $proc) { continue }
            try { if (!$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() } }
            catch { if (!$proc.HasExited) { Write-Warning "本次启动的组件未能退出（PID：$($proc.Id)）。" } }
        }
        if ($preparedGrant) {
            if (!$owner) {
                try { $owner = [IO.File]::Open($ownerFile,'OpenOrCreate','ReadWrite','None') }
                catch { Write-Warning '未取得信令状态锁；保留可能属于其他代理的票据。' }
            }
            if ($owner -and (Test-Path -LiteralPath $grantFile)) { Remove-Item -LiteralPath $grantFile }
        }
    } finally {
        if ($owner) { $owner.Dispose() }
        try { foreach ($key in $oldEnv.Keys) { [Environment]::SetEnvironmentVariable($key,$oldEnv[$key],'Process') } }
        finally { $lock.Dispose() }
    }
}
