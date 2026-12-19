import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from './schema.js'

export function migrate(sqlite: Database.Database, version: number, sql: string) {
  sqlite.transaction(() => {
    sqlite.exec('CREATE TABLE IF NOT EXISTS app_migrations (version INTEGER PRIMARY KEY)')
    if (sqlite.prepare('SELECT 1 FROM app_migrations WHERE version = ?').get(version)) return
    sqlite.exec(sql)
    sqlite.prepare('INSERT INTO app_migrations (version) VALUES (?)').run(version)
  }).immediate()
}

export function createDb(dataDir = process.env.DATA_DIR || './data') {
  fs.mkdirSync(dataDir, { recursive: true })
  const sqlite = new Database(path.join(dataDir, 'hiyori.sqlite'))
  try {
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('foreign_keys = ON')
    sqlite.pragma('busy_timeout = 5000')
    migrate(sqlite, 1, `
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
        nickname TEXT NOT NULL, password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
        disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX sessions_user ON sessions(user_id);
      CREATE INDEX sessions_expiry ON sessions(expires_at);
      CREATE TABLE course_grades (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL UNIQUE, position INTEGER NOT NULL
      );
      CREATE TABLE course_stages (
        id TEXT PRIMARY KEY NOT NULL, grade_id TEXT NOT NULL REFERENCES course_grades(id),
        name TEXT NOT NULL, position INTEGER NOT NULL, package_path TEXT,
        version INTEGER NOT NULL DEFAULT 0, lesson_count INTEGER NOT NULL DEFAULT 0, imported_at TEXT,
        UNIQUE(grade_id, name)
      );
      CREATE TABLE lesson_progress (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
        stage_id TEXT NOT NULL REFERENCES course_stages(id), lesson_id TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0, current_activity INTEGER NOT NULL DEFAULT 0,
        independent_correct INTEGER NOT NULL DEFAULT 0, assisted_correct INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 0, session TEXT, updated_at TEXT NOT NULL,
        UNIQUE(user_id, stage_id, lesson_id)
      );
      CREATE TABLE study_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, user_id INTEGER NOT NULL REFERENCES users(id),
        stage_id TEXT NOT NULL REFERENCES course_stages(id), lesson_id TEXT NOT NULL, activity_type TEXT NOT NULL,
        correct INTEGER NOT NULL, used_hint INTEGER NOT NULL DEFAULT 0, knowledge_ids TEXT NOT NULL,
        created_at TEXT NOT NULL, UNIQUE(user_id, event_id)
      );
      CREATE TABLE user_knowledge (
        user_id INTEGER NOT NULL REFERENCES users(id), stage_id TEXT NOT NULL REFERENCES course_stages(id),
        knowledge_id TEXT NOT NULL, learned_at TEXT NOT NULL,
        UNIQUE(user_id, stage_id, knowledge_id)
      );
      CREATE TABLE checkins (
        user_id INTEGER NOT NULL REFERENCES users(id), day TEXT NOT NULL, UNIQUE(user_id, day)
      );
      INSERT INTO course_grades VALUES ('year1', '一年级', 1);
      INSERT INTO course_stages (id, grade_id, name, position) VALUES
        ('hiragana', 'year1', '平假名', 1),
        ('katakana', 'year1', '片假名', 2),
        ('kanji', 'year1', '基础汉字', 3);
    `)
    return { sqlite, db: drizzle(sqlite, { schema }), dataDir: path.resolve(dataDir) }
  } catch (error) {
    sqlite.close()
    throw error
  }
}

export type AppDb = ReturnType<typeof createDb>
