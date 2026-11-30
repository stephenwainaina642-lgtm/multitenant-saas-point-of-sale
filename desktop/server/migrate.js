"use strict";
// Applies prisma/migrations/*/migration.sql with the same bookkeeping table Prisma uses (_prisma_migrations),
// so the Prisma tools still understand the database. Additive only: it never drops, resets or edits anything.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

async function migrate(client, migrationsDir, log = () => {}, only = null) {
  await client.query(`create table if not exists _prisma_migrations (
    id varchar(36) primary key not null, checksum varchar(64) not null, finished_at timestamptz,
    migration_name varchar(255) not null, logs text, rolled_back_at timestamptz,
    started_at timestamptz not null default now(), applied_steps_count integer not null default 0)`);

  const names = fs.readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(migrationsDir, d.name, "migration.sql")))
    .map((d) => d.name).sort()
    .filter((n) => !only || only.has(n));

  const { rows } = await client.query(`select migration_name, checksum, finished_at, rolled_back_at from _prisma_migrations`);
  const applied = new Map(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => [r.migration_name, r.checksum]));
  const unfinished = rows.filter((r) => !r.finished_at && !r.rolled_back_at);
  if (unfinished.length) throw new Error(`Migration ${unfinished[0].migration_name} did not finish earlier. Not touching the data: contact nexaPOS support.`);

  // A database that is newer than this app must not be opened by older code.
  const known = new Set(fs.readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name));
  for (const name of applied.keys()) if (!known.has(name)) throw new Error(`The database has a change (${name}) that this version of nexaPOS does not know. Install the newer version.`);

  let count = 0;
  for (const name of names) {
    const sql = fs.readFileSync(path.join(migrationsDir, name, "migration.sql"), "utf8");
    const checksum = crypto.createHash("sha256").update(sql).digest("hex");
    if (applied.has(name)) {
      if (applied.get(name) !== checksum) throw new Error(`Migration ${name} was changed after it was applied. Not touching the data: contact nexaPOS support.`);
      continue;
    }
    log(`applying ${name}`);
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query(
        `insert into _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count) values ($1,$2,$3,now(),1)`,
        [crypto.randomUUID(), checksum, name]);
      await client.query("commit");
      count++;
    } catch (e) {
      await client.query("rollback").catch(() => {});
      throw new Error(`Migration ${name} failed and was undone: ${e.message}`);
    }
  }
  return { applied: count, total: names.length };
}

/** Names of migrations not yet applied, and how many are already applied (0 = a brand-new database). */
async function pendingMigrations(client, migrationsDir) {
  const names = fs.readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(migrationsDir, d.name, "migration.sql"))).map((d) => d.name).sort();
  const has = await client.query("select to_regclass('public._prisma_migrations') as t");
  if (!has.rows[0].t) return { pending: names, applied: 0 };
  const { rows } = await client.query("select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null");
  const done = new Set(rows.map((r) => r.migration_name));
  return { pending: names.filter((n) => !done.has(n)), applied: done.size };
}

module.exports = { migrate, pendingMigrations };
