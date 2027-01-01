; Al desinstalar se va también la tarea que sincroniza con Frame cerrada (src/sincronizar.rs).
!macro NSIS_HOOK_PREUNINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --sin-tarea'
!macroend
