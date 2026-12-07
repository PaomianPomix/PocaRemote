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
; 正常入口是安装根目录的 poca-launcher.exe（GUI 子系统，CreateProcess(CREATE_NO_WINDOW)
; 起 poca-console\start-console.ps1，不创建控制台窗口）。POWERSHELL/STOP_ARGS 只用于
; 升级/卸载时清理「还没有启动器」的旧安装。
!define POWERSHELL "$WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
; 旧版 start-console.ps1 在 -Stop 时也会自提权；-NoElevate 让升级/静默卸载不弹 UAC，
; 新版本脚本的 -Stop 本身也不再提权。
!define STOP_ARGS '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\poca-console\start-console.ps1" -NoElevate -Stop'
!define LAUNCHER "$INSTDIR\poca-launcher.exe"
!define LAUNCHER_OPEN "--open"
!define LAUNCHER_STOP "--stop"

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
  ; 安装完成页与快捷方式一样走静默启动器：不是 powershell.exe，避免可见控制台。
  Exec '"${LAUNCHER}" ${LAUNCHER_OPEN}'
FunctionEnd

Section "PocaRemote 被控端（必需）" SEC_CORE
  SectionIn RO
  ; 升级：先让正在运行的控制台优雅下线，避免覆盖被占用的文件。
  ; 旧安装还没有 poca-launcher.exe，退回旧的 PowerShell 调用（-NoElevate -Stop 不弹 UAC）。
  ${If} ${FileExists} "${LAUNCHER}"
    DetailPrint "停止正在运行的控制台…"
    nsExec::ExecToLog '"${LAUNCHER}" ${LAUNCHER_STOP}'
    Pop $0
  ${ElseIf} ${FileExists} "$INSTDIR\poca-console\start-console.ps1"
    DetailPrint "停止正在运行的控制台…"
    nsExec::ExecToLog '"${POWERSHELL}" ${STOP_ARGS}'
    Pop $0
  ${EndIf}

  ; 旧版本默认创建了「启动」文件夹快捷方式，这是登录时弹 UAC 的来源。
  ; 只在安装包里去掉 Section 不会清理已存在的旧快捷方式，因此升级时显式删除。
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\PocaRemote 控制台.lnk"

  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\PocaRemote"
  CreateShortCut "$SMPROGRAMS\PocaRemote\PocaRemote 控制台.lnk" "${LAUNCHER}" "${LAUNCHER_OPEN}" "$INSTDIR\PocaRemote.ico" 0
  CreateShortCut "$SMPROGRAMS\PocaRemote\停止被控端.lnk" "${LAUNCHER}" "${LAUNCHER_STOP}" "$INSTDIR\PocaRemote.ico" 0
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
  CreateShortCut "$DESKTOP\PocaRemote 控制台.lnk" "${LAUNCHER}" "${LAUNCHER_OPEN}" "$INSTDIR\PocaRemote.ico" 0
SectionEnd

; 受保护服务模式（可选，P1）：
; 安全约束：安装包**不会**从用户可写目录（$INSTDIR 在 %LOCALAPPDATA%）自动 runas/提权任何
; 脚本或 exe —— 否则恶意程序可替换脚本并在下一次安装时拿到管理员权限。这里只展示手动
; 安装指引；真正的服务安装由用户在管理员终端显式执行 tools\install-host-service.ps1。
; 该 Section 默认不勾选（Section /o），不会给普通安装带来 UAC。
Section /o "受保护服务模式（可选，需管理员手动安装）" SEC_SERVICE
  DetailPrint "受保护服务模式需要管理员手动安装（安装包不会自动提权）"
  MessageBox MB_OK|MB_ICONINFORMATION "受保护服务（PocaHostSvc）是可选的 P1 增强，安装包不会自动提权安装它。$\r$\n$\r$\n如需要（SYSTEM + 控制台会话运行 Sunshine），请在管理员 PowerShell 中手动执行：$\r$\n$\r$\n  powershell.exe -NoProfile -ExecutionPolicy Bypass -File $\"$INSTDIR\tools\install-host-service.ps1$\" -SourceDir $\"$INSTDIR$\"$\r$\n$\r$\n不安装时控制台仍按旧方式以当前用户权限运行 Sunshine，功能不受影响。$\r$\nUAC 画面串流还需要 P3 的 Winlogon 采集/输入（本轮未实现）。"
SectionEnd

; 「开机时自动启动控制台」不再由安装包创建启动文件夹快捷方式：旧版那条快捷方式不带
; -NoElevate，登录时会直接弹 UAC 并卡在安全桌面。开机自启统一由控制台「设置 →
; 开机自启」写 HKCU Run（优先指向 poca-launcher.exe --autostart，不弹 UAC）。

Section "Uninstall"
  ; 若控制台仍在运行，先优雅下线（静默卸载时同样适用）。
  ${If} ${FileExists} "${LAUNCHER}"
    nsExec::ExecToLog '"${LAUNCHER}" ${LAUNCHER_STOP}'
    Pop $0
  ${ElseIf} ${FileExists} "$INSTDIR\poca-console\start-console.ps1"
    nsExec::ExecToLog '"${POWERSHELL}" ${STOP_ARGS}'
    Pop $0
  ${EndIf}

  ; 可选 P1 受保护服务以 LocalSystem 运行、文件在 %ProgramFiles%，只能由管理员卸载。
  ; 卸载器不自动提权；发现服务时提示先手动卸载，并把「继续卸载用户态控制台」作为显式选择。
  ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\PocaHostSvc" "ImagePath"
  ${If} $0 != ""
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "检测到受保护服务 PocaHostSvc（以 SYSTEM 运行）。$\r$\n$\r$\n建议先点「取消」，在管理员 PowerShell 中卸载服务后再重新运行卸载程序：$\r$\n  powershell.exe -NoProfile -ExecutionPolicy Bypass -File $\"$INSTDIR\tools\install-host-service.ps1$\" -Uninstall$\r$\n$\r$\n若选择「确定」继续，将只卸载当前用户的控制台（受保护服务与 %ProgramFiles%\PocaRemote 会保留，需稍后手动清理）。" IDOK +2
    Abort
  ${EndIf}

  Delete "$DESKTOP\PocaRemote 控制台.lnk"
  Delete "$APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\PocaRemote 控制台.lnk"
  Delete "$SMPROGRAMS\PocaRemote\PocaRemote 控制台.lnk"
  Delete "$SMPROGRAMS\PocaRemote\停止被控端.lnk"
  Delete "$SMPROGRAMS\PocaRemote\使用说明.lnk"
  Delete "$SMPROGRAMS\PocaRemote\卸载 PocaRemote.lnk"
  RMDir "$SMPROGRAMS\PocaRemote"

  ; 控制台「设置 → 开机自启」写的 HKCU Run 值也一并清掉，否则卸载后会留下失效自启项。
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "PocaConsole"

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
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_CORE} "Sunshine 运行时、账号代理、本地控制台、静默启动器与自带 Node 运行时（必需）。"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_DESKTOP} "在桌面创建「PocaRemote 控制台」快捷方式（经 poca-launcher.exe 静默启动）。"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_SERVICE} "可选 P1：显示受保护服务的手动安装命令。安装包不会自动提权；需要时由用户在管理员终端运行 tools\install-host-service.ps1。"
!insertmacro MUI_FUNCTION_DESCRIPTION_END
