# Read-only monitor enumeration for poca-console daemon.
# Prints exactly one JSON array to stdout; never changes display topology.
# Primary path: System.Windows.Forms.Screen (requires -STA). Fallback: CIM/WMI.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }

$virtualPattern = 'MttVDD|VDD by MTT|Amyuni|usbmmIdd|SudoVDA|Virtual Display|GameViewer|VirtualMonitor|IddSample|Parsec|ToDesk|Sunshine|RDPDD|RDP Encom|Luminon|Virtual Desktop'

function Get-CimSafe([string]$ClassName, [string]$Namespace) {
    try {
        if ($Namespace) { return @(Get-CimInstance -Namespace $Namespace -ClassName $ClassName -ErrorAction Stop) }
        return @(Get-CimInstance -ClassName $ClassName -ErrorAction Stop)
    } catch {
        return @()
    }
}

$videoControllers = Get-CimSafe 'Win32_VideoController' ''
$desktopMonitors = Get-CimSafe 'Win32_DesktopMonitor' ''
$monitorIds = Get-CimSafe 'WmiMonitorID' 'root\wmi'

# Friendly monitor names ("PG27UCDM"), ordered as WMI reports them.
$friendlyNames = @()
foreach ($item in $monitorIds) {
    $chars = @()
    try {
        foreach ($code in $item.UserFriendlyName) {
            if ($code -ne 0) { $chars += [char]$code }
        }
    } catch { }
    $name = -join $chars
    if ($name) { $friendlyNames += $name } else { $friendlyNames += '' }
}

# Any WMI/video-controller name that looks like a virtual display driver.
$virtualNames = @()
foreach ($vc in $videoControllers) {
    $vcName = [string]$vc.Name
    if ($vcName -match $virtualPattern) { $virtualNames += $vcName }
}
foreach ($mi in $monitorIds) {
    $instance = [string]$mi.InstanceName
    if ($instance -match $virtualPattern) { $virtualNames += $instance }
}

$primaryVideo = $null
foreach ($vc in $videoControllers) {
    if ([int]$vc.CurrentHorizontalResolution -gt 0 -and [string]$vc.Name -notmatch $virtualPattern) {
        $primaryVideo = $vc
        break
    }
}
if (-not $primaryVideo) {
    foreach ($vc in $videoControllers) {
        if ([int]$vc.CurrentHorizontalResolution -gt 0) { $primaryVideo = $vc; break }
    }
}
$currentWidth = 0
$currentHeight = 0
$currentHz = 0
if ($primaryVideo) {
    $currentWidth = [int]$primaryVideo.CurrentHorizontalResolution
    $currentHeight = [int]$primaryVideo.CurrentVerticalResolution
    $currentHz = [int]$primaryVideo.CurrentRefreshRate
}

$result = New-Object System.Collections.ArrayList
$screens = @()
try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    $screens = @([System.Windows.Forms.Screen]::AllScreens)
} catch {
    $screens = @()
}

if ($screens.Count -gt 0) {
    # Primary first, so index 0 is the primary display.
    $ordered = @($screens | Sort-Object -Property @{ Expression = { if ($_.Primary) { 0 } else { 1 } } })
    for ($i = 0; $i -lt $ordered.Count; $i++) {
        $screen = $ordered[$i]
        $name = ''
        if ($friendlyNames.Count -gt $i -and $friendlyNames[$i]) { $name = $friendlyNames[$i] }
        if (-not $name -and $i -lt $videoControllers.Count) { $name = [string]$videoControllers[$i].Name }
        if (-not $name) { $name = [string]$screen.DeviceName }
        $isVirtual = $false
        if ($name -match $virtualPattern) { $isVirtual = $true }
        foreach ($vn in $virtualNames) {
            if ($vn -and $name -like "*$vn*") { $isVirtual = $true }
        }
        $width = [int]$screen.Bounds.Width
        $height = [int]$screen.Bounds.Height
        if ($screen.Primary -and $currentWidth -gt 0) { $width = $currentWidth }
        if ($screen.Primary -and $currentHeight -gt 0) { $height = $currentHeight }
        $hz = $null
        if ($screen.Primary -and $currentHz -gt 0) { $hz = $currentHz }
        [void]$result.Add([ordered]@{
            id      = [string]$screen.DeviceName
            name    = $name
            width   = $width
            height  = $height
            hz      = $hz
            primary = [bool]$screen.Primary
            virtual = $isVirtual
        })
    }
} else {
    # Fallback when Windows.Forms is unavailable: CIM video controllers / desktop monitors.
    $count = [Math]::Max($videoControllers.Count, $desktopMonitors.Count)
    if ($count -eq 0) { $count = 0 }
    for ($i = 0; $i -lt $count; $i++) {
        $vc = if ($i -lt $videoControllers.Count) { $videoControllers[$i] } else { $null }
        $dm = if ($i -lt $desktopMonitors.Count) { $desktopMonitors[$i] } else { $null }
        $name = ''
        if ($friendlyNames.Count -gt $i -and $friendlyNames[$i]) { $name = $friendlyNames[$i] }
        elseif ($vc -and $vc.Name) { $name = [string]$vc.Name }
        elseif ($dm -and $dm.Name) { $name = [string]$dm.Name }
        if (-not $name) { $name = "Display $($i + 1)" }
        $isVirtual = $false
        if ($name -match $virtualPattern) { $isVirtual = $true }
        $width = $null
        $height = $null
        $hz = $null
        if ($vc) {
            if ([int]$vc.CurrentHorizontalResolution -gt 0) { $width = [int]$vc.CurrentHorizontalResolution }
            if ([int]$vc.CurrentVerticalResolution -gt 0) { $height = [int]$vc.CurrentVerticalResolution }
            if ([int]$vc.CurrentRefreshRate -gt 0) { $hz = [int]$vc.CurrentRefreshRate }
        }
        [void]$result.Add([ordered]@{
            id      = $(if ($dm -and $dm.DeviceID) { [string]$dm.DeviceID } else { "display-$($i + 1)" })
            name    = $name
            width   = $width
            height  = $height
            hz      = $hz
            primary = ($i -eq 0)
            virtual = $isVirtual
        })
    }
}

$json = '[' + (($result | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 4 }) -join ',') + ']'
[Console]::Out.Write($json)
