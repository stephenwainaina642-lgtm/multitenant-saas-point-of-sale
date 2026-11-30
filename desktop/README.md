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

## Shop server edition (offline install, stage 2 step 1)
GitHub > Actions > "Build Windows desktop app" > Run workflow builds two installers: `nexapos-windows-installer` (till/online) and `nexapos-server-installer` (nexaPOS Server).
- Install **nexaPOS Server** on the shop's main PC. First start takes about a minute. Allow Windows Firewall on the **private** network when asked.
- Help > Address for other tills shows `http://<PC address>:5000`.
- On the other PCs install the normal nexaPOS app, then Help > Change server address and type that address.
- Data lives in `C:\ProgramData\nexaPOS\data` (log: `server.log`). Uninstalling keeps it.
- Not verified on Windows yet: test on two real PCs before selling.
- Backups menu (server edition): Back up now, Backup folder..., Open backup folder, Restore from a backup... A daily backup runs automatically. Point the folder at a USB drive, or copy the files elsewhere: a backup on the same PC does not survive a broken disk.
