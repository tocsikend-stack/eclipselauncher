const fs = require('fs');
const path = require('path');

// Cloud database (Neon Postgres), shared with the launcher (table launcher_store).
const DB_FILE = path.join(__dirname, 'data', 'db.json');
const LAUNCHER_DB_FILE = 'C:/EclipseLauncher/.minecraft/eclipselauncher/db.json';
let sql = null;

function connectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (process.env.ECLIPSE_DATABASE_URL) return process.env.ECLIPSE_DATABASE_URL;
  for (const f of [DB_FILE, LAUNCHER_DB_FILE]) {
    try {
      const d = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (d && d.databaseUrl) return d.databaseUrl;
    } catch {}
  }
  return null;
}

function getSql() {
  if (sql) return sql;
  const url = connectionString();
  if (!url) return null;
  const { neon } = require('@neondatabase/serverless');
  sql = neon(url);
  return sql;
}

async function ensureTables() {
  const s = getSql();
  if (!s) return false;
  await s`CREATE TABLE IF NOT EXISTS launcher_store (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  return true;
}

async function loadJson(key) {
  const s = getSql();
  if (!s) return null;
  const rows = await s`SELECT value FROM launcher_store WHERE key = ${key}`;
  return rows && rows.length ? rows[0].value : null;
}

async function saveJson(key, value) {
  const s = getSql();
  if (!s) return false;
  await s`INSERT INTO launcher_store (key, value, updated_at) VALUES (${key}, ${JSON.stringify(value)}::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  return true;
}

module.exports = { getSql, ensureTables, loadJson, saveJson, connectionString };
