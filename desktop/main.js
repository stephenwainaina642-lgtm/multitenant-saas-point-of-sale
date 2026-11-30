"use strict";
const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require("electron");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

// "server" edition (installed on the shop's main PC) also runs the shop's own database and server.
// "cloud" edition (default) only opens a nexaPOS address: the hosted site, or the shop's server PC.
const edition = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(process.resourcesPath, "edition.json"), "utf8")).edition === "server" ? "server" : "cloud"; }
  catch { return "cloud"; }
})();
const SERVER_PORT = 5000;

// https anywhere, or plain http only on this PC / the shop's own network (never the open internet).
function allowedAppUrl(u) {
  if (u.protocol === "https:") return true;
  if (u.protocol !== "http:") return false;
  const h = u.hostname;
  if (h === "localhost" || h === "127.0.0.1") return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) { const [a, b] = [Number(m[1]), Number(m[2])]; return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31); }
  return !h.includes(".") || h.endsWith(".local") || h.endsWith(".lan");
}
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === "IPv4" && !i.internal) out.push(`http://${i.address}:${SERVER_PORT}`);
  return out;
}

function loadAppUrl() {
  // Priority: environment variable, then a user override file, then the built-in config.
  let url = process.env.NEXAPOS_URL || "";
  try {
    const override = path.join(app.getPath("userData"), "config.json");
    if (!url && fs.existsSync(override)) url = JSON.parse(fs.readFileSync(override, "utf8")).appUrl || "";
  } catch { /* ignore bad override */ }
  if (!url) url = JSON.parse(fs.readFileSync(path.join(__dirname, "app-config.json"), "utf8")).appUrl;
  const parsed = new URL(url);
  if (!allowedAppUrl(parsed)) throw new Error("the address must be https, or a shop-network address such as http://192.168.1.10:5000");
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
function createWindow(appUrl, skipInitialLoad) {
  win = new BrowserWindow({
    width: 1366, height: 820, minWidth: 1024, minHeight: 640,
    backgroundColor: "#ffffff", title: "nexaPOS", show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  if (edition === "server") {
    win.on("close", (e) => {
      if (win.__confirmed) return;
      const c = dialog.showMessageBoxSync(win, { type: "warning", buttons: ["Keep running", "Close nexaPOS"], defaultId: 0, cancelId: 0, message: "Closing nexaPOS stops the shop server. Other tills will stop working until it is opened again." });
      if (c === 0) e.preventDefault(); else win.__confirmed = true;
    });
  }
  if (!skipInitialLoad) win.loadURL(appUrl.href);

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

let shopServer = null; // set in the server edition

// Where the shop's data lives: shared by every Windows user of the PC, and kept when the app is updated or removed.
function dataRoot() { return path.join(process.env.ProgramData || app.getPath("userData"), "nexaPOS", "data"); }

async function startShopServer() {
  const { startServer } = require("./server/runtime");
  const base = path.join(process.resourcesPath);
  const logFile = path.join(dataRoot(), "server.log");
  fs.mkdirSync(dataRoot(), { recursive: true });
  const log = (m) => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`); } catch { /* ignore */ } };
  shopServer = await startServer({
    dataRoot: dataRoot(), backendDir: path.join(base, "backend"), staticDir: path.join(base, "web"), port: SERVER_PORT,
    nodeBin: process.execPath, nodeEnv: { ELECTRON_RUN_AS_NODE: "1" }, log,
  });
}

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    ipcMain.handle("desktop:version", () => app.getVersion());
    ipcMain.handle("desktop:device-code", () => deviceCode());
    ipcMain.handle("desktop:edition", () => edition);
    ipcMain.handle("desktop:printers", async () => (win ? (await win.webContents.getPrintersAsync()).map((p) => ({ name: p.name, isDefault: p.isDefault })) : []));
    ipcMain.handle("desktop:set-url", (_e, raw) => {
      let u; try { u = new URL(String(raw).trim()); } catch { return { ok: false, message: "That is not a web address." }; }
      if (!allowedAppUrl(u)) return { ok: false, message: "Use https://..., or the shop server address such as http://192.168.1.10:5000" };
      fs.mkdirSync(app.getPath("userData"), { recursive: true });
      fs.writeFileSync(path.join(app.getPath("userData"), "config.json"), JSON.stringify({ appUrl: u.origin }));
      setTimeout(() => { app.relaunch(); app.exit(0); }, 200);
      return { ok: true };
    });

    const showAddresses = () => dialog.showMessageBox({ message: "Other tills in the shop open this address:\n\n" + (lanAddresses().join("\n") || "(no network found)") + "\n\nKeep this PC on while the shop is open." });
    const about = () => dialog.showMessageBox({ message: `nexaPOS ${edition === "server" ? "shop server" : "desktop"} ${app.getVersion()}\nDevice code: ${deviceCode()}` });
    const help = [{ label: "About nexaPOS", click: about }];
    if (edition === "server") help.unshift({ label: "Address for other tills", click: showAddresses });
    else help.unshift({ label: "Change server address", click: () => win && win.loadFile(path.join(__dirname, "connect.html")) });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "nexaPOS", submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => win && win.reload() },
        { label: "Full screen", role: "togglefullscreen" },
        { label: "Zoom in", role: "zoomIn" }, { label: "Zoom out", role: "zoomOut" }, { label: "Reset zoom", role: "resetZoom" },
        { type: "separator" }, { label: "Exit", role: "quit" } ] },
      { label: "Help", submenu: help },
    ]));

    if (edition === "server") {
      const appUrl = new URL(`http://localhost:${SERVER_PORT}`);
      createWindow(appUrl, true);
      win.loadFile(path.join(__dirname, "starting.html"));
      try { await startShopServer(); }
      catch (e) { dialog.showErrorBox("nexaPOS could not start the shop server", String(e.message) + "\n\nDetails are in " + path.join(dataRoot(), "server.log")); return app.quit(); }
      win.loadURL(appUrl.href);
      return;
    }
    let appUrl;
    try { appUrl = loadAppUrl(); } catch (e) { dialog.showErrorBox("nexaPOS", "The app address is not valid: " + e.message); return app.quit(); }
    createWindow(appUrl, false);
  });

  let quitting = false;
  app.on("before-quit", (e) => {
    if (!shopServer || quitting) return;
    e.preventDefault(); quitting = true;
    shopServer.stop().catch(() => {}).finally(() => app.exit(0));
  });
  app.on("window-all-closed", () => app.quit());
}
