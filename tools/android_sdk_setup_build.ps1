# Android SDK layout + licenses + APK build for moonlight-android (PocaRemote fork)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$SDK = Join-Path $PSScriptRoot 'android-sdk'

# --- extract components into standard layout ---
if (-not (Test-Path "$SDK\cmdline-tools\latest\bin\sdkmanager.bat")) {
  Expand-Archive "$SDK\cmdline-tools.zip" "$SDK\_ct" -Force
  New-Item -ItemType Directory -Force -Path "$SDK\cmdline-tools" | Out-Null
  Move-Item "$SDK\_ct\cmdline-tools" "$SDK\cmdline-tools\latest"
  Remove-Item "$SDK\_ct" -Recurse -Force
}
if (-not (Test-Path "$SDK\platform-tools\adb.exe")) {
  Expand-Archive "$SDK\platform-tools.zip" $SDK -Force
}
if (-not (Test-Path "$SDK\ndk\29.0.14206865\source.properties")) {
  Expand-Archive "$SDK\ndk.zip" "$SDK\_ndk" -Force
  New-Item -ItemType Directory -Force -Path "$SDK\ndk" | Out-Null
  Get-ChildItem "$SDK\_ndk" -Directory | ForEach-Object { Move-Item $_.FullName "$SDK\ndk\29.0.14206865" }
  Remove-Item "$SDK\_ndk" -Recurse -Force
}

# --- accept licenses (offline; writes the hash files) ---
$licenseHashes = @{
  "android-sdk-license" = "24333f8a63b6825ea9c5514f83c2829b004d1fee"
  "android-sdk-preview-license" = "84831b9409646a918e30573bab4c9c91346d8abd"
}
New-Item -ItemType Directory -Force -Path "$SDK\licenses" | Out-Null
foreach ($kv in $licenseHashes.GetEnumerator()) {
  Set-Content -Path "$SDK\licenses\$($kv.Key)" -Value $kv.Value -NoNewline
}
Write-Output "[sdk layout ready]"

# --- platforms/android-37 via sdkmanager (now with a proper JAVA_HOME) ---
if (-not (Test-Path "$SDK\platforms\android-37\android.jar")) {
  if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Java\jdk-25.0.3' }
  & "$SDK\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root=$SDK "platforms;android-37" | Select-Object -Last 3
}

# --- project build ---
$proj = Join-Path $repo 'client-android\moonlight-android'
$sdkDir = $SDK.Replace('\', '\\').Replace(':', '\:')
Set-Content "$proj\local.properties" "sdk.dir=$sdkDir"
Set-Location $proj
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Java\jdk-25.0.3' }
$env:ANDROID_HOME = $SDK
& "$proj\gradlew.bat" --version | Select-Object -First 6
& "$proj\gradlew.bat" ":app:assembleNonRootRelease" 2>&1 | Select-Object -Last 25
