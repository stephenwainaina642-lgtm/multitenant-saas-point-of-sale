"use strict";
const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

function loadAppUrl() {
  // Priority: environment variable, then a user override file, then the built-in config.
  let url = process.env.NEXAPOS_URL || "";
  try {
    const override = path.join(app.getPath("userData"), "config.json");
    if (!url && fs.existsSync(override)) url = JSON.parse(fs.readFileSync(override, "utf8")).appUrl || "";
  } catch { /* ignore bad override */ }
  if (!url) url = JSON.parse(fs.readFileSync(path.join(__dirname, "app-config.json"), "utf8")).appUrl;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") throw new Error("appUrl must be https");
  return parsed;
}

// Stable per-machine code from the Windows MachineGuid, hashed so the raw id never leaves the PC.
function deviceCode() {
  let raw = "";
  try {
    if (process.platform === "win32") {
      const out = execFileSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], { encoding: "utf8" });
      raw = (out.match(/MachineGuid\s+REG_SZ\s+(\S+)/) || [])[1] || "";
    }
  } catch { /* fall through */ }
  if (!raw) {
    // Fallback: a random id stored once in the user data folder.
    const f = path.join(app.getPath("userData"), "device-id");
    try { raw = fs.readFileSync(f, "utf8"); } catch { raw = crypto.randomUUID(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, raw); }
  }
  const h = crypto.createHash("sha256").update("nexapos-device:" + raw).digest("hex").toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}`;
}

let win;
function createWindow(appUrl) {
  win = new BrowserWindow({
    width: 1366, height: 820, minWidth: 1024, minHeight: 640,
    backgroundColor: "#ffffff", title: "nexaPOS", show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  win.loadURL(appUrl.href);

  // Only the nexaPOS origin may load in the window; everything else opens in the default browser.
  const inApp = (u) => { try { return new URL(u).origin === appUrl.origin; } catch { return false; } };
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, u) => {
    if (u.startsWith("file:")) return;
    if (!inApp(u)) { e.preventDefault(); if (/^https?:/i.test(u)) shell.openExternal(u); }
  });
  win.webContents.on("did-fail-load", (_e, code, _d, failedUrl, isMain) => {
    if (!isMain || code === -3) return;
    win.loadFile(path.join(__dirname, "offline.html"), { query: { u: appUrl.href } });
  });
}

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    let appUrl;
    try { appUrl = loadAppUrl(); } catch (e) { dialog.showErrorBox("nexaPOS", "The app address is not valid: " + e.message); return app.quit(); }
    ipcMain.handle("desktop:version", () => app.getVersion());
    ipcMain.handle("desktop:device-code", () => deviceCode());
    ipcMain.handle("desktop:printers", async () => (win ? (await win.webContents.getPrintersAsync()).map((p) => ({ name: p.name, isDefault: p.isDefault })) : []));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "nexaPOS", submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => win && win.reload() },
        { label: "Full screen", role: "togglefullscreen" },
        { label: "Zoom in", role: "zoomIn" }, { label: "Zoom out", role: "zoomOut" }, { label: "Reset zoom", role: "resetZoom" },
        { type: "separator" }, { label: "Exit", role: "quit" } ] },
      { label: "Help", submenu: [{ label: "About nexaPOS", click: () => dialog.showMessageBox({ message: `nexaPOS desktop ${app.getVersion()}\nDevice code: ${deviceCode()}` }) }] },
    ]));
    createWindow(appUrl);
  });
  app.on("window-all-closed", () => app.quit());
}
