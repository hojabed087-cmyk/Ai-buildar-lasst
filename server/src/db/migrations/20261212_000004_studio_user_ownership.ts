// Migration: bind Studio data and GitHub credentials to authenticated users.
// Existing single-user Studio rows are assigned to the first dashboard user.
import type { Db } from '../types.js';

export function up(db: Db): void {
  const firstUser = db.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get() as { id: number } | undefined;
  const ownerId = firstUser?.id ?? null;
  const hasOwnerColumn = (db.prepare('PRAGMA table_info(studio_projects)').all() as Array<{ name: string }>)
    .some(column => column.name === 'owner_user_id');
  if (!hasOwnerColumn) {
    // Fresh installs cannot have Studio rows yet; the column is added with a
    // temporary default and every new route writes the authenticated owner.
    db.exec(ownerId
      ? 'ALTER TABLE studio_projects ADD COLUMN owner_user_id INTEGER REFERENCES users(id)'
      : 'ALTER TABLE studio_projects ADD COLUMN owner_user_id INTEGER');
  }
  if (ownerId) {
    db.prepare('UPDATE studio_projects SET owner_user_id = ? WHERE owner_user_id IS NULL').run(ownerId);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_studio_projects_owner ON studio_projects(owner_user_id);
    CREATE TABLE IF NOT EXISTS studio_user_settings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, key)
    );
    CREATE TABLE IF NOT EXISTS github_oauth_states (
      state_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      return_path TEXT NOT NULL DEFAULT '/',
      expires_at_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_github_oauth_states_expiry ON github_oauth_states(expires_at_ms);
  `);
  if (ownerId) {
    const legacy = db.prepare("SELECT key, value FROM settings WHERE key IN ('studio.llm', 'studio.github')").all() as { key: string; value: string }[];
    const copy = db.prepare("INSERT OR IGNORE INTO studio_user_settings (user_id, key, value) VALUES (?, ?, ?)");
    for (const row of legacy) copy.run(ownerId, row.key, row.value);
  }
}

export function down(db: Db): void {
  db.exec('DROP TABLE IF EXISTS github_oauth_states; DROP TABLE IF EXISTS studio_user_settings; DROP INDEX IF EXISTS idx_studio_projects_owner;');
  // SQLite cannot safely drop a column on all supported Android versions;
  // leaving owner_user_id during rollback is safer than rebuilding user data.
}
