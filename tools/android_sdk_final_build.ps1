# Extract platform/build-tools into SDK layout, then build the APK.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$SDK = Join-Path $PSScriptRoot 'android-sdk'

# platform: zip contains android-37.2/ -> platforms/android-37
if (-not (Test-Path "$SDK\platforms\android-37\android.jar")) {
  Expand-Archive "$SDK\plat37.zip" "$SDK\_plat" -Force
  New-Item -ItemType Directory -Force -Path "$SDK\platforms" | Out-Null
  Get-ChildItem "$SDK\_plat" -Directory | ForEach-Object { Move-Item $_.FullName "$SDK\platforms\android-37" }
  Remove-Item "$SDK\_plat" -Recurse -Force
  Get-ChildItem "$SDK\platforms\android-37" | Select-Object -First 4 Name
}

# build-tools: zip contains android-build-tools/ or android-13/ -> build-tools/37.0.0
if (-not (Test-Path "$SDK\build-tools\37.0.0\aapt2.exe")) {
  Expand-Archive "$SDK\bt37.zip" "$SDK\_bt" -Force
  New-Item -ItemType Directory -Force -Path "$SDK\build-tools" | Out-Null
  Get-ChildItem "$SDK\_bt" -Directory | ForEach-Object { Move-Item $_.FullName "$SDK\build-tools\37.0.0" }
  Remove-Item "$SDK\_bt" -Recurse -Force
  Get-ChildItem "$SDK\build-tools\37.0.0" | Select-Object -First 4 Name
}

Write-Output "[sdk complete]"
$proj = Join-Path $repo 'client-android\moonlight-android'
$sdkDir = $SDK.Replace('\', '\\').Replace(':', '\:')
Set-Content "$proj\local.properties" "sdk.dir=$sdkDir"
Set-Location $proj
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Java\jdk-25.0.3' }
$env:ANDROID_HOME = $SDK
& "$proj\gradlew.bat" ":app:assembleNonRootRelease" 2>&1 | Select-Object -Last 30
