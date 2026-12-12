import type { Db } from '../types.js';

/**
 * Reopening a project should show the conversation it was built in, and a plan
 * card needs more than the summary line: stack, file list, purposes. Store the
 * plan JSON alongside the assistant message so the timeline can be rebuilt.
 */
export function up(db: Db): void {
  const columns = db.prepare('PRAGMA table_info(studio_messages)').all() as { name: string }[];
  if (!columns.some(column => column.name === 'plan')) {
    db.exec('ALTER TABLE studio_messages ADD COLUMN plan TEXT');
  }
}

export function down(db: Db): void {
  db.exec('ALTER TABLE studio_messages DROP COLUMN plan');
}
