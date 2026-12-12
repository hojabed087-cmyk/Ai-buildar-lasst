// Migration: per-project preview keys for the Studio iframe
// Created: 2026-12-12
//
// DOWN: reversible (DROP COLUMN)
//
// A generated page loads its CSS and JS with relative URLs, and an iframe
// cannot attach an Authorization header to those subresource requests. The
// preview therefore lives behind an unguessable per-project key in the path
// instead of the dashboard session. Existing projects get a key backfilled here
// so their previews keep working after the upgrade.

import { randomBytes } from 'node:crypto';
import type { Db } from '../types.js';

function hasColumn(db: Db, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return columns.some(col => col.name === column);
}

export function up(db: Db): void {
  if (!hasColumn(db, 'studio_projects', 'preview_key')) {
    db.prepare('ALTER TABLE studio_projects ADD COLUMN preview_key TEXT').run();
  }
  const rows = db.prepare('SELECT id FROM studio_projects WHERE preview_key IS NULL OR preview_key = ?').all('') as { id: string }[];
  const update = db.prepare('UPDATE studio_projects SET preview_key = ? WHERE id = ?');
  for (const row of rows) {
    update.run(randomBytes(16).toString('hex'), row.id);
  }
}

export function down(db: Db): void {
  if (hasColumn(db, 'studio_projects', 'preview_key')) {
    db.prepare('ALTER TABLE studio_projects DROP COLUMN preview_key').run();
  }
}
