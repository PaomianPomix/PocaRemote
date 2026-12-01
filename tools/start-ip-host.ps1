# Optional public IP entry. The domain launcher and existing device identities are unchanged.
# Pass the HTTPS account service URL explicitly (-Server) or via the
# POCAREMOTE_ACCOUNT_SERVER environment variable; there is no built-in default.
[CmdletBinding()]
param(
    [uri]$Server = $env:POCAREMOTE_ACCOUNT_SERVER,
    [string]$Name,
    [string]$BinDir,
    [ValidateRange(1030,65514)][int]$Port,
    [switch]$TestConnection
)
$ErrorActionPreference = 'Stop'
if (!$Server) { throw 'Provide the account service HTTPS URL with -Server or POCAREMOTE_ACCOUNT_SERVER.' }
$opts = @{} + $PSBoundParameters
$opts.Remove('Server')
& (Join-Path $PSScriptRoot 'start-account-host.ps1') -Server $Server @opts
