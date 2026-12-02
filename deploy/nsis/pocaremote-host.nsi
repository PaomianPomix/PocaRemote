; PocaRemote Windows 被控端安装包（按用户安装，无需管理员）
; 由 tools/build-host-package.ps1 调用：
;   makensis /DSTAGE=<封包目录> /DOUTDIR=<输出目录> /DVERSION=<x.y.z> /DVI_VERSION=<x.y.z.0> /DICON=<poca.ico> pocaremote-host.nsi
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef VI_VERSION
  !define VI_VERSION "0.0.0.0"
!endif
!ifndef STAGE
  !error "缺少 /DSTAGE=<封包目录>"
!endif
!ifndef OUTDIR
  !define OUTDIR "."
!endif
!ifndef ICON
  !define ICON "PocaRemote.ico"
!endif

!define APPNAME "PocaRemote 被控端"
!define REGKEY "Software\PocaRemote"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PocaRemote"
!define POWERSHELL "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
!define CONSOLE_ARGS '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\poca-console\start-console.ps1"'
!define STOP_ARGS '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\poca-console\start-console.ps1" -Stop'

Name "${APPNAME}"
OutFile "${OUTDIR}\PocaRemote-Host-${VERSION}-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\PocaRemote"
InstallDirRegKey HKCU "${REGKEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
SetDatablockOptimize on
BrandingText "PocaRemote · 自部署远程串流"
Icon "${ICON}"
UninstallIcon "${ICON}"
VIProductVersion "${VI_VERSION}"
VIAddVersionKey /LANG=0 "ProductName" "PocaRemote Host"
VIAddVersionKey /LANG=0 "FileDescription" "PocaRemote Windows 被控端安装包"
VIAddVersionKey /LANG=0 "CompanyName" "PocaRemote"
VIAddVersionKey /LANG=0 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "LegalCopyright" "GPL-3.0-or-later；上游 Sunshine 为 GPL-3.0-only"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "PocaRemote 被控端 ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "本向导把 PocaRemote Windows 被控端装到当前用户目录：Sunshine 串流运行时、账号代理、本地控制台（含 Web 界面与托盘）以及控制台自带的 Node 运行时。$\r$\n$\r$\n安装不需要管理员权限，也不会改动系统级设置。装完从开始菜单启动「PocaRemote 控制台」，在控制台「设置」里填写自建账号服务地址并登录。"
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchConsole
!define MUI_FINISHPAGE_RUN_TEXT "启动 PocaRemote 控制台"
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\README.txt"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "查看安装说明（README.txt）"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${STAGE}\LICENSE"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ; 只在用户没有显式用 /D 指定目录时，沿用上次的安装位置。
  ; NSIS 会先用 /D 覆盖 $INSTDIR，因此“仍等于默认值”就说明这次没传 /D。
  ReadRegStr $0 HKCU "${REGKEY}" "InstallDir"
  ${If} $0 != ""
  ${AndIf} $INSTDIR == "$LOCALAPPDATA\Programs\PocaRemote"
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Function LaunchConsole
  Exec '"${POWERSHELL}" ${CONSOLE_ARGS}'
FunctionEnd

Section "PocaRemote 被控端（必需）" SEC_CORE
  SectionIn RO
  ; 升级：先让正在运行的控制台优雅下线，避免覆盖被占用的文件。
  ${If} ${FileExists} "$INSTDIR\poca-console\start-console.ps1"
    DetailPrint "停止正在运行的控制台…"
    nsExec::ExecToLog '"${POWERSHELL}" ${STOP_ARGS}'
    Pop $0
  ${EndIf}

  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\PocaRemote"
  CreateShortCut "$SMPROGRAMS\PocaRemote\PocaRemote 控制台.lnk" "${POWERSHELL}" '${CONSOLE_ARGS}' "$INSTDIR\PocaRemote.ico" 0
  CreateShortCut "$SMPROGRAMS\PocaRemote\停止被控端.lnk" "${POWERSHELL}" '${STOP_ARGS}' "$INSTDIR\PocaRemote.ico" 0
  CreateShortCut "$SMPROGRAMS\PocaRemote\使用说明.lnk" "$INSTDIR\README.txt"
  CreateShortCut "$SMPROGRAMS\PocaRemote\卸载 PocaRemote.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${REGKEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REGKEY}" "Version" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "PocaRemote"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\PocaRemote.ico"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" "$0"
SectionEnd

Section "桌面快捷方式" SEC_DESKTOP
  CreateShortCut "$DESKTOP\PocaRemote 控制台.lnk" "${POWERSHELL}" '${CONSOLE_ARGS}' "$INSTDIR\PocaRemote.ico" 0
SectionEnd

Section "开机时自动启动控制台" SEC_AUTOSTART
  CreateShortCut "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\PocaRemote 控制台.lnk" "${POWERSHELL}" '${CONSOLE_ARGS}' "$INSTDIR\PocaRemote.ico" 0
SectionEnd

Section "Uninstall"
  ; 若控制台仍在运行，先优雅下线（静默卸载时同样适用）。
  ${If} ${FileExists} "$INSTDIR\poca-console\start-console.ps1"
    nsExec::ExecToLog '"${POWERSHELL}" ${STOP_ARGS}'
    Pop $0
  ${EndIf}

  Delete "$DESKTOP\PocaRemote 控制台.lnk"
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\PocaRemote 控制台.lnk"
  Delete "$SMPROGRAMS\PocaRemote\PocaRemote 控制台.lnk"
  Delete "$SMPROGRAMS\PocaRemote\停止被控端.lnk"
  Delete "$SMPROGRAMS\PocaRemote\使用说明.lnk"
  Delete "$SMPROGRAMS\PocaRemote\卸载 PocaRemote.lnk"
  RMDir "$SMPROGRAMS\PocaRemote"

  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "${REGKEY}"

  RMDir /r "$INSTDIR"

  ${IfNot} ${Silent}
    MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除本机的控制台数据与设备凭据？$\r$\n$\r$\n$LOCALAPPDATA\PocaRemote$\r$\n$\r$\n选择「否」会保留它们，方便以后重新安装后继续使用同一个设备身份。" IDNO KeepData
    RMDir /r "$LOCALAPPDATA\PocaRemote"
    KeepData:
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_CORE} "Sunshine 运行时、账号代理、本地控制台与自带 Node 运行时（必需）。"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_DESKTOP} "在桌面创建「PocaRemote 控制台」快捷方式。"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_AUTOSTART} "登录 Windows 后自动启动控制台与托盘（不打开主界面以外的窗口）。"
!insertmacro MUI_FUNCTION_DESCRIPTION_END
