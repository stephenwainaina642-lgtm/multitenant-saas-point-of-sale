"use strict";
// Backups of the shop database, without pg_dump (the bundled PostgreSQL does not ship it).
//  - A backup is ONE consistent snapshot (a single read-only transaction), so it is safe while tills are selling.
//  - File: gzip of framed COPY data + a SHA-256 of everything, checked before a restore is allowed to touch anything.
//  - A restore loads into a NEW database and only then swaps names. The old database is kept (renamed), never dropped.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { once } = require("events");
const { Client } = require("pg");
const { to: copyTo, from: copyFrom } = require("pg-copy-streams");
const { migrate } = require("./migrate");

const MAGIC = "NEXAPOS-BACKUP-1";
const q = (id) => '"' + String(id).replace(/"/g, '""') + '"';

function frame(type, payload) {
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const h = Buffer.alloc(5); h.write(type, 0, "latin1"); h.writeUInt32BE(b.length, 1);
  return Buffer.concat([h, b]);
}

async function createBackup({ conn, file, appVersion = "", migrationsDir }) {
  const client = new Client(conn);
  await client.connect();
  const tmp = file + ".partial";
  const out = fs.createWriteStream(tmp);
  const gz = zlib.createGzip({ level: 6 });
  gz.pipe(out);
  const hash = crypto.createHash("sha256");
  const write = async (type, payload) => { const f = frame(type, payload); hash.update(f); if (!gz.write(f)) await once(gz, "drain"); };
  try {
    await client.query("begin isolation level repeatable read read only");
    const mig = await client.query("select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by migration_name");
    const tables = (await client.query(
      "select tablename from pg_tables where schemaname = 'public' and tablename <> '_prisma_migrations' order by tablename")).rows.map((r) => r.tablename);
    await write("M", JSON.stringify({ magic: MAGIC, createdAt: new Date().toISOString(), appVersion, migrations: mig.rows.map((r) => r.migration_name), tables }));
    const counts = {};
    for (const t of tables) {
      const cols = (await client.query("select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by ordinal_position", [t])).rows.map((r) => r.column_name);
      await write("T", JSON.stringify({ table: t, columns: cols }));
      const stream = client.query(copyTo(`copy ${q(t)} (${cols.map(q).join(",")}) to stdout`));
      let n = 0;
      for await (const chunk of stream) { await write("D", chunk); n += chunk.length; }
      await write("E", "");
      counts[t] = n;
    }
    await client.query("commit");
    const digest = hash.digest();
    gz.write(frame("H", digest)); // the hash frame itself is not part of the hash
    gz.end();
    await once(out, "finish");
    fs.renameSync(tmp, file);
    return { file, tables: tables.length, bytes: fs.statSync(file).size };
  } catch (e) {
    gz.destroy(); out.destroy(); try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  } finally { await client.end().catch(() => {}); }
}

/** Reads a backup file as frames. Yields {type, payload}. Throws on a damaged file. */
async function* readFrames(file) {
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  let buf = Buffer.alloc(0);
  for await (const chunk of input) {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 5) {
      const len = buf.readUInt32BE(1);
      if (buf.length < 5 + len) break;
      yield { type: buf.toString("latin1", 0, 1), payload: buf.subarray(5, 5 + len), raw: buf.subarray(0, 5 + len) };
      buf = buf.subarray(5 + len);
    }
  }
  if (buf.length) throw new Error("The backup file is cut short.");
}

/** Checks the whole file without touching any database. Returns its description. */
async function verifyBackup(file) {
  const hash = crypto.createHash("sha256");
  let meta = null, sawHash = false;
  try {
    for await (const f of readFrames(file)) {
      if (f.type === "H") { if (!hash.copy().digest().equals(f.payload)) throw new Error("The backup file is damaged (checksum does not match)."); sawHash = true; continue; }
      if (sawHash) throw new Error("The backup file has extra data after its checksum.");
      hash.update(f.raw);
      if (f.type === "M") meta = JSON.parse(f.payload.toString("utf8"));
    }
  } catch (e) { if (/damaged|cut short|extra data/.test(e.message)) throw e; throw new Error("This is not a nexaPOS backup file, or it is damaged."); }
  if (!meta || meta.magic !== MAGIC || !sawHash) throw new Error("This is not a complete nexaPOS backup file.");
  return meta;
}

/**
 * Loads a backup into a brand-new database and swaps it in. conn has no database; the app server must be stopped
 * (no connections to `liveDb`). The old database is renamed to <liveDb>_before_restore_<stamp>, never dropped.
 */
async function restoreBackup({ conn, file, liveDb, migrationsDir, log = () => {} }) {
  const meta = await verifyBackup(file);
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  const fresh = `${liveDb}_restoring_${stamp}`;
  const admin = new Client({ ...conn, database: "postgres" });
  await admin.connect();
  const known = new Set(require("fs").readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name));
  const unknown = meta.migrations.filter((m) => !known.has(m));
  if (unknown.length) { await admin.end(); throw new Error("This backup was made by a newer nexaPOS than the one installed. Install the newer version first."); }
  await admin.query(`create database ${q(fresh)}`);
  try {
    const db = new Client({ ...conn, database: fresh });
    await db.connect();
    try {
      // Same structure the backup had, then its data, then any newer structure changes.
      await migrate(db, migrationsDir, log, new Set(meta.migrations));
      await db.query("begin");
      // Some migrations insert starter rows; the backup is the complete truth, so start from empty tables.
      const all = (await db.query("select tablename from pg_tables where schemaname='public' and tablename <> '_prisma_migrations'")).rows.map((r) => q(r.tablename));
      if (all.length) await db.query(`truncate table ${all.join(", ")} restart identity cascade`);
      await db.query("set local session_replication_role = replica"); // load in any order, as the data was already consistent
      let cur = null, stream = null;
      const finish = async () => { if (stream) { stream.end(); await once(stream, "finish"); stream = null; } };
      for await (const f of readFrames(file)) {
        if (f.type === "T") { await finish(); cur = JSON.parse(f.payload.toString("utf8")); stream = db.query(copyFrom(`copy ${q(cur.table)} (${cur.columns.map(q).join(",")}) from stdin`)); }
        else if (f.type === "D") { if (!stream.write(f.payload)) await once(stream, "drain"); }
        else if (f.type === "E") await finish();
      }
      await finish();
      const seqs = await db.query(`select c.table_name t, c.column_name col, pg_get_serial_sequence(quote_ident(c.table_name), c.column_name) seq
        from information_schema.columns c where c.table_schema='public' and pg_get_serial_sequence(quote_ident(c.table_name), c.column_name) is not null`);
      for (const s of seqs.rows) await db.query(`select setval($1, coalesce((select max(${q(s.col)}) from ${q(s.t)}), 0) + 1, false)`, [s.seq]);
      await db.query("commit");
      await migrate(db, migrationsDir, log); // bring an older backup up to this version
    } finally { await db.end().catch(() => {}); }
    const old = `${liveDb}_before_restore_${stamp}`;
    await admin.query(`alter database ${q(liveDb)} rename to ${q(old)}`);
    try { await admin.query(`alter database ${q(fresh)} rename to ${q(liveDb)}`); }
    catch (e) { await admin.query(`alter database ${q(old)} rename to ${q(liveDb)}`); throw e; } // put the shop's data back
    return { previousDatabase: old, tables: meta.tables.length };
  } catch (e) {
    await admin.query(`drop database if exists ${q(fresh)}`).catch(() => {}); // only the half-built copy, never live data
    throw e;
  } finally { await admin.end().catch(() => {}); }
}

/** Keeps the newest `keep` automatic backups in a folder; touches only files this app named. */
function pruneBackups(dir, keep = 30) {
  const files = fs.readdirSync(dir).filter((f) => /^nexapos-backup-\d{8}-\d{6}\.nxb$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - keep))) fs.unlinkSync(path.join(dir, f));
}

function backupName(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `nexapos-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.nxb`;
}

module.exports = { createBackup, verifyBackup, restoreBackup, pruneBackups, backupName };
