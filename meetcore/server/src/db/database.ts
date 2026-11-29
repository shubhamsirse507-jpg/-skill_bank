import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { env } from '../config/env.js';

export interface SqlStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
}

export interface SqlDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

const require = createRequire(import.meta.url);
let dbInstance: SqlDatabase | null = null;

/**
 * Open a synchronous SQLite connection using Node's built-in node:sqlite (zero compiler
 * required on Windows) or better-sqlite3 if an optional native addon is present.
 */
function openSqliteDriver(dbPath: string): { db: SqlDatabase; driver: string } {
  try {
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (filePath: string) => SqlDatabase;
    };
    return { db: new DatabaseSync(dbPath), driver: 'node:sqlite' };
  } catch {
    const BetterSqlite3 = require('better-sqlite3') as new (filePath: string) => SqlDatabase;
    return { db: new BetterSqlite3(dbPath), driver: 'better-sqlite3' };
  }
}

/**
 * Return the singleton database handle, creating the schema on first boot.
 */
export function getDatabase(): SqlDatabase {
  if (dbInstance) {
    return dbInstance;
  }

  fs.mkdirSync(path.dirname(env.dbPath), { recursive: true });
  const { db, driver } = openSqliteDriver(env.dbPath);

  console.log(`[DB] Connected (${driver}) -> ${env.dbPath}`);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      calling_enabled INTEGER NOT NULL DEFAULT 1,
      default_max_participants INTEGER NOT NULL DEFAULT 20,
      default_max_duration_minutes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      host_user_id TEXT NOT NULL,
      max_participants INTEGER NOT NULL DEFAULT 20,
      max_duration_minutes INTEGER NOT NULL DEFAULT 0,
      scheduled_at TEXT,
      is_locked INTEGER NOT NULL DEFAULT 0,
      waiting_room_enabled INTEGER NOT NULL DEFAULT 0,
      is_closed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (host_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_rooms_code ON rooms(code);
    CREATE INDEX IF NOT EXISTS idx_rooms_host ON rooms(host_user_id);
  `);

  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO platform_settings (
      id, calling_enabled, default_max_participants, default_max_duration_minutes, updated_at
    ) VALUES (1, 1, ?, ?, ?)`
  ).run(env.defaultMaxParticipants, env.defaultMaxDurationMinutes, now);

  dbInstance = db;
  return dbInstance;
}

/** Close the SQLite connection. Called on SIGTERM/SIGINT graceful shutdown. */
export function closeDatabase(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore errors during shutdown
    }
    dbInstance = null;
  }
}
