"use strict";
const { contextBridge, ipcRenderer } = require("electron");
// Small, read-only surface for the web app. The app can detect it is inside the desktop shell.
contextBridge.exposeInMainWorld("nexaDesktop", {
  isDesktop: true,
  version: () => ipcRenderer.invoke("desktop:version"),
  deviceCode: () => ipcRenderer.invoke("desktop:device-code"),
  printers: () => ipcRenderer.invoke("desktop:printers"),
});
contextBridge.exposeInMainWorld("nexaDesktopSetup", { setUrl: (u) => ipcRenderer.invoke("desktop:set-url", u) });
