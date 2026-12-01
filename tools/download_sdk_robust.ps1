# Robust SDK downloads: curl with resume + retry loop (tencent mirror).
$sdk = Join-Path $PSScriptRoot 'android-sdk'
New-Item -ItemType Directory -Force -Path $sdk | Out-Null
$files = @(
  @{u="https://mirrors.cloud.tencent.com/AndroidSDK/commandlinetools-win-13114758_latest.zip"; o=(Join-Path $sdk 'cmdline-tools.zip')},
  @{u="https://mirrors.cloud.tencent.com/AndroidSDK/android-ndk-r29-windows.zip"; o=(Join-Path $sdk 'ndk.zip')},
  @{u="https://mirrors.cloud.tencent.com/AndroidSDK/platform-tools-latest-windows.zip"; o=(Join-Path $sdk 'platform-tools.zip')}
)
foreach($f in $files){
  $t0 = Get-Date
  do {
    & curl.exe -L -C - --retry 20 --retry-delay 2 --retry-all-errors -sS -o $f.o $f.u
    $rc = $LASTEXITCODE
    if ($rc -ne 0) { Write-Output "retrying $([System.IO.Path]::GetFileName($f.o)) rc=$rc" ; Start-Sleep 3 }
  } while ($rc -ne 0)
  $dt = ((Get-Date) - $t0).TotalSeconds
  $mb = [math]::Round((Get-Item $f.o).Length/1MB,1)
  Write-Output ("DONE {0}  {1} MB  {2:N0}s  ~{3:N1} MB/s" -f (Split-Path $f.o -Leaf), $mb, $dt, ($mb/$dt))
}
Write-Output "ALL-SDK-DOWNLOADS-COMPLETE"
