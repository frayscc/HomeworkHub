import Database from 'better-sqlite3';
import { readFile, open, unlink } from 'node:fs/promises';
import { SCHEMA } from '../lib/store.mjs';
import { tables, snapshotFormat } from '../lib/snapshot.mjs';

const [, , source, destination] = process.argv;
if (!source || !destination) throw new Error('Usage: npm run snapshot:convert -- snapshot.json new-file.db');
const snapshot = JSON.parse(await readFile(source, 'utf8'));
if (snapshot.tables && !Object.hasOwn(snapshot.tables,'homework_reminders')) snapshot.tables.homework_reminders=[];
if (snapshot.format !== snapshotFormat || !tables.every(t => Array.isArray(snapshot.tables?.[t]))) {
  throw new Error('Invalid HomeworkHub snapshot');
}
// Never overwrite an existing database, even if the import is interrupted.
const file = await open(destination, 'wx', 0o600);
await file.close();
let db;
try {
  db = new Database(destination);
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  db.transaction(() => {
    for (const table of tables) {
      const columns = db.pragma('table_info(' + table + ')').map(c => c.name);
      const insert = db.prepare('INSERT INTO ' + table + ' VALUES (' + columns.map(() => '?').join(',') + ')');
      for (const row of snapshot.tables[table]) {
        if (!columns.every(key => Object.hasOwn(row, key))) throw new Error('Missing columns for ' + table);
        insert.run(...columns.map(key => row[key]));
      }
    }
    if (!db.prepare("SELECT 1 FROM users WHERE username='admin' AND role='admin'").get() ||
        !db.prepare("SELECT 1 FROM classes WHERE id='default'").get()) throw new Error('Incomplete school data');
    // Avoid dispatching jobs from a restored copy during a migration.
    db.exec('UPDATE classes SET wecom_enabled=0, qq_enabled=0; UPDATE backup_settings SET enabled=0');
  })();
  if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Invalid database');
  db.close();
  console.log('已生成 ' + destination + '。需要重新登录，定时推送和自动备份已暂停。');
} catch (error) {
  if (db?.open) db.close();
  await unlink(destination);
  throw error;
}
