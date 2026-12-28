!macro AiTermInvokeRuntimeScript mode suffix
  InitPluginsDir
  File /oname=$PLUGINSDIR\stop-aiterm-runtime.ps1 "${TAURIDIR}\nsis\stop-aiterm-runtime.ps1"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 aiterm_pwsh_fallback_${suffix}
    nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-aiterm-runtime.ps1" -Mode ${mode}'
    Goto aiterm_pwsh_done_${suffix}
  aiterm_pwsh_fallback_${suffix}:
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-aiterm-runtime.ps1" -Mode ${mode}'
  aiterm_pwsh_done_${suffix}:
  Pop $0
  Pop $1
!macroend

!macro AiTermPrepareInstall id verb
  System::Call 'Kernel32::GetCurrentProcessId()i .r2'
  System::Call 'Kernel32::SetEnvironmentVariable(t "AITERM_INSTALLER_PID", t "$2")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "AITERM_INSTALL_DIR", t "$INSTDIR")'
  !insertmacro AiTermInvokeRuntimeScript "Check" "${id}_check"
  ${If} $0 == 2
    DetailPrint "aiTerm is running: $1"
    IfSilent aiterm_confirm_${id}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "aiTerm 正在运行。${verb}将关闭 aiTerm 及其后台终端会话，是否继续？" IDOK aiterm_confirm_${id} IDCANCEL aiterm_cancel_${id}
    aiterm_cancel_${id}:
      Abort "aiTerm is running; ${verb} cancelled."
    aiterm_confirm_${id}:
    !insertmacro AiTermInvokeRuntimeScript "Stop" "${id}_stop"
    ${If} $0 != 0
      DetailPrint "aiTerm processes are still running: $1"
      IfSilent aiterm_stop_failed_${id}
        MessageBox MB_ICONSTOP|MB_OK "无法关闭正在运行的 aiTerm 进程。请先完全退出 aiTerm（包括系统托盘中的实例）后重试。$\r$\n$1"
      aiterm_stop_failed_${id}:
      Abort "aiTerm processes are still running: $1"
    ${EndIf}
  ${ElseIf} $0 != 0
    DetailPrint "failed to inspect aiTerm processes: $1"
    IfSilent aiterm_check_failed_${id}
      MessageBox MB_ICONSTOP|MB_OK "无法检查 aiTerm 运行状态。请手动退出 aiTerm 后重试。$\r$\n$1"
    aiterm_check_failed_${id}:
    Abort "failed to inspect aiTerm processes: $1"
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro AiTermPrepareInstall "preinstall" "重新安装"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro AiTermPrepareInstall "preuninstall" "卸载"
!macroend
