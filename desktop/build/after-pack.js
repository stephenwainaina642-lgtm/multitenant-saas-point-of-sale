"use strict";
// electron-builder never copies folders named node_modules into extra resources, so the backend's libraries are
// copied in here, after packing. Without them the shop server program cannot start ("Cannot find package 'express'").
const fs = require("fs");
const path = require("path");

exports.default = async function afterPack(context) {
  const from = path.join(context.packager.projectDir, "stage", "backend", "node_modules");
  const to = path.join(context.appOutDir, "resources", "backend", "node_modules");
  if (!fs.existsSync(from)) throw new Error("stage/backend/node_modules is missing: stage the backend before building the server installer");
  fs.cpSync(from, to, { recursive: true });
  if (!fs.existsSync(path.join(to, "express", "package.json"))) throw new Error("backend libraries were not copied (express missing)");
};
