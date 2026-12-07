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
!define MUI_WELCOMEPAGE_TEXT "本向导把 PocaRemote Windows 被控端装到当前用户目录：Sunshine 串流运行时、账号代理、本地控制台（含 Web 界面与托盘）以及控制台自带的 Node 运行时。$\r$\n$\r$\n默认安装不需要管理员权限，也不会改动系统级设置；如果勾选「受保护服务模式」，安装程序会额外请求一次 UAC，以 SYSTEM 安装受保护服务；勾选「允许局域网直连」会再请求一次 UAC 写入 Windows 防火墙入站规则。装完从开始菜单启动「PocaRemote 控制台」，在控制台「设置」里填写自建账号服务地址并登录。"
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
; 用户勾选该组件即视为明确同意一次管理员授权：由 poca-launcher --install-service
; 通过 ShellExecuteEx("runas") 请求 UAC，并在 elevated PowerShell 里执行随包的
; tools\install-host-service.ps1。安装失败/取消 UAC 时只提示结果并继续安装控制台，
; 不再让用户去弹窗里手打命令。
; 该 Section 默认不勾选（Section /o）：不勾选时普通安装仍完全无 UAC。
Section /o "受保护服务模式（可选，安装时请求一次 UAC）" SEC_SERVICE
  ${If} ${Silent}
    DetailPrint "静默安装不请求管理员授权：跳过受保护服务。"
  ${Else}
    DetailPrint "正在请求管理员授权以安装受保护服务（UAC）…"
    ${If} ${FileExists} "${LAUNCHER}"
      ExecWait '"${LAUNCHER}" --install-service' $R0
      ${If} $R0 == 0
        DetailPrint "受保护服务已安装并启动。"
      ${ElseIf} $R0 == 1223
        MessageBox MB_OK|MB_ICONINFORMATION "已取消管理员授权，受保护服务未安装。$\r$\n$\r$\n控制台已经安装，仍会按普通权限运行；如需服务模式，请重新运行安装程序并保留「受保护服务模式」勾选。"
      ${Else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "受保护服务安装失败（退出码 $R0）。$\r$\n$\r$\n控制台已经安装，仍可按普通权限运行。可查看 %ProgramData%\PocaRemote\service.log，或重新运行安装程序重试。"
      ${EndIf}
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "安装目录缺少 poca-launcher.exe，无法请求管理员权限安装受保护服务。控制台仍会按普通权限运行。"
    ${EndIf}
  ${EndIf}
SectionEnd

; 局域网直连（可选）：
; Windows 防火墙默认丢弃入站，主控端就只能在账号服务中继上跑。勾选该组件由
; poca-launcher --allow-lan 请求一次 UAC，执行随包的 tools\host-firewall.ps1
; （只对专用网络、只对本产品的 sunshine.exe / pocahost-agent.exe 放行）。
; 该 Section 默认不勾选：不勾选时普通安装仍完全无 UAC，也能上线，只是没有直连。
Section /o "允许局域网直连（可选，安装时请求一次 UAC）" SEC_LAN
  ${If} ${Silent}
    DetailPrint "静默安装不请求管理员授权：跳过局域网直连放行。"
  ${Else}
    DetailPrint "正在请求管理员授权以放行局域网直连（UAC）…"
    ${If} ${FileExists} "${LAUNCHER}"
      ExecWait '"${LAUNCHER}" --allow-lan' $R0
      ${If} $R0 == 0
        WriteRegDWORD HKCU "${REGKEY}" "LanFirewall" 1
        DetailPrint "已放行局域网直连（Windows 防火墙入站规则，仅专用网络）。"
      ${ElseIf} $R0 == 1223
        MessageBox MB_OK|MB_ICONINFORMATION "已取消管理员授权，未放行局域网直连。$\r$\n$\r$\n控制台已经安装并能正常上线，只是主控端会走账号服务中继。需要直连时可重新运行安装程序并勾选该组件，或以管理员身份执行：$\r$\n$INSTDIR\tools\host-firewall.ps1 -Install"
      ${Else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "局域网直连放行失败（退出码 $R0）。$\r$\n$\r$\n控制台已经安装并能正常上线，只是主控端会走账号服务中继。可稍后以管理员身份执行：$\r$\n$INSTDIR\tools\host-firewall.ps1 -Install"
      ${EndIf}
    ${Else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "安装目录缺少 poca-launcher.exe，无法请求管理员权限放行局域网直连。"
    ${EndIf}
  ${EndIf}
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

  ; 可选 P1 受保护服务以 LocalSystem 运行、文件在 %ProgramFiles%。卸载时同样由
  ; poca-launcher --uninstall-service 请求一次 UAC；取消/失败则中止卸载，避免
  ; 留下「服务还在但用户态文件被删」的半卸载状态。
  ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\PocaHostSvc" "ImagePath"
  ${If} $0 != ""
    ${If} ${Silent}
      DetailPrint "检测到受保护服务；静默卸载不请求管理员授权，已中止。"
      SetErrorLevel 2
      Abort
    ${Else}
      DetailPrint "正在请求管理员授权以卸载受保护服务（UAC）…"
      ${If} ${FileExists} "${LAUNCHER}"
        ExecWait '"${LAUNCHER}" --uninstall-service' $R0
        ${If} $R0 == 0
          ; sc delete 后注册表键可能短暂残留，最多等 10 秒。
          StrCpy $R1 0
          serviceWait:
            ReadRegStr $0 HKLM "SYSTEM\CurrentControlSet\Services\PocaHostSvc" "ImagePath"
            ${If} $0 == ""
              Goto serviceGone
            ${EndIf}
            Sleep 500
            IntOp $R1 $R1 + 1
            ${If} $R1 < 20
              Goto serviceWait
            ${EndIf}
          MessageBox MB_OK|MB_ICONEXCLAMATION "受保护服务卸载后仍检测到服务注册，卸载未完成。请重新运行卸载程序。"
          Abort
          serviceGone:
          DetailPrint "受保护服务已卸载。"
        ${ElseIf} $R0 == 1223
          MessageBox MB_OK|MB_ICONINFORMATION "已取消管理员授权，受保护服务尚未卸载。$\r$\n$\r$\n请重新运行卸载程序并同意 UAC；控制台文件暂未删除。"
          Abort
        ${Else}
          MessageBox MB_OK|MB_ICONEXCLAMATION "受保护服务卸载失败（退出码 $R0）。$\r$\n$\r$\n卸载未完成，请查看 %ProgramData%\PocaRemote\service.log 或重新运行卸载程序。"
          Abort
        ${EndIf}
      ${Else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "安装目录缺少 poca-launcher.exe，无法请求管理员权限卸载受保护服务。请重新安装当前版本后再卸载。"
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; 局域网直连的入站规则只在安装时勾选 SEC_LAN 才会存在。撤销需要一次 UAC；
  ; 取消授权不阻断卸载（残留规则只指向即将被删除的 exe，不会影响其它程序）。
  ReadRegDWORD $0 HKCU "${REGKEY}" "LanFirewall"
  ${If} $0 == 1
    ${If} ${FileExists} "${LAUNCHER}"
      DetailPrint "正在撤销局域网直连的防火墙规则（UAC）…"
      ExecWait '"${LAUNCHER}" --deny-lan' $R0
      ${If} $R0 != 0
        DetailPrint "撤销局域网直连规则未完成（退出码 $R0）；可在管理员 PowerShell 里执行 tools\host-firewall.ps1 -Remove 清理。"
      ${EndIf}
    ${EndIf}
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
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_SERVICE} "可选 P1：勾选后安装程序会请求一次 UAC，以 SYSTEM 安装/启动受保护服务；卸载时同样请求一次 UAC。不勾选则控制台以普通权限运行 Sunshine。"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_LAN} "可选：勾选后安装程序会请求一次 UAC，写入 Windows 防火墙入站规则，让主控端在局域网内直连 Sunshine（不走账号服务中继）。只放行本产品程序，且只对专用网络生效。"
!insertmacro MUI_FUNCTION_DESCRIPTION_END
