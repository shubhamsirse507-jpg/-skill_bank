import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { env } from '../config/env.js';

const require = createRequire(import.meta.url);
let dbInstance = null;

/**
 * Open a synchronous SQLite connection.
 * Prefers better-sqlite3 when its native addon is available, and falls back
 * to Node's built-in node:sqlite (DatabaseSync) when native compilation is unavailable.
 */
function openSqliteConnection(dbPath) {
  try {
    const BetterSqlite3 = require('better-sqlite3');
    const db = new BetterSqlite3(dbPath);
    return { db, driver: 'better-sqlite3' };
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbPath);
    return { db, driver: 'node:sqlite' };
  }
}

/**
 * Initialize and return the singleton SQLite database connection.
 * Creates the parent data directory and schema tables on first startup.
 */
export function getDatabase() {
  if (dbInstance) {
    return dbInstance;
  }

  fs.mkdirSync(path.dirname(env.dbPath), { recursive: true });

  const { db, driver } = openSqliteConnection(env.dbPath);
  if (driver !== 'better-sqlite3') {
    console.log(`[DB] Using built-in ${driver} driver (better-sqlite3 native addon unavailable).`);
  }

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      host_user_id TEXT NOT NULL,
      max_participants INTEGER NOT NULL DEFAULT 10,
      is_locked INTEGER NOT NULL DEFAULT 0,
      waiting_room_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (host_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_rooms_host ON rooms(host_user_id);
  `);

  dbInstance = db;
  return dbInstance;
}

/**
 * Verify SQLite connectivity for health probes and startup checks.
 */
export function checkDatabaseHealth() {
  try {
    const db = getDatabase();
    db.prepare('SELECT 1 AS ok').get();
    return true;
  } catch {
    return false;
  }
}

/**
 * Close the database handle during graceful server shutdown.
 */
export function closeDatabase() {
  if (!dbInstance) {
    return;
  }
  try {
    dbInstance.close();
  } catch {
    // Ignore close errors during shutdown.
  }
  dbInstance = null;
}
