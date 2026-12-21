import { createReadStream } from 'node:fs';
import { tables, snapshotFormat } from './snapshot.mjs';
import Database from 'better-sqlite3';
import { chmod, link, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const validName = /^homework-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[a-zA-Z0-9._-]{1,40}\.db$/;

export function backupService(dataDir, directory, version) {
  const source = path.join(dataDir, 'homework.db');
  const folder = path.resolve(directory || path.join(dataDir, 'backups'));
  let busy = false;
  async function list() {
    const files = await readdir(folder, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const records = [];
    for (const file of files) {
      if (!file.isFile() || !validName.test(file.name)) continue;
      const info = await stat(path.join(folder, file.name));
      records.push({ name: file.name, size: info.size, createdAt: info.mtime.toISOString(),
        automatic: /-daily-\d{4}-\d\d-\d\d\.db$/.test(file.name) });
    }
    return records.sort((a, b) => b.name.localeCompare(a.name));
  }

  async function create(autoDate) {
    if (busy) throw new Error('backup busy');
    busy = true;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = autoDate ? 'daily-' + autoDate : String(version || 'manual').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'manual';
    const name = 'homework-' + stamp + '-' + suffix + '.db';
    const tmp = path.join(folder, '.' + randomUUID() + '.tmp');
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const db = new Database(source, { readonly: true, fileMustExist: true });
      try { await db.backup(tmp); } finally { db.close(); }
      await chmod(tmp, 0o600);
      const copy = new Database(tmp, { fileMustExist: true });
      try {
        // Keep the exported file independent of any temporary WAL sidecars.
        copy.pragma('journal_mode = DELETE');
        // Portable copies never carry the school key or replayable outgoing messages.
        if (copy.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('qmsg_accounts','qmsg_outbox')").get()) {
          copy.exec('DROP TABLE IF EXISTS qmsg_outbox; DROP TABLE IF EXISTS qmsg_accounts; VACUUM');
        }
        if (copy.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('backup integrity check failed');
      } finally { copy.close(); }
      // An existing snapshot must never be replaced, even on a clock collision.
      await link(tmp, path.join(folder, name));
      if (autoDate) {
        for (const old of (await list()).filter(b => b.automatic).slice(7)) {
          await unlink(path.join(folder, old.name));
        }
      }
      return name;
    } finally {
      busy = false;
      await unlink(tmp).catch(() => {});
    }
  }
  return { list, create, folder, get busy() { return busy; },
    read(name) {
      if (!validName.test(name)) throw new Error('Invalid filename');
      const copy = new Database(path.join(folder, name), { readonly: true, fileMustExist: true });
      try {
        if (copy.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Invalid database');
        return { format: snapshotFormat, tables: Object.fromEntries(tables.map(t =>
          [t, t==='homework_reminders' && !copy.prepare("SELECT 1 FROM sqlite_master WHERE name='homework_reminders'").get()
            ? [] : copy.prepare('SELECT * FROM ' + t).all()])) };
      } finally { copy.close(); }
    },
    download(name, res) {
      const stream = createReadStream(path.join(folder, name));
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    },
    async size() {
      const sizes = await Promise.all([source, source + '-wal'].map(file => stat(file).then(s => s.size).catch(() => 0)));
      return sizes[0] + sizes[1];
    }
  };
}
