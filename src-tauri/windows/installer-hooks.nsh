!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\amalgative-redline" "" "URL:Amalgative Redline Protocol"
  WriteRegStr HKCU "Software\Classes\amalgative-redline" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\amalgative-redline\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\amalgative-redline\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\amalgative-redline"
!macroend
