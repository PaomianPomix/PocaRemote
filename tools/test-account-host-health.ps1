# Offline fixtures for the anonymous health probe only; no hosts or credentials required.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'start-account-host.ps1'
$noBinaries = Join-Path $PSScriptRoot 'no-binaries-expected-here'
$fixture = @{ case='ok'; calls=0; expected='https://health.invalid/api/healthz' }
class FixtureHttpError : System.Exception {
    [object]$Response
    FixtureHttpError([int]$code) : base('fixture-response-body') { $this.Response = [pscustomobject]@{StatusCode=$code} }
}
function Invoke-RestMethod {
    [CmdletBinding()]param([uri]$Uri, [string]$Method, [switch]$UseBasicParsing, [int]$MaximumRedirection, [int]$TimeoutSec)
    if ($Uri.AbsoluteUri -cne $fixture.expected -or $Method -ne 'Get' -or !$PSBoundParameters.ContainsKey('MaximumRedirection') -or $MaximumRedirection -ne 0 -or $TimeoutSec -le 0) { throw 'Unexpected request' }
    $fixture.calls++
    switch ($fixture.case) {
        ok { [pscustomobject]@{status='ok';version='m1-fixture'} }
        html { '<html>fixture-response-body</html>' }
        missing { [pscustomobject]@{status='ok'} }
        reset { throw [Net.WebException]::new('fixture-response-body',[Net.WebExceptionStatus]::SendFailure) }
        redirect { throw [FixtureHttpError]::new(302) }
        denied { throw [FixtureHttpError]::new(403) }
    }
}
$result = & $launcher -Server https://health.invalid -BinDir $noBinaries -TestConnection
if ($result -notlike 'OK - PocaRemote m1-fixture*') { throw 'Missing successful health result' }
foreach ($item in @(@('html','不是预期'),@('missing','不是预期'),@('reset','未收到 HTTP 响应'),@('redirect','重定向'),@('denied','HTTP 403'))) {
    $fixture.case=$item[0]; $message=$null
    try { & $launcher -Server https://health.invalid -BinDir $noBinaries -TestConnection | Out-Null } catch { $message=$_.Exception.Message }
    if (!$message -or !$message.Contains($item[1]) -or $message.Contains('fixture-response-body')) { throw "Wrong health diagnostic for $($item[0])" }
}
$fixture.case = 'ok'
$result = & $launcher -Server https://health.invalid -TestConnection
if ($result -notlike 'OK - PocaRemote m1-fixture*') { throw 'Anonymous health must not require BinDir' }
$fixture.expected = 'https://ip-host.invalid/api/healthz'
$result = & (Join-Path $PSScriptRoot 'start-ip-host.ps1') -Server https://ip-host.invalid -TestConnection
if ($result -notlike 'OK - PocaRemote m1-fixture*') { throw 'IP preset did not make an anonymous request to its IP entry' }
if ($fixture.calls -ne 8) { throw 'Wrong anonymous probe count' }
'8 anonymous probe checks passed.'
