import { randomUUID } from 'node:crypto';

// Ordered so parents are restored before rows with foreign keys. Active
// sessions are deliberately excluded from portable copies.
export const tables = [
  'classes', 'users', 'homework', 'homework_items', 'schema_meta',
  'backup_settings', 'audit_log', 'subject_pins', 'subject_locks', 'homework_reminders'
];
export const snapshotFormat = 'homeworkhub-snapshot-v1';

// Only snapshots created on this instance are available to the web UI.
// Derive column names from the live schema, never from the backup.
export function restoreSnapshot(db, snapshot) {
  // Snapshots made before reminders shipped have no link table.
  if (snapshot?.tables && !Object.hasOwn(snapshot.tables,'homework_reminders')) snapshot.tables.homework_reminders=[];
  if (snapshot?.format !== snapshotFormat || !tables.every(t => Array.isArray(snapshot.tables?.[t]))) {
    throw new Error('Invalid snapshot');
  }
  const original = db.prepare("SELECT * FROM users WHERE username='admin' AND role='admin'").get();
  if (!original || !snapshot.tables.classes.some(c => c.id === 'default') ||
      !snapshot.tables.users.some(u => u.username === 'admin' && u.role === 'admin')) throw new Error('Incomplete snapshot');
  db.transaction(() => {
    db.exec('DELETE FROM sessions');
    for (const table of [...tables].reverse()) db.exec('DELETE FROM ' + table);
    for (const table of tables) {
      const columns = db.pragma('table_info(' + table + ')').map(c => c.name);
      const insert = db.prepare('INSERT INTO ' + table + ' VALUES (' + columns.map(() => '?').join(',') + ')');
      for (const row of snapshot.tables[table]) {
        if (!columns.every(key => Object.hasOwn(row, key))) throw new Error('Incompatible snapshot');
        if (table === 'classes' && !Array.isArray(JSON.parse(row.subjects))) throw new Error('Invalid class');
        if (table === 'homework') JSON.parse(row.entries);
        insert.run(...columns.map(key => row[key]));
      }
    }
    db.prepare("UPDATE users SET password_hash=?,must_change_password=? WHERE username='admin'")
      .run(original.password_hash, original.must_change_password);
    db.prepare("INSERT OR REPLACE INTO schema_meta (key,value) VALUES ('epoch',?)").run(randomUUID());
    db.exec('UPDATE classes SET wecom_enabled=0, qq_enabled=0');
    db.exec('UPDATE backup_settings SET enabled=0');
    if (db.pragma('foreign_key_check').length) throw new Error('Broken references');
  }).immediate();
}
