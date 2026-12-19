import { randomUUID } from 'node:crypto';
import { tables, snapshotFormat } from '../lib/snapshot.mjs';

// Store bounded binary chunks instead of putting an entire school into one
// SQLite row. Snapshot tables are never themselves part of an export.
export function workerBackups(storage) {
  const { sql } = storage;
  sql.exec(`CREATE TABLE IF NOT EXISTS snapshots (
    name TEXT PRIMARY KEY, createdAt TEXT NOT NULL, automatic INTEGER NOT NULL, size INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS snapshot_chunks (
    name TEXT NOT NULL REFERENCES snapshots(name) ON DELETE CASCADE,
    part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(name,part)
  )`);
  const encoder = new TextEncoder();
  const list = () => sql.exec('SELECT * FROM snapshots ORDER BY createdAt DESC, rowid DESC')
    .toArray().map(row => ({ ...row, automatic: !!row.automatic }));
  function create(autoDate) {
    return storage.transactionSync(() => {
      const createdAt = new Date().toISOString();
      const name = 'homework-' + createdAt.replace(/[:.]/g, '-') + '-' +
        (autoDate ? 'daily-' + autoDate : randomUUID().slice(0, 8)) + '.json';
      sql.exec('INSERT INTO snapshots VALUES(?,?,?,0)', name, createdAt, Number(!!autoDate));
      let text = '';
      let part = 0;
      let size = 0;
      function flush() {
        const bytes = encoder.encode(text);
        for (let start = 0; start < bytes.length; start += 256 * 1024) {
          const data = bytes.slice(start, start + 256 * 1024);
          sql.exec('INSERT INTO snapshot_chunks VALUES(?,?,?)', name, part++, data.buffer);
          size += data.byteLength;
        }
        text = '';
      }
      text = '{"format":' + JSON.stringify(snapshotFormat) + ',"createdAt":' + JSON.stringify(createdAt) + ',"tables":{';
      for (const table of tables) {
        text += (table === tables[0] ? '' : ',') + JSON.stringify(table) + ':[';
        let first = true;
        for (const row of sql.exec('SELECT * FROM ' + table)) {
          text += (first ? '' : ',') + JSON.stringify(row);
          first = false;
          if (text.length >= 64000) flush();
        }
        text += ']';
      }
      text += '}}';
      flush();
      sql.exec('UPDATE snapshots SET size=? WHERE name=?', size, name);
      if (autoDate) sql.exec(`DELETE FROM snapshots WHERE automatic=1 AND name NOT IN
        (SELECT name FROM snapshots WHERE automatic=1 ORDER BY createdAt DESC, rowid DESC LIMIT 7)`);
      return name;
    });
  }
  function download(name, res) {
    let part = 0;
    res.end(new ReadableStream({
      pull(controller) {
        const row = sql.exec('SELECT data FROM snapshot_chunks WHERE name=? AND part=?', name, part++).toArray()[0];
        if (row) controller.enqueue(new Uint8Array(row.data));
        else controller.close();
      }
    }));
  }
  function read(name) {
    const decoder = new TextDecoder();
    let text = '';
    for (const row of sql.exec('SELECT data FROM snapshot_chunks WHERE name=? ORDER BY part', name)) {
      text += decoder.decode(row.data, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  }
  return { read, format: 'json', size: () => sql.databaseSize, list, create, download };
}
