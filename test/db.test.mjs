import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openStore, DEFAULT_CLASS_ID } from '../db.mjs';

test('adding board themes preserves existing subject PIN hashes and daily locks across restarts', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hw-pin-upgrade-'));
  try {
    const date = '2026-09-15';
    const subjects = ['语文', '数学'];
    const initial = openStore(dataDir, subjects);
    initial.setSubjectPin(DEFAULT_CLASS_ID, '语文', 'existing-hash');
    initial.setSubjectPin(DEFAULT_CLASS_ID, '数学', 'another-hash');
    initial.setSubjectLock(DEFAULT_CLASS_ID, date, '语文', true);
    const pins = initial.getSubjectPins(DEFAULT_CLASS_ID);
    initial.close();
    const old = new Database(path.join(dataDir, 'homework.db'));
    old.exec('ALTER TABLE classes DROP COLUMN board_theme');
    old.close();
    for (const theme of ['sage', 'daily']) {
      const store = openStore(dataDir, subjects);
      try {
        assert.equal(store.getClass(DEFAULT_CLASS_ID).boardTheme, theme);
        assert.deepEqual(store.getSubjectPins(DEFAULT_CLASS_ID), pins);
        assert.deepEqual(store.getLockedSubjects(DEFAULT_CLASS_ID, date), ['语文']);
        assert.deepEqual(store.getLockedSubjects(DEFAULT_CLASS_ID, '2026-09-16'), []);
        store.setBoardTheme(DEFAULT_CLASS_ID, 'daily');
      } finally {
        store.close();
      }
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('homework item migration is idempotent and preserves due metadata across restarts', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hw-db-test-'));
  try {
    let store = openStore(dataDir, ['数学']);
    store.saveDay(DEFAULT_CLASS_ID, '2025-08-01', { '数学': '第一项\n第二项' });
    store.close();

    // Simulate a database created by an older image, before homework_items,
    // class archiving, and QQ notification settings existed.
    const legacy = new Database(path.join(dataDir, 'homework.db'));
    legacy.exec('DROP TABLE homework_items');
    legacy.exec('ALTER TABLE classes DROP COLUMN archived_at');
    legacy.exec('ALTER TABLE classes DROP COLUMN board_theme');
    for (const column of ['qq_active', 'wecom_active', 'qq_app_id', 'qq_app_secret']) {
      legacy.exec('ALTER TABLE classes DROP COLUMN ' + column);
    }
    legacy.exec('ALTER TABLE classes DROP COLUMN qq_enabled');
    legacy.exec('ALTER TABLE classes DROP COLUMN qq_time');
    legacy.exec('ALTER TABLE classes DROP COLUMN qq_group_openid');
    legacy.exec('ALTER TABLE classes DROP COLUMN qq_last_sent_date');
    legacy.close();

    store = openStore(dataDir, ['数学']);
    const migrated = store.getDay(DEFAULT_CLASS_ID, '2025-08-01');
    assert.deepEqual(migrated.items.map(item => item.content), ['第一项', '第二项']);
    assert.equal(store.getClass(DEFAULT_CLASS_ID).archived, false);
    assert.equal(store.getClass(DEFAULT_CLASS_ID).boardTheme, 'sage');
    store.setBoardTheme(DEFAULT_CLASS_ID, 'daily');
    assert.deepEqual(store.getQqSchedule(DEFAULT_CLASS_ID), { active: true, enabled: false, time: '18:00', appId: '', appSecret: '', groupOpenid: '', lastSentDate: undefined });
    store.setQqSchedule(DEFAULT_CLASS_ID, { enabled: true, time: '17:30', groupOpenid: 'GROUP_OPENID_1234', appId: '123456', appSecret: 'test-secret' });
    assert.equal(store.listEnabledQqSchedules()[0].schedule.groupOpenid, 'GROUP_OPENID_1234');

    const preferred = migrated.items.map((item, index) => ({
      ...item,
      dueDate: index === 0 ? '2025-08-04' : null
    }));
    store.saveDay(DEFAULT_CLASS_ID, '2025-08-01', migrated.entries, preferred);
    const ids = store.getDay(DEFAULT_CLASS_ID, '2025-08-01').items.map(item => item.id);
    store.close();

    store = openStore(dataDir, ['数学']);
    assert.equal(store.getQqSchedule(DEFAULT_CLASS_ID).appSecret, 'test-secret');
    assert.equal(store.getClass(DEFAULT_CLASS_ID).boardTheme, 'daily');
    const reopened = store.getDay(DEFAULT_CLASS_ID, '2025-08-01');
    assert.deepEqual(reopened.items.map(item => item.id), ids);
    assert.equal(reopened.items[0].dueDate, '2025-08-04');
    store.close();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('legacy subject teachers become entry accounts and previous sessions expire', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'hw-roles-test-'));
  try {
    let store = openStore(dataDir, ['数学']);
    store.upsertUser({
      username: 'legacy-subject', role: 'subject_teacher', passwordHash: 'old-hash',
      classId: DEFAULT_CLASS_ID, mustChangePassword: true
    });
    store.createSession('old-session', 'legacy-subject');
    store.addAudit({ actor: 'legacy-subject', action: 'homework.save', classId: DEFAULT_CLASS_ID });
    store.close();

    const legacy = new Database(path.join(dataDir, 'homework.db'));
    legacy.exec('ALTER TABLE audit_log DROP COLUMN ip');
    legacy.close();

    store = openStore(dataDir, ['数学']);
    const account = store.getUser('legacy-subject');
    assert.equal(account.role, 'classroom');
    assert.equal(account.classId, DEFAULT_CLASS_ID);
    assert.equal(account.passwordHash, 'old-hash');
    assert.equal(account.mustChangePassword, false);
    assert.equal(store.getSession('old-session'), null);
    assert.equal(store.listAudit(DEFAULT_CLASS_ID)[0].ip, null);
    store.addAudit({ actor: 'legacy-subject', action: 'homework.save', classId: DEFAULT_CLASS_ID, ip: '192.0.2.17' });
    assert.equal(store.listAudit(DEFAULT_CLASS_ID)[0].ip, '192.0.2.17');
    store.close();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
