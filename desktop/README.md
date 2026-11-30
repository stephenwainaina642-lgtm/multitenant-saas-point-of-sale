# nexaPOS desktop (Windows) - stage 1

An Electron window that opens the hosted nexaPOS. It needs internet. It is NOT the offline version (that is stage 2).

What it adds over the browser: its own window and Start-menu/desktop icon, one copy at a time, links to other sites open in the normal browser, a "no internet" page with Try again, a device code (Help > About) for Phase 7 licences, and access to the list of printers.

## Build the installer (no tools needed on your PC)
1. GitHub > Actions > "Build Windows desktop app" > Run workflow (branch `upload-pos-app`).
2. When it is green, open the run and download the artifact `nexapos-windows-installer`. Inside is `nexaPOS Setup 0.1.0.exe`.

## Change the address it opens
Edit `desktop/app-config.json` (`appUrl`, must be https) and rebuild. For one PC only, put `{"appUrl":"https://..."}` in `%APPDATA%\nexapos-desktop\config.json`.

## Not done / not verified
- The installer was never run on Windows from the build sandbox. Test it on a real PC before giving it to a customer.
- Unsigned: Windows SmartScreen will warn "unknown publisher" until a code-signing certificate is added.
- Receipt printing uses the normal Windows print dialog. Silent printing to a thermal printer is not built yet.
- No auto-update yet.
