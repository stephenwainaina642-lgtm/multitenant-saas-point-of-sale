"use strict";
// Finds new versions of the shop server and installs them ONLY after the owner agrees. Before installing it makes a backup and
// stops the database cleanly. Everything it needs from the outside (the updater library, dialogs, backup, stop) is passed in,
// so the flow can be tested without Electron or Windows (see updater-selftest.js).

const CHECK_FIRST_MS = 2 * 60_000;
const CHECK_EVERY_MS = 12 * 60 * 60_000;

function createUpdater({ autoUpdater, dialog, getWindow, backup, stopServer, markQuitting, log = () => {}, currentVersion }) {
  autoUpdater.autoDownload = false;          // never download without being asked
  autoUpdater.autoInstallOnAppQuit = false;  // never install behind the owner's back
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;

  let busy = false;
  let declinedVersion = "";
  const say = (options) => dialog.showMessageBox(getWindow(), options);

  async function installFlow(info) {
    try {
      await autoUpdater.downloadUpdate();
      await backup();
    } catch (e) {
      await say({ type: "error", message: "The update was not installed.", detail: `${(e && e.message) || e}\n\nYour shop is unchanged. You can try again from Help > Check for updates.` });
      return;
    }
    try {
      await stopServer();   // the installer replaces the files the database is using
      markQuitting();       // so the normal quit handler does not stop it a second time
      autoUpdater.quitAndInstall(true, true);
    } catch (e) {
      await say({ type: "error", message: "The update could not start.", detail: String((e && e.message) || e) + "\n\nRestart nexaPOS to carry on as before." });
    }
  }

  /** manual = the owner asked (Help menu): always answer. Automatic checks stay quiet unless there is something to install. */
  async function check(manual) {
    if (busy) return;
    busy = true;
    try {
      const result = await autoUpdater.checkForUpdates();
      const info = result && result.updateInfo;
      const newer = result && result.isUpdateAvailable !== false && info && info.version && info.version !== currentVersion;
      if (!newer) {
        if (manual) await say({ message: "nexaPOS is up to date.", detail: `You have version ${currentVersion}.` });
        return;
      }
      if (!manual && declinedVersion === info.version) return; // already said "later" for this one
      const choice = await say({
        type: "question", buttons: ["Install now", "Later"], defaultId: 1, cancelId: 1,
        message: `nexaPOS ${info.version} is ready to install.`,
        detail: "It takes about a minute. Your data is backed up first and nothing is lost. Tills will be offline while it installs, so choose a quiet moment.",
      });
      if (choice.response !== 0) { declinedVersion = info.version; return; }
      await installFlow(info);
    } catch (e) {
      log("update check failed: " + ((e && e.message) || e));
      if (manual) await say({ type: "warning", message: "Could not check for updates.", detail: "Check that this PC is online and try again." });
    } finally {
      busy = false;
    }
  }

  function start(timers = { setTimeout, setInterval }) {
    timers.setTimeout(() => void check(false), CHECK_FIRST_MS);
    timers.setInterval(() => void check(false), CHECK_EVERY_MS);
  }

  return { check, start };
}

module.exports = { createUpdater, CHECK_FIRST_MS, CHECK_EVERY_MS };
