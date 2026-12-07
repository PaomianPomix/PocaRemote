# PocaRemote console - secure desktop probe (UAC / lock screen detection, P2 slice).
#
# Read-only: polls the current *input desktop* name and prints one compact JSON
# line per sample to stdout. This script never changes the desktop, never
# creates a window, never injects input, and needs no elevation.
#
# The daemon (lib/secure-desktop.mjs) spawns this script with windowsHide and a
# hidden window style, parses every line, debounces state changes and degrades
# to "unavailable" if the probe cannot run (e.g. PowerShell missing).
#
# Usage:
#   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass \
#       -File secure-desktop-probe.ps1 [-IntervalMs 250] [-Once]
#
# Output line:
#   {"ts":<unix-ms>,"secure":true|false,"desktop":"Default"|"Winlogon"|null,
#    "reason":"default|winlogon|access-denied|unknown","error":<win32-code>}
#
# Classification (must match lib/secure-desktop.mjs parseProbeLine):
#   OpenInputDesktop ok, name "Default"     -> secure=false, reason=default, error=0
#   OpenInputDesktop ok, name "Winlogon"    -> secure=true,  reason=winlogon, error=0
#   OpenInputDesktop ok, other desktop name -> secure=true,  reason=unknown, error=0
#                                              (consumer keeps the last state;
#                                               not proof of UAC/lock screen)
#   OpenInputDesktop NULL, error 5 (DENIED) -> secure=true,  reason=access-denied, error=5
#   OpenInputDesktop NULL, other error      -> secure=false, reason=unknown, error=<code>
#   any exception / failed name query       -> secure=false, reason=unknown, error=<code>
#
# ASCII only: Windows PowerShell 5.1 reads this file with the ANSI code page when
# it has no BOM, so non-ASCII comments would be mangled on some systems.

param(
    [int]$IntervalMs = 250,
    [switch]$Once
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

# Read access to the desktop object (includes DESKTOP_READOBJECTS and READ_CONTROL,
# so GetUserObjectInformation(UOI_NAME) works for the returned handle).
$DESKTOP_READ_ACCESS = 0x00020001  # DESKTOP_READOBJECTS | READ_CONTROL
$UOI_NAME = 2
$ERROR_ACCESS_DENIED = 5
$NAME_BUFFER_BYTES = 128

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace PocaRemoteSecureDesktop {
    public static class Native {
        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr OpenInputDesktop(uint dwFlags, bool fInherit, uint dwDesiredAccess);

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool GetUserObjectInformationW(
            IntPtr hObj, int nIndex, StringBuilder pvInfo, uint nLength, out uint lpnLengthNeeded);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool CloseDesktop(IntPtr hDesktop);
    }
}
'@

function Get-UnixMilliseconds {
    $epoch = [DateTime]::new(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    return [long]([DateTime]::UtcNow - $epoch).TotalMilliseconds
}

function ConvertTo-JsonString([AllowNull()][object]$Value) {
    if ($null -eq $Value) { return 'null' }
    $text = [string]$Value
    $escaped = $text.Replace('\', '\\').Replace('"', '\"')
    $escaped = $escaped.Replace("`r", '\r').Replace("`n", '\n').Replace("`t", '\t')
    return '"' + $escaped + '"'
}

function Get-DesktopSample {
    $desktopHandle = [IntPtr]::Zero
    $desktopName = $null
    $secure = $false
    $reason = 'unknown'
    $errorCode = 0
    try {
        $desktopHandle = [PocaRemoteSecureDesktop.Native]::OpenInputDesktop(0, $false, $DESKTOP_READ_ACCESS)
        if ($desktopHandle -eq [IntPtr]::Zero) {
            # GetLastWin32Error is meaningful only on failure; success paths must not read it.
            $errorCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
            if ($errorCode -eq $ERROR_ACCESS_DENIED) {
                # Winlogon's DACL rejects medium-integrity processes: the input
                # desktop exists but we cannot name it. Treat as secure desktop.
                $secure = $true
                $reason = 'access-denied'
            } else {
                $secure = $false
                $reason = 'unknown'
            }
        } else {
            $buffer = New-Object System.Text.StringBuilder 64
            $needed = [uint32]0
            $ok = [PocaRemoteSecureDesktop.Native]::GetUserObjectInformationW(
                $desktopHandle, $UOI_NAME, $buffer, [uint32]$NAME_BUFFER_BYTES, [ref]$needed)
            if ($ok) {
                $desktopName = $buffer.ToString()
                if ([string]::Equals($desktopName, 'Default', [StringComparison]::OrdinalIgnoreCase)) {
                    $secure = $false
                    $reason = 'default'
                } elseif ([string]::Equals($desktopName, 'Winlogon', [StringComparison]::OrdinalIgnoreCase)) {
                    $secure = $true
                    $reason = 'winlogon'
                } else {
                    # An unexpected desktop (e.g. "Disconnect"): do not claim UAC.
                    # Consumers keep the previous state when reason is unknown.
                    $secure = $true
                    $reason = 'unknown'
                }
            } else {
                $errorCode = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
                $secure = $false
                $reason = 'unknown'
            }
        }
    } catch {
        $secure = $false
        $reason = 'unknown'
        $errorCode = -1
    } finally {
        if ($desktopHandle -ne [IntPtr]::Zero) {
            try { [void][PocaRemoteSecureDesktop.Native]::CloseDesktop($desktopHandle) } catch { }
        }
    }
    $secureText = 'false'
    if ($secure) { $secureText = 'true' }
    # Desktop name is null when the handle failed (access-denied) or the name query failed.
    # Build the token explicitly: a [string] parameter would bind $null to "".
    $desktopJson = 'null'
    if ($null -ne $desktopName) { $desktopJson = ConvertTo-JsonString $desktopName }
    $json = '{"ts":' + (Get-UnixMilliseconds) +
        ',"secure":' + $secureText +
        ',"desktop":' + $desktopJson +
        ',"reason":"' + $reason + '"' +
        ',"error":' + [int]$errorCode + '}'
    return $json
}

# Test hook: dot-sourcing only defines the helper functions above (no polling).
# The daemon always invokes this script with -File, where InvocationName is the path.
if ($MyInvocation.InvocationName -eq '.') { return }

$interval = [Math]::Max(100, [Math]::Min(10000, [int]$IntervalMs))
while ($true) {
    $line = Get-DesktopSample
    [Console]::Out.WriteLine($line)
    [Console]::Out.Flush()
    if ($Once) { break }
    Start-Sleep -Milliseconds $interval
}
