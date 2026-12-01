"use strict";
const assert = require("node:assert/strict");
const { createUpdater } = require("./updater");

function rig({ available = true, version = "0.3.0", choose = 0, failDownload = false, failBackup = false, failCheck = false } = {}) {
  const calls = [];
  const autoUpdater = {
    checkForUpdates: async () => { calls.push("check"); if (failCheck) throw new Error("offline"); return { isUpdateAvailable: available, updateInfo: { version } }; },
    downloadUpdate: async () => { calls.push("download"); if (failDownload) throw new Error("download broke"); },
    quitAndInstall: (silent, run) => calls.push(`install:${silent}:${run}`),
  };
  const dialog = { showMessageBox: async (_w, o) => { calls.push("dialog:" + o.message); return { response: o.buttons ? choose : 0 }; } };
  const u = createUpdater({
    autoUpdater, dialog, getWindow: () => null, currentVersion: "0.2.0",
    backup: async () => { calls.push("backup"); if (failBackup) throw new Error("disk full"); },
    stopServer: async () => calls.push("stop"), markQuitting: () => calls.push("quitting"),
  });
  return { u, calls, autoUpdater };
}

(async () => {
  // never downloads or installs by itself
  let r = rig(); assert.equal(r.autoUpdater.autoDownload, false); assert.equal(r.autoUpdater.autoInstallOnAppQuit, false); assert.equal(r.autoUpdater.allowDowngrade, false);

  // agrees: download, then backup, then stop, then install, in that order
  r = rig(); await r.u.check(false);
  assert.deepEqual(r.calls, ["check", "dialog:nexaPOS 0.3.0 is ready to install.", "download", "backup", "stop", "quitting", "install:true:true"]);

  // says later: nothing installed, and an automatic re-check does not nag about the same version
  r = rig({ choose: 1 }); await r.u.check(false); await r.u.check(false);
  assert.equal(r.calls.filter((c) => c.startsWith("dialog:")).length, 1); assert.ok(!r.calls.includes("download"));
  await r.u.check(true); // but asking by hand shows it again
  assert.equal(r.calls.filter((c) => c.startsWith("dialog:")).length, 2);

  // up to date: silent when automatic, answers when asked by hand
  r = rig({ available: false }); await r.u.check(false); assert.deepEqual(r.calls, ["check"]);
  r = rig({ available: false }); await r.u.check(true); assert.deepEqual(r.calls, ["check", "dialog:nexaPOS is up to date."]);
  r = rig({ version: "0.2.0" }); await r.u.check(false); assert.deepEqual(r.calls, ["check"]); // same version is not an update

  // offline: silent when automatic, a clear message when asked by hand
  r = rig({ failCheck: true }); await r.u.check(false); assert.deepEqual(r.calls, ["check"]);
  r = rig({ failCheck: true }); await r.u.check(true); assert.deepEqual(r.calls, ["check", "dialog:Could not check for updates."]);

  // download or backup fails: the server is NOT stopped and nothing installs
  for (const o of [{ failDownload: true }, { failBackup: true }]) {
    r = rig(o); await r.u.check(false);
    assert.ok(!r.calls.includes("stop") && !r.calls.some((c) => c.startsWith("install")), JSON.stringify(r.calls));
    assert.ok(r.calls.includes("dialog:The update was not installed."));
  }
  console.log("updater selftest passed");
})().catch((e) => { console.error(e); process.exit(1); });
