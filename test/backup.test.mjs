import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { backupService } from '../lib/backups.mjs';

test('online backups include WAL writes, retain seven daily copies, and skip unrelated files', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'hw-backup-'));
  const db = new Database(path.join(dir, 'homework.db'));
  t.after(async () => { db.close(); await rm(dir, { recursive: true, force: true }); });
  db.pragma('journal_mode = WAL');
  db.exec('CREATE TABLE sample(id integer); INSERT INTO sample VALUES(42)');
  const service = backupService(dir, null, '0.4.0');
  const manual = service.create();
  await assert.rejects(service.create(), /busy/);
  const name = await manual;
  for (let i = 1; i <= 8; i++) await service.create('2026-01-0' + i);
  const files = await service.list();
  assert.equal(files.filter(file => file.automatic).length, 7);
  assert.equal(files.some(file => file.name.endsWith('daily-2026-01-01.db')), false);
  assert.equal((await readdir(service.folder)).length, 8);
  const copy = new Database(path.join(service.folder, name), { readonly: true });
  try {
    assert.equal(copy.prepare('SELECT id FROM sample').get().id, 42);
  } finally { copy.close(); }
  assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  await symlink(db.name, path.join(service.folder, name.replace('0.4.0.db', 'other.db')));
  assert.equal((await service.list()).length, 8);
});

const execFileAsync = promisify(execFile);
const projectDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const backupScript = path.join(projectDir, 'scripts', 'backup-db.mjs');

test('online backup includes uncheckpointed WAL data and passes integrity check', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'homework-backup-test-'));
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir);
  const source = new Database(path.join(dataDir, 'homework.db'));

  try {
    source.pragma('journal_mode = WAL');
    source.exec('CREATE TABLE sample (value TEXT NOT NULL)');
    source.prepare('INSERT INTO sample (value) VALUES (?)').run('仍在 WAL 中的数据');

    const { stdout } = await execFileAsync(process.execPath, [backupScript], {
      cwd: projectDir,
      env: { ...process.env, DATA_DIR: dataDir, APP_VERSION: 'test-sha' }
    });
    const backupPath = stdout.trim();
    assert.ok(backupPath.startsWith(path.join(dataDir, 'backups')));
    assert.match(path.basename(backupPath), /test-sha\.db$/);

    const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
    try {
      assert.equal(backup.prepare('SELECT value FROM sample').get().value, '仍在 WAL 中的数据');
      assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
    } finally {
      backup.close();
    }
  } finally {
    source.close();
    await rm(root, { recursive: true, force: true });
  }
});
