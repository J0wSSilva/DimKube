; NSIS hooks for the DimKube installer (Tauri `bundle.windows.nsis.installerHooks`).
;
; F-3 of M14-06: the uninstaller removed the program but left THIRD-PARTY-NOTICES.txt in the
; install folder. The installer copies it there as a bundle resource (scripts/release/package.mjs)
; and Tauri's uninstaller does not list it, so it is deleted here, after the files Tauri knows
; and before the (empty) install folder is removed. Keep the name in sync with NOTICES_NAME in
; scripts/release/targets.mjs; tests/ci/release.test.mjs checks that they match.
!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$INSTDIR\THIRD-PARTY-NOTICES.txt"
!macroend
