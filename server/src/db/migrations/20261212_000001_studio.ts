// Migration: AI Studio projects, files and prompt history
// Created: 2026-12-12
//
// DOWN: reversible (DROP TABLE)
//
// The Studio stores generated source files in SQLite so a project survives a
// restart, can be exported as a ZIP, and can be pushed to GitHub without a
// build directory on disk. Files are small (text only, capped by the
// generator), so a TEXT column is enough; the (project_id, path) primary key
// makes a regenerated file an upsert rather than a duplicate.

import type { Db } from '../types.js';

export function up(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      stack TEXT,
      model TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      summary TEXT,
      install_cmd TEXT,
      dev_cmd TEXT,
      github_repo TEXT,
      github_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS studio_files (
      project_id TEXT NOT NULL,
      path TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, path)
    );

    CREATE INDEX IF NOT EXISTS idx_studio_files_project ON studio_files(project_id);

    CREATE TABLE IF NOT EXISTS studio_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_studio_messages_project ON studio_messages(project_id);
  `);
}

export function down(db: Db): void {
  db.exec(`
    DROP TABLE IF EXISTS studio_messages;
    DROP TABLE IF EXISTS studio_files;
    DROP TABLE IF EXISTS studio_projects;
  `);
}
