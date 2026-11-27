; Custom NSIS steps (electron-builder include).
; electron-updater caches downloaded installers in %LOCALAPPDATA%\labeo-updater; remove them on uninstall.
!macro customUnInstall
  RMDir /r "$LOCALAPPDATA\labeo-updater"
!macroend
