import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openStore } from '../db.mjs';
import { nativePasswords } from '../lib/password.mjs';
import { workerPasswords } from '../workers/password.mjs';
import { backupService } from '../lib/backups.mjs';

test('Node and hosted Workers use interchangeable password and subject PIN records', () => {
  for (const secret of ['测试 🍎 abc', '671230']) {
    const record = nativePasswords.hashPassword(secret);
    assert.equal(workerPasswords.verifyPassword(secret,record),true);
    assert.equal(nativePasswords.verifyPassword(secret,workerPasswords.hashPassword(secret)),true);
    assert.equal(workerPasswords.verifyPassword(secret+'x',record),false);
  }
});

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'hh-recovery-'));
  const store = openStore(dir,['语文']);
  t.after(async () => { store.close(); await rm(dir,{recursive:true,force:true}); });
  store.upsertUser({ username:'admin', role:'admin', passwordHash:nativePasswords.hashPassword('previous') });
  store.createSession('active','admin');
  return { dir, store };
}

test('admin reset needs explicit confirmation, revokes sessions and refuses to overwrite the password file',async t => {
  const { dir, store } = await fixture(t);
  const reset = (...args) => spawnSync(process.execPath,['scripts/reset-admin.mjs',...args],
    {env:{...process.env,DATA_DIR:dir},encoding:'utf8'});
  assert.notEqual(reset().status,0);
  assert.ok(store.getSession('active'));
  const result = reset('--confirm');
  assert.equal(result.status,0,result.stderr);
  const file = path.join(dir,'initial-admin-password.txt');
  const secret = (await readFile(file,'utf8')).trim();
  assert.equal((await stat(file)).mode & 0o077,0);
  assert.ok(!result.stdout.includes(secret));
  assert.ok(!store.getSession('active'));
  assert.equal(store.getUser('admin').mustChangePassword,true);
  assert.ok(nativePasswords.verifyPassword(secret,store.getUser('admin').passwordHash));
  assert.notEqual(reset('--confirm').status,0);
  assert.equal((await readFile(file,'utf8')).trim(),secret);
});

test('reminders survive backups and older snapshots restore without reminder rows',async t=>{
  const {dir,store}=await fixture(t);
  const backups=backupService(dir,null,'test');
  const {items:[item]}=store.saveDay('default','2026-03-01',{语文:'阅读'});
  store.setReminder('default','2026-03-02','语文',item.id,true);
  const copy=backups.read(await backups.create());
  store.saveDay('default','2026-03-01',{});
  store.restore(copy);
  assert.equal(store.getReminders('default','2026-03-02')[0].content,'阅读');
  delete copy.tables.homework_reminders;
  store.restore(copy);
  assert.deepEqual(store.getReminders('default','2026-03-02'),[]);
  assert.equal(store.getDay('default','2026-03-01').items.length,1);
});

test('invalid snapshot rolls back writes including session deletion, valid restore retains current admin credentials', async t => {
  const { dir, store } = await fixture(t);
  const backups = backupService(dir,null,'1.0.0');
  const snapshot = backups.read(await backups.create());
  store.setPassword('admin',nativePasswords.hashPassword('current'));
  store.createSession('new-session','admin');
  store.saveDay('default','2026-03-01',{语文:'阅读'});
  const broken = structuredClone(snapshot);
  broken.tables.subject_locks.push({class_id:'missing', date:'2026-03-01',subject:'语文'});
  assert.throws(()=>store.restore(broken));
  assert.ok(store.getSession('new-session'));
  assert.equal(store.getDay('default','2026-03-01').entries.语文,'阅读');
  const old = store.epoch();
  store.restore(snapshot);
  assert.notEqual(store.epoch(),old);
  assert.ok(!store.getSession('new-session'));
  assert.ok(nativePasswords.verifyPassword('current',store.getUser('admin').passwordHash));
});
