import { restoreSnapshot } from './snapshot.mjs';
import {migrateRobots} from './qq-vault.mjs';
import { randomUUID } from 'node:crypto';

export const DEFAULT_CLASS_ID = 'default';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  subjects TEXT NOT NULL DEFAULT '[]',
  font_scale REAL NOT NULL DEFAULT 1.0,
  board_theme TEXT NOT NULL DEFAULT 'sage',
  wecom_active INTEGER NOT NULL DEFAULT 1,
  wecom_enabled INTEGER NOT NULL DEFAULT 0,
  wecom_time TEXT NOT NULL DEFAULT '18:00',
  wecom_webhook TEXT NOT NULL DEFAULT '',
  wecom_last_sent_date TEXT,
  qq_active INTEGER NOT NULL DEFAULT 1,
  qq_enabled INTEGER NOT NULL DEFAULT 0,
  qq_time TEXT NOT NULL DEFAULT '18:00',
  qq_app_id TEXT NOT NULL DEFAULT '',
  qq_app_secret TEXT NOT NULL DEFAULT '',
  qq_group_openid TEXT NOT NULL DEFAULT '',
  qq_last_sent_date TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  class_id TEXT REFERENCES classes(id),
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS homework (
  class_id TEXT NOT NULL REFERENCES classes(id),
  date TEXT NOT NULL,
  entries TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (class_id, date)
);
CREATE TABLE IF NOT EXISTS homework_items (
  id TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  assigned_date TEXT NOT NULL,
  subject TEXT NOT NULL,
  content TEXT NOT NULL,
  due_date TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (class_id, assigned_date) REFERENCES homework(class_id, date) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_homework_items_day
  ON homework_items(class_id, assigned_date, subject, sort_order);
CREATE INDEX IF NOT EXISTS idx_homework_items_due
  ON homework_items(class_id, due_date, subject, sort_order);
CREATE TABLE IF NOT EXISTS homework_reminders (
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  display_date TEXT NOT NULL,
  item_id TEXT NOT NULL,
  PRIMARY KEY (class_id, display_date, item_id)
);
CREATE INDEX IF NOT EXISTS idx_reminders_item ON homework_reminders(class_id,item_id);
CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backup_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL,
  time TEXT NOT NULL,
  last_date TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  ip TEXT,
  action TEXT NOT NULL,
  class_id TEXT,
  target TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_class_time
  ON audit_log(class_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_pushes ON audit_log(class_id, id DESC)
  WHERE action IN ('wecom.send', 'qq.send', 'wecom.send_scheduled', 'qq.send_scheduled');
CREATE TABLE IF NOT EXISTS subject_pins (
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  PRIMARY KEY (class_id, subject)
);
CREATE TABLE IF NOT EXISTS subject_locks (
  class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (class_id, date, subject)
);
`;

const nowIso = () => new Date().toISOString();

function splitHomeworkLines(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && line !== '无' && line !== '—');
}

function mapHomeworkItem(row) {
  return {
    id: row.id,
    subject: row.subject,
    content: row.content,
    assignedDate: row.assigned_date,
    dueDate: row.due_date || null,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function hasBrokenSubjects(subjects) {
  if (!Array.isArray(subjects) || subjects.length === 0) return true;
  const cleaned = subjects.map(subject => String(subject || '').trim()).filter(Boolean);
  if (cleaned.length === 0) return true;
  const broken = cleaned.filter(subject =>
    subject === '??' ||
    subject.includes('�') ||
    /^[?\s]+$/.test(subject) ||
    /璇|鏁|鑻|鐗|鍖|鍘|閬/.test(subject)
  );
  return broken.length === cleaned.length || cleaned.length < 3;
}

function seedOrMigrate(db, json, defaultSubjects) {
  const now = nowIso();

  let subjects = defaultSubjects;
  let wecom = { enabled: 0, time: '18:00', webhook: '', lastSentDate: null };
  if (json) {
    if (Array.isArray(json.subjects) && json.subjects.length && !hasBrokenSubjects(json.subjects)) {
      subjects = json.subjects.map(s => String(s).trim()).filter(Boolean);
    }
    const sched = json.settings?.users?.admin?.wecomSchedule || json.settings?.wecomSchedule;
    if (sched) {
      wecom = {
        enabled: sched.enabled ? 1 : 0,
        time: sched.time || '18:00',
        webhook: sched.webhook || '',
        lastSentDate: sched.lastSentDate || null
      };
    }
  }

  const tx = db.transaction(() => {
    db.prepare(`INSERT INTO classes
      (id, name, slug, subjects, font_scale, wecom_enabled, wecom_time, wecom_webhook, wecom_last_sent_date, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1.0, ?, ?, ?, ?, ?, ?)`)
      .run(DEFAULT_CLASS_ID, '默认班级', 'default', JSON.stringify(subjects),
        wecom.enabled, wecom.time, wecom.webhook, wecom.lastSentDate, now, now);

    if (json) {
      const insDay = db.prepare('INSERT OR REPLACE INTO homework (class_id, date, entries, updated_at) VALUES (?, ?, ?, ?)');
      for (const [date, day] of Object.entries(json.days || {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        insDay.run(DEFAULT_CLASS_ID, date, JSON.stringify(day?.entries || {}), day?.updatedAt || now);
      }

      const insUser = db.prepare(`INSERT OR REPLACE INTO users
        (username, role, password_hash, must_change_password, class_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const u of Object.values(json.settings?.users || {})) {
        if (!u?.username || !u.passwordHash) continue;
        const role = u.role === 'admin' ? 'admin' : 'classroom';
        const classId = role === 'admin' ? null : DEFAULT_CLASS_ID;
        insUser.run(u.username, role, u.passwordHash, u.mustChangePassword ? 1 : 0, classId, u.createdAt || now, u.updatedAt || null);
      }

      const insSession = db.prepare('INSERT OR REPLACE INTO sessions (token, username, created_at, last_seen_at) VALUES (?, ?, ?, ?)');
      for (const [token, s] of Object.entries(json.settings?.sessions || {})) {
        if (!s?.username) continue;
        insSession.run(token, s.username, s.createdAt || now, s.lastSeenAt || null);
      }

      console.warn(`[db] migrated legacy homework.json into SQLite (class "${DEFAULT_CLASS_ID}")`);
    } else {
      console.log('[db] initialized new SQLite database');
    }
  });
  tx();
}

function mapClass(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    subjects: JSON.parse(row.subjects || '[]'),
    fontScale: row.font_scale,
    boardTheme: row.board_theme,
    wecom: {
      active: !!row.wecom_active,
      enabled: !!row.wecom_enabled,
      time: row.wecom_time,
      webhook: row.wecom_webhook,
      lastSentDate: row.wecom_last_sent_date || undefined
    },
    qq: {
      active: !!row.qq_active,
      enabled: !!row.qq_enabled,
      time: row.qq_time,
      appId: row.qq_app_id,
      appSecret: row.qq_app_secret,
      groupOpenid: row.qq_group_openid,
      lastSentDate: row.qq_last_sent_date || undefined
    },
    updatedAt: row.updated_at,
    archivedAt: row.archived_at || null,
    archived: !!row.archived_at
  };
}

function mapUser(row) {
  if (!row) return null;
  return {
    username: row.username,
    role: row.role,
    passwordHash: row.password_hash,
    mustChangePassword: !!row.must_change_password,
    classId: row.class_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null
  };
}

export function createStore(db, defaultSubjects, { legacy = () => null, reconcile = true, vault = null } = {}) {
  db.exec(SCHEMA);

  // SQLite's CREATE TABLE IF NOT EXISTS does not add columns to databases
  // created by older releases, so keep this migration explicit and safe.
  const classColumns = new Set(db.pragma('table_info(classes)').map(column => column.name));
  if (!classColumns.has('board_theme')) db.exec("ALTER TABLE classes ADD COLUMN board_theme TEXT NOT NULL DEFAULT 'sage'");
  if (!classColumns.has('archived_at')) db.exec('ALTER TABLE classes ADD COLUMN archived_at TEXT');
  if (!classColumns.has('wecom_active')) db.exec('ALTER TABLE classes ADD COLUMN wecom_active INTEGER NOT NULL DEFAULT 1');
  if (!classColumns.has('qq_active')) db.exec('ALTER TABLE classes ADD COLUMN qq_active INTEGER NOT NULL DEFAULT 1');
  if (!classColumns.has('qq_enabled')) db.exec('ALTER TABLE classes ADD COLUMN qq_enabled INTEGER NOT NULL DEFAULT 0');
  if (!classColumns.has('qq_time')) db.exec("ALTER TABLE classes ADD COLUMN qq_time TEXT NOT NULL DEFAULT '18:00'");
  if (!classColumns.has('qq_app_id')) db.exec("ALTER TABLE classes ADD COLUMN qq_app_id TEXT NOT NULL DEFAULT ''");
  if (!classColumns.has('qq_app_secret')) db.exec("ALTER TABLE classes ADD COLUMN qq_app_secret TEXT NOT NULL DEFAULT ''");
  if (!classColumns.has('qq_group_openid')) db.exec("ALTER TABLE classes ADD COLUMN qq_group_openid TEXT NOT NULL DEFAULT ''");
  if (!classColumns.has('qq_last_sent_date')) db.exec('ALTER TABLE classes ADD COLUMN qq_last_sent_date TEXT');

  if (db.prepare('SELECT COUNT(*) AS n FROM classes').get().n === 0) {
    seedOrMigrate(db, legacy(), defaultSubjects);
  }

  const auditColumns = db.pragma('table_info(audit_log)');
  if (!auditColumns.some(column => column.name === 'ip')) db.exec('ALTER TABLE audit_log ADD COLUMN ip TEXT');

  db.transaction(() => {
    db.exec("DELETE FROM sessions WHERE username IN (SELECT username FROM users WHERE role = 'subject_teacher')");
    db.exec("UPDATE users SET role = 'classroom', must_change_password = 0 WHERE role = 'subject_teacher'");
  }).immediate();

  const stmt = {
    pinRows: db.prepare('SELECT subject, pin_hash AS pinHash FROM subject_pins WHERE class_id = ?'),
    setSubjectPin: db.prepare('INSERT INTO subject_pins VALUES (?, ?, ?) ON CONFLICT(class_id, subject) DO UPDATE SET pin_hash = excluded.pin_hash'),
    lockedSubjects: db.prepare('SELECT subject FROM subject_locks WHERE class_id = ? AND date = ?'),
    lockSubject: db.prepare('INSERT OR IGNORE INTO subject_locks VALUES (?, ?, ?)'),
    unlockSubject: db.prepare('DELETE FROM subject_locks WHERE class_id = ? AND date = ? AND subject = ?'),
    getClass: db.prepare('SELECT * FROM classes WHERE id = ?'),
    getClassBySlug: db.prepare('SELECT * FROM classes WHERE slug = ?'),
    listClasses: db.prepare('SELECT * FROM classes ORDER BY archived_at IS NOT NULL, created_at'),
    createClass: db.prepare(`INSERT INTO classes
      (id, name, slug, subjects, font_scale, wecom_enabled, wecom_time, wecom_webhook, wecom_last_sent_date, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1.0, 0, '18:00', '', NULL, ?, ?)`),
    updateClass: db.prepare('UPDATE classes SET name = ?, slug = ?, updated_at = ? WHERE id = ?'),
    setClassArchived: db.prepare('UPDATE classes SET archived_at = ?, updated_at = ? WHERE id = ?'),
    countActiveClasses: db.prepare('SELECT COUNT(*) AS n FROM classes WHERE archived_at IS NULL'),
    deleteClassRow: db.prepare('DELETE FROM classes WHERE id = ?'),
    deleteClassHomework: db.prepare('DELETE FROM homework WHERE class_id = ?'),
    unbindClassUsers: db.prepare('UPDATE users SET class_id = NULL, updated_at = ? WHERE class_id = ?'),
    classTeacher: db.prepare("SELECT username FROM users WHERE class_id = ? AND role = 'teacher' ORDER BY created_at LIMIT 1"),
    classTeachers: db.prepare("SELECT username FROM users WHERE class_id = ? AND role = 'teacher'"),
    classClassroom: db.prepare("SELECT username FROM users WHERE class_id = ? AND role = 'classroom' ORDER BY created_at LIMIT 1"),
    classClassrooms: db.prepare("SELECT username FROM users WHERE class_id = ? AND role = 'classroom' ORDER BY created_at, username"),
    setSubjects: db.prepare('UPDATE classes SET subjects = ?, updated_at = ? WHERE id = ?'),
    setFontScale: db.prepare('UPDATE classes SET font_scale = ?, updated_at = ? WHERE id = ?'),
    setBoardTheme: db.prepare('UPDATE classes SET board_theme = ?, updated_at = ? WHERE id = ?'),
    setSchedule: db.prepare('UPDATE classes SET wecom_active = ?, wecom_enabled = ?, wecom_time = ?, wecom_webhook = ?, wecom_last_sent_date = ?, updated_at = ? WHERE id = ?'),
    markSent: db.prepare('UPDATE classes SET wecom_last_sent_date = ? WHERE id = ?'),
    enabledSchedules: db.prepare("SELECT id, wecom_time, wecom_webhook, wecom_last_sent_date FROM classes WHERE archived_at IS NULL AND wecom_active = 1 AND wecom_enabled = 1 AND wecom_webhook <> ''"),
    setQqSchedule: db.prepare('UPDATE classes SET qq_active = ?, qq_enabled = ?, qq_time = ?, qq_group_openid = ?, qq_app_id = ?, qq_app_secret = ?, qq_last_sent_date = ?, updated_at = ? WHERE id = ?'),
    markQqSent: db.prepare('UPDATE classes SET qq_last_sent_date = ? WHERE id = ?'),
    enabledQqSchedules: db.prepare("SELECT id, qq_time, qq_group_openid, qq_last_sent_date FROM classes WHERE archived_at IS NULL AND qq_active = 1 AND qq_enabled = 1 AND qq_group_openid <> ''"),
    recentDays: db.prepare('SELECT date, entries, updated_at FROM homework WHERE class_id = ? ORDER BY date DESC LIMIT ?'),
    oneDay: db.prepare('SELECT date, entries, updated_at FROM homework WHERE class_id = ? AND date = ?'),
    allDays: db.prepare('SELECT class_id, date, entries, updated_at FROM homework ORDER BY class_id, date'),
    upsertDay: db.prepare(`INSERT INTO homework (class_id, date, entries, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(class_id, date) DO UPDATE SET entries = excluded.entries, updated_at = excluded.updated_at`),
    dayItems: db.prepare(`SELECT * FROM homework_items
      WHERE class_id = ? AND assigned_date = ? ORDER BY subject, sort_order, created_at, id`),
    dueItems: db.prepare(`SELECT * FROM homework_items
      WHERE class_id = ? AND due_date = ? ORDER BY assigned_date, subject, sort_order, created_at, id`),
    reminders: db.prepare(`SELECT i.* FROM homework_reminders r
      JOIN homework_items i ON i.id=r.item_id AND i.class_id=r.class_id
      WHERE r.class_id=? AND r.display_date=? ORDER BY i.assigned_date,i.sort_order,i.id`),
    historyChoices: db.prepare(`SELECT * FROM homework_items WHERE class_id=@classId AND subject=@subject
      AND assigned_date<@today AND (@assigned='' OR assigned_date=@assigned)
      AND (due_date IS NULL OR due_date>=@today)
      ORDER BY assigned_date DESC,sort_order,id LIMIT 200`),
    forgetReminder: db.prepare('DELETE FROM homework_reminders WHERE class_id=? AND item_id=?'),
    deleteDayItems: db.prepare('DELETE FROM homework_items WHERE class_id = ? AND assigned_date = ?'),
    insertItem: db.prepare(`INSERT INTO homework_items
      (id, class_id, assigned_date, subject, content, due_date, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    setSchemaMeta: db.prepare(`INSERT INTO schema_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
    touchClass: db.prepare('UPDATE classes SET updated_at = ? WHERE id = ?'),
    getUser: db.prepare('SELECT * FROM users WHERE username = ?'),
    listUsers: db.prepare('SELECT username, role, must_change_password, class_id, created_at, updated_at, length(password_hash)=0 AS pending FROM users ORDER BY created_at'),
    countAdmins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
    upsertUser: db.prepare(`INSERT INTO users (username, role, password_hash, must_change_password, class_id, created_at, updated_at)
      VALUES (@username, @role, @passwordHash, @mustChangePassword, @classId, @createdAt, @updatedAt)
      ON CONFLICT(username) DO UPDATE SET role = excluded.role, password_hash = excluded.password_hash,
        must_change_password = excluded.must_change_password, class_id = excluded.class_id, updated_at = excluded.updated_at`),
    setPassword: db.prepare('UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE username = ?'),
    updateUserProfile: db.prepare('UPDATE users SET role = ?, class_id = ?, updated_at = ? WHERE username = ?'),
    deleteUser: db.prepare('DELETE FROM users WHERE username = ?'),
    getSession: db.prepare('SELECT * FROM sessions WHERE token = ?'),
    createSession: db.prepare('INSERT INTO sessions (token, username, created_at, last_seen_at) VALUES (?, ?, ?, ?)'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    deleteUserSessions: db.prepare('DELETE FROM sessions WHERE username = ?'),
    gcSessions: db.prepare('DELETE FROM sessions WHERE created_at < ?'),
    insertAudit: db.prepare('INSERT INTO audit_log (actor, action, class_id, target, details, created_at, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    listAuditByClass: db.prepare('SELECT * FROM audit_log WHERE class_id = ? ORDER BY id DESC LIMIT ?'),
    listAuditAll: db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?'),
    pushHistory: db.prepare(`SELECT id,actor,action,target,details,created_at FROM audit_log WHERE class_id = ?
      AND action IN ('wecom.send', 'qq.send', 'wecom.send_scheduled', 'qq.send_scheduled')
      ORDER BY id DESC LIMIT ?`),
    boardStats: db.prepare(`SELECT c.id,c.name,c.slug,c.subjects,h.updated_at AS updatedAt,
      (SELECT username FROM users WHERE role='teacher' AND class_id=c.id LIMIT 1) AS teacher,
      (SELECT count(DISTINCT subject) FROM homework_items WHERE class_id=c.id AND
        (assigned_date=@today OR id IN (SELECT item_id FROM homework_reminders WHERE class_id=c.id AND display_date=@today))
        AND subject IN (SELECT value FROM json_each(c.subjects))) AS filled,
      (SELECT count(*) FROM homework_items WHERE class_id=c.id AND due_date=@today
        AND subject IN (SELECT value FROM json_each(c.subjects))) AS due
      FROM classes c LEFT JOIN homework h ON h.class_id=c.id AND h.date=@today
      WHERE c.archived_at IS NULL ORDER BY c.created_at`),
    latestDelivery: db.prepare(`SELECT id,action,details FROM audit_log WHERE class_id=? AND target=?
      AND action IN ('wecom.send', 'qq.send', 'wecom.send_scheduled', 'qq.send_scheduled')
      AND coalesce(json_extract(details,'$.custom'),0)=0 ORDER BY id DESC`),
    pruneAudit: db.prepare('DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY id DESC LIMIT ?)')
  };

  function retiredDelivery(details) {
    return !!details.provider && details.provider!=='qq_official' && details.provider!=='qq';
  }

  function subjectsOf(cls) {
    return cls?.subjects?.length ? cls.subjects : defaultSubjects;
  }

  function normalizePreferredItems(items) {
    if (!Array.isArray(items)) return [];
    return items.map(item => ({
      id: String(item?.id || '').trim(),
      subject: String(item?.subject || '').trim(),
      content: String(item?.content || '').replace(/\r/g, '').trim(),
      dueDate: item?.dueDate ? String(item.dueDate) : null,
      sortOrder: Number.isInteger(item?.sortOrder) ? item.sortOrder : 0
    }));
  }

  function reconcileDayItems(classId, date, entries, preferredItems, timestamp) {
    const existing = stmt.dayItems.all(classId, date);
    const existingById = new Map(existing.map(item => [item.id, item]));
    const unused = new Set(existing.map(item => item.id));
    const preferred = normalizePreferredItems(preferredItems);
    const preferredBySlot = new Map(preferred.map(item => [`${item.subject}\u0000${item.sortOrder}`, item]));
    const preferredIds = new Set(preferred
      .filter(item => item.id && existingById.get(item.id)?.subject === item.subject)
      .map(item => item.id));
    const incoming = [];
    for (const [subject, value] of Object.entries(entries || {})) {
      splitHomeworkLines(value).forEach((content, order) => incoming.push({ subject, content, order }));
    }
    if (!Array.isArray(preferredItems) && existing.length === incoming.length && incoming.every(item =>
      existing.some(candidate => candidate.subject === item.subject && candidate.sort_order === item.order && candidate.content === item.content)
    )) {
      return existing.map(item => ({
        id: item.id,
        subject: item.subject,
        content: item.content,
        assignedDate: date,
        dueDate: item.due_date || null,
        sortOrder: item.sort_order,
        createdAt: item.created_at,
        updatedAt: item.updated_at
      }));
    }

    // Reserve exact matches before positional fallback. This keeps stable IDs
    // and due dates when an older client inserts a new line above existing
    // work without sending structured item metadata.
    const exactBySlot = new Map();
    const exactIds = new Set();
    for (const item of incoming) {
      const slot = `${item.subject}\u0000${item.order}`;
      const wanted = preferredBySlot.get(slot);
      if (wanted?.id && preferredIds.has(wanted.id)) continue;
      const matched = existing.find(candidate =>
        !preferredIds.has(candidate.id) && !exactIds.has(candidate.id) &&
        candidate.subject === item.subject && candidate.content === item.content
      );
      if (matched) {
        exactBySlot.set(slot, matched);
        exactIds.add(matched.id);
      }
    }
    const reservedIds = new Set([...preferredIds, ...exactIds]);
    const next = [];

    for (const { subject, content, order } of incoming) {
        const slot = `${subject}\u0000${order}`;
        const wanted = preferredBySlot.get(slot);
        let matched = wanted?.id ? existingById.get(wanted.id) : null;
        if (matched && (!unused.has(matched.id) || matched.subject !== subject)) matched = null;
        if (!matched) matched = exactBySlot.get(slot) || null;
        if (matched && !unused.has(matched.id)) matched = null;
        if (!matched) {
          matched = existing.find(item => unused.has(item.id) && !reservedIds.has(item.id) && item.subject === subject && item.sort_order === order) || null;
        }
        if (matched) unused.delete(matched.id);
        const preferredMatchesLine = wanted && wanted.subject === subject && wanted.content === content;
        next.push({
          id: matched?.id || randomUUID(),
          subject,
          content,
          assignedDate: date,
          dueDate: preferredMatchesLine ? wanted.dueDate : (matched?.due_date || null),
          sortOrder: order,
          createdAt: matched?.created_at || timestamp,
          updatedAt: timestamp
        });
    }

    // Reconciliation rewrites all rows, so remove links only for IDs that truly disappeared.
    for (const id of unused) stmt.forgetReminder.run(classId,id);
    stmt.deleteDayItems.run(classId, date);
    for (const item of next) {
      stmt.insertItem.run(item.id, classId, date, item.subject, item.content, item.dueDate, item.sortOrder, item.createdAt, item.updatedAt);
    }
    return next;
  }

  const saveDayTx = db.transaction((classId, date, entries, preferredItems, { today, subjects } = {}) => {
    const locked = stmt.lockedSubjects.all(classId, today || date).map(row => row.subject);
    const blocked = locked.filter(subject => subjects && !subjects.includes(subject));
    if (today === date && locked.length) {
      const current = stmt.dayItems.all(classId, date).map(mapHomeworkItem);
      const comparable = items => items.map(({ content, dueDate }) => [content, dueDate || null]);
      for (const subject of locked) {
        const original = current.filter(item => item.subject === subject);
        const proposed = Array.isArray(preferredItems)
          ? comparable(preferredItems.filter(item => item.subject === subject))
          : splitHomeworkLines(entries[subject]);
        const expected = Array.isArray(preferredItems) ? comparable(original) : original.map(item => item.content);
        if (JSON.stringify(expected) !== JSON.stringify(proposed)) blocked.push(subject);
      }
      if (!blocked.length) {
        if (Array.isArray(preferredItems)) {
          preferredItems = preferredItems.filter(item => !locked.includes(item.subject))
            .concat(current.filter(item => locked.includes(item.subject)));
        }
        const originalEntries = JSON.parse(stmt.oneDay.get(classId, date)?.entries || '{}');
        entries = { ...entries };
        for (const subject of locked) {
          if (Object.hasOwn(originalEntries, subject)) entries[subject] = originalEntries[subject];
          else delete entries[subject];
        }
      }
    }
    if (blocked.length) return { blockedSubjects: [...new Set(blocked)] };
    if (subjects) stmt.setSubjects.run(JSON.stringify(subjects), nowIso(), classId);
    const previous = stmt.oneDay.get(classId, date)?.updated_at;
    const previousMs = Date.parse(previous || '');
    const wallClockMs = Date.now();
    const timestamp = new Date(Number.isFinite(previousMs) && previousMs >= wallClockMs ? previousMs + 1 : wallClockMs).toISOString();
    stmt.upsertDay.run(classId, date, JSON.stringify(entries || {}), timestamp);
    const items = reconcileDayItems(classId, date, entries, preferredItems, timestamp);
    stmt.touchClass.run(timestamp, classId);
    return { entries: entries || {}, items, updatedAt: timestamp };
  });

  // Reconcile at Node startup only. Workers have no legacy files and can
  // wake often. The idempotent local reconciliation also
  // repairs item rows after temporarily rolling back to an older image that
  // only knows how to update homework.entries.
  const reconcileAllTx = db.transaction(() => {
    for (const row of stmt.allDays.all()) {
      const entries = JSON.parse(row.entries || '{}');
      reconcileDayItems(row.class_id, row.date, entries, null, row.updated_at || nowIso());
    }
    stmt.setSchemaMeta.run('homework_items', '1');
  });
  if (reconcile) reconcileAllTx();
  migrateRobots(db,vault);
  function readClass(row) {
    const cls=mapClass(row);
    if (!cls) return cls;
    const meta=db.prepare('SELECT value FROM schema_meta WHERE key=?').get('push:qq_official:'+cls.id);
    const {botId,boundApp}=meta?JSON.parse(meta.value):{};
    if (boundApp) cls.qq.boundApp=boundApp;
    if (botId) Object.assign(cls.qq,{botId,robotClass:cls.id});
    if (cls.qq.appSecret?.startsWith('vault1:')) {
      if (!vault) throw Error('QQ vault unavailable');
      cls.qq.appSecret=vault.open('class:'+cls.id,cls.qq.appSecret);
    }
    return cls;
  }

  return {
    epoch() { return db.prepare("SELECT value FROM schema_meta WHERE key='epoch'").get()?.value || ''; },
    vault,
    restore(snapshot) {
      // Refuse incompatible keys before replacing the running school database.
      for (const row of snapshot?.tables?.classes || []) {
        if (row.qq_app_secret?.startsWith('vault1:')) vault.open('class:'+row.id,row.qq_app_secret);
      }
      for (const row of snapshot?.tables?.schema_meta || []) {
        if (!row.key.startsWith('push:robot:')) continue;
        const b=JSON.parse(row.value);
        vault.open(b.id+':'+b.appId+':'+b.owner,b.secret);
      }
      restoreSnapshot(db,snapshot);
      migrateRobots(db,vault);
    },
    robotRows() {
      return db.prepare("SELECT value FROM schema_meta WHERE key LIKE 'push:robot:%'").all().map(row=>JSON.parse(row.value));
    },
    removeRobot(id) { db.prepare("DELETE FROM schema_meta WHERE key=?").run('push:robot:'+id); },
    setupState() {
      const meta = key => db.prepare('SELECT value FROM schema_meta WHERE key=?').get(key)?.value;
      const cls = this.getClass(DEFAULT_CLASS_ID);
      const available = !meta('school') && cls?.name === '默认班级' && !cls.archived &&
        this.listClasses().length === 1 && this.listUsers().length === 1 &&
        !db.prepare('SELECT 1 FROM homework LIMIT 1').get() && !this.getSubjectPins(DEFAULT_CLASS_ID).length;
      return { available, school: meta('school') || '', demo: meta('demo') || '' };
    },
    onboard({ school, name, subjects, username, passwordHash }) {
      return db.transaction(() => {
        if (!this.setupState().available) return false;
        stmt.setSchemaMeta.run('school', school);
        this.updateClass(DEFAULT_CLASS_ID, { name, slug: 'default' });
        this.setSubjects(DEFAULT_CLASS_ID, subjects);
        this.upsertUser({ username, passwordHash, role: 'classroom', classId: DEFAULT_CLASS_ID });
        return true;
      }).immediate();
    },
    demo(enable, today, tomorrow) {
      return db.transaction(() => {
        const previous = this.setupState().demo;
        if (enable && !previous) {
          const id = 'demo_' + randomUUID().slice(0, 8);
          this.createClass({ id, name: '演示班 · 体验用', slug: id.replace('_', '-') });
          stmt.setSchemaMeta.run('demo', id);
          const items = [
            { subject: '语文', content: '朗读课文，摘抄两个比喻句。', dueDate: tomorrow },
            { subject: '数学', content: '练习册第 18 页。', dueDate: tomorrow },
            { subject: '英语', content: '跟读 Unit 3 对话。' }
          ];
          this.saveDay(id, today, Object.fromEntries(items.map(i => [i.subject, i.content])), items);
          const yesterday = new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
          this.saveDay(id, yesterday, { 数学: '错题订正' }, [{ subject:'数学', content:'错题订正', dueDate: today }]);
          return id;
        }
        if (!enable && previous) {
          if (!/^demo_[a-f0-9]{8}$/.test(previous) || this.listUsers().some(u => u.classId === previous) ||
              this.countActiveClasses() <= 1 && !this.getClass(previous)?.archived) return false;
          stmt.deleteClassHomework.run(previous);
          stmt.deleteClassRow.run(previous);
          stmt.setSchemaMeta.run('demo', '');
        }
        return enable ? previous : '';
      }).immediate();
    },
    getDefaultClassId() {
      return DEFAULT_CLASS_ID;
    },
    getClass(classId) {
      return readClass(stmt.getClass.get(classId));
    },
    getClassBySlug(slug) {
      return readClass(stmt.getClassBySlug.get(slug));
    },
    listClasses() {
      return stmt.listClasses.all().map(readClass);
    },
    dashboard(today) {
      return stmt.boardStats.all({ today }).map(({ subjects, ...row }) => {
        const channels = new Map();
        for (const event of stmt.latestDelivery.all(row.id, today)) {
          const channel = event.action.split('.')[0];
          const details=JSON.parse(event.details);
          if (channel==='qq' && retiredDelivery(details)) continue;
          if (!channels.has(channel)) channels.set(channel, {...details,id:event.id});
          if (channels.size === 2) break;
        }
        const results = [...channels.values()];
        const failures=results.filter(r=>!r.ok && !r.pending);
        const cleared=this.getPushState(row.id,'delivery_ack');
        const failureId=Math.max(0,...failures.map(r=>r.id));
        const delivery = failureId && !(cleared.day===today && cleared.id>=failureId) ? 'failed' :
          results.some(r=>r.pending) ? 'pending' : failureId ? 'acknowledged' : results.some(r=>r.sent) ? 'sent' : 'none';
        return { ...row, total: JSON.parse(subjects).length, delivery, failureId,
          needsRobotHelp: !!this.getPushState(row.id, 'qq_official').help };
      });
    },
    pushHistory(classId) {
      return stmt.pushHistory.all(classId, 100).map(row => {
        const details=JSON.parse(row.details);
        const channel=row.action.split('.')[0];
        if (channel==='qq' && retiredDelivery(details)) {
          details.retired=true;
          delete details.provider;
        }
        return {id:row.id,actor:row.actor,channel,scheduled:row.action.endsWith('_scheduled'),
          date:row.target,createdAt:row.created_at,...details};
      });
    },
    backupSettings() {
      const row = db.prepare('SELECT * FROM backup_settings WHERE id=1').get();
      return { enabled: !!row?.enabled, time: row?.time || '02:00', lastDate: row?.last_date || null };
    },
    setBackupSettings(enabled, time) {
      db.prepare(`INSERT INTO backup_settings(id,enabled,time) VALUES(1,?,?)
        ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,time=excluded.time`).run(Number(enabled), time);
    },
    markBackup(date) {
      db.prepare('UPDATE backup_settings SET last_date=? WHERE id=1').run(date);
    },
    hasClassroomAccount(classId) {
      return Boolean(stmt.classClassroom.get(classId));
    },
    getClassTeacher(classId) {
      return stmt.classTeacher.get(classId)?.username || null;
    },
    listClassesWithTeacher() {
      return stmt.listClasses.all().map(row => {
        const cls = mapClass(row);
        const classrooms = stmt.classClassrooms.all(cls.id).map(user => user.username);
        return {
          id: cls.id,
          name: cls.name,
          slug: cls.slug,
          fontScale: cls.fontScale,
          boardTheme: cls.boardTheme,
          teacher: stmt.classTeacher.get(cls.id)?.username || null,
          classroom: classrooms[0] || null,
          classrooms,
          archived: cls.archived,
          archivedAt: cls.archivedAt
        };
      });
    },
    createClass({ id, name, slug, subjects }) {
      const now = nowIso();
      const list = Array.isArray(subjects) && subjects.length ? subjects : defaultSubjects;
      stmt.createClass.run(id, name, slug, JSON.stringify(list), now, now);
    },
    updateClass(id, { name, slug }) {
      stmt.updateClass.run(name, slug, nowIso(), id);
    },
    saveClassWithTeacher({ id, name, slug, create, teacher }) {
      return db.transaction(() => {
        const { username, passwordHash } = teacher || {};
        const account = username ? this.getUser(username) : null;
        if (account && (account.role !== 'teacher' || (account.classId && account.classId !== id))) {
          return 'teacher_unavailable';
        }
        if (username && !account && !passwordHash) return 'initial_password_required';

        if (create) {
          const entry = name.slice(0, -1);
          if (this.getUser(entry) || entry === username) return 'entry_taken';
          this.createClass({ id, name, slug });
          this.upsertUser({ username:entry, role:'classroom', classId:id, passwordHash:'' });
        }
        else this.updateClass(id, { name, slug });

        if (teacher && username !== (this.getClassTeacher(id) || '')) {
          for (const previous of stmt.classTeachers.all(id)) {
            if (previous.username !== username) this.updateUserProfile(previous.username, { role: 'teacher' });
          }
        }
        if (username && !account) {
          this.upsertUser({ username, role: 'teacher', passwordHash, classId: id, mustChangePassword: true });
        } else if (account) {
          if (account.classId !== id) this.updateUserProfile(username, { role: 'teacher', classId: id });
          if (passwordHash) this.setPassword(username, passwordHash, true);
        }
        return null;
      }).immediate();
    },
    setClassArchived(id, archived) {
      stmt.setClassArchived.run(archived ? nowIso() : null, nowIso(), id);
    },
    countActiveClasses() {
      return stmt.countActiveClasses.get().n;
    },
    deleteClass(id) {
      const tx = db.transaction(() => {
        stmt.deleteClassHomework.run(id);
        stmt.unbindClassUsers.run(nowIso(), id);
        stmt.deleteClassRow.run(id);
        db.prepare("DELETE FROM schema_meta WHERE key IN (?,?)").run('retired:qq:'+id,'push:qq_manager:'+id);
        db.prepare("DELETE FROM schema_meta WHERE key = ?").run('push:qq_official:' + id);
        db.prepare("DELETE FROM schema_meta WHERE key = ?").run('push:qmsg:' + id);
        db.prepare('DELETE FROM schema_meta WHERE key=?').run('class_pin:'+id);
        db.prepare('DELETE FROM schema_meta WHERE key=?').run('push:delivery_ack:'+id);
        if (this.setupState().demo === id) stmt.setSchemaMeta.run('demo', '');
      });
      tx();
    },
    setSubjects(classId, subjects) {
      stmt.setSubjects.run(JSON.stringify(subjects), nowIso(), classId);
    },
    setFontScale(classId, scale) {
      stmt.setFontScale.run(scale, nowIso(), classId);
    },
    setBoardTheme(classId, theme) {
      stmt.setBoardTheme.run(theme, nowIso(), classId);
    },
    getState(classId, limit) {
      const cls = this.getClass(classId);
      if (!cls) return null;
      const days = {};
      for (const row of stmt.recentDays.all(classId, limit)) {
        days[row.date] = {
          entries: JSON.parse(row.entries || '{}'),
          items: stmt.dayItems.all(classId, row.date).map(mapHomeworkItem),
          updatedAt: row.updated_at
        };
      }
      return { subjects: subjectsOf(cls), days, updatedAt: cls.updatedAt };
    },
    getTodayState(classId, today) {
      const cls = this.getClass(classId);
      if (!cls) return null;
      const row = stmt.oneDay.get(classId, today);
      const days = row ? { [today]: {
        entries: JSON.parse(row.entries || '{}'),
        items: stmt.dayItems.all(classId, today).map(mapHomeworkItem),
        updatedAt: row.updated_at
      } } : {};
      return { subjects: subjectsOf(cls), days, updatedAt: cls.updatedAt };
    },
    getEntries(classId, date) {
      const row = stmt.oneDay.get(classId, date);
      return row ? JSON.parse(row.entries || '{}') : {};
    },
    getDay(classId, date) {
      const row = stmt.oneDay.get(classId, date);
      return row ? {
        entries: JSON.parse(row.entries || '{}'),
        items: stmt.dayItems.all(classId, date).map(mapHomeworkItem),
        updatedAt: row.updated_at
      } : { entries: {}, items: [], updatedAt: null };
    },
    getReminders(classId,date) {
      return stmt.reminders.all(classId,date).map(mapHomeworkItem);
    },
    historyChoices(classId,subject,today,assigned) {
      return stmt.historyChoices.all({classId,subject,today,assigned}).map(mapHomeworkItem);
    },
    setReminder(classId,date,subject,id,visible) {
      return db.transaction(()=>{
        if (this.getLockedSubjects(classId,date).includes(subject)) return {error:'该学科已锁定，请先解锁',status:423};
        const item=db.prepare('SELECT * FROM homework_items WHERE class_id=? AND subject=? AND id=? AND assigned_date<?')
          .get(classId,subject,id,date);
        if (!item || (visible && item.due_date && item.due_date<date))
          return {error:'原作业不存在或已过上交日期，请重新选择',status:409};
        const sql=visible?'INSERT OR IGNORE INTO homework_reminders(class_id,display_date,item_id) VALUES (?,?,?)':
          'DELETE FROM homework_reminders WHERE class_id=? AND display_date=? AND item_id=?';
        return {changed:db.prepare(sql).run(classId,date,id).changes>0};
      }).immediate();
    },
    getDueItems(classId, date) {
      return stmt.dueItems.all(classId, date).map(mapHomeworkItem);
    },
    getSubjectPins(classId) {
      return stmt.pinRows.all(classId);
    },
    setSubjectPin(classId, subject, pinHash) {
      stmt.setSubjectPin.run(classId, subject, pinHash);
    },
    getLockedSubjects(classId, date) {
      return stmt.lockedSubjects.all(classId, date).map(row => row.subject);
    },
    setSubjectLock(classId, date, subject, locked) {
      const query = locked ? stmt.lockSubject : stmt.unlockSubject;
      return query.run(classId, date, subject).changes > 0;
    },
    saveDay(classId, date, entries, preferredItems, options) {
      return saveDayTx.immediate(classId, date, entries, preferredItems, options);
    },
    getUser(username) {
      return mapUser(stmt.getUser.get(username));
    },
    listUsers() {
      return stmt.listUsers.all().map(row => ({ needsPassword: !!row.pending, username: row.username, role: row.role, mustChangePassword: !!row.must_change_password, classId: row.class_id || null, createdAt: row.created_at || '', updatedAt: row.updated_at || null }));
    },
    countAdmins() {
      return stmt.countAdmins.get().n;
    },
    upsertUser({ username, role, passwordHash, classId = null, mustChangePassword = false, createdAt }) {
      const now = nowIso();
      stmt.upsertUser.run({
        username,
        role,
        passwordHash,
        mustChangePassword: mustChangePassword ? 1 : 0,
        classId,
        createdAt: createdAt || now,
        updatedAt: now
      });
    },
    setPassword(username, passwordHash, mustChangePassword = false) {
      stmt.setPassword.run(passwordHash, mustChangePassword ? 1 : 0, nowIso(), username);
      stmt.deleteUserSessions.run(username);
    },
    updateUserProfile(username, { role, classId = null }) {
      stmt.updateUserProfile.run(role, classId, nowIso(), username);
      stmt.deleteUserSessions.run(username);
    },
    deleteUser(username) {
      stmt.deleteUser.run(username);
      stmt.deleteUserSessions.run(username);
    },
    getSession(token) {
      const row = stmt.getSession.get(token);
      return row ? { token: row.token, username: row.username, createdAt: row.created_at, lastSeenAt: row.last_seen_at || null } : null;
    },
    createSession(token, username) {
      const now = nowIso();
      stmt.createSession.run(token, username, now, now);
    },
    deleteSession(token) {
      stmt.deleteSession.run(token);
    },
    gcSessions(cutoffIso) {
      return stmt.gcSessions.run(cutoffIso).changes;
    },
    getSchedule(classId) {
      const cls = this.getClass(classId);
      return cls ? cls.wecom : { enabled: false, time: '18:00', webhook: '' };
    },
    setSchedule(classId, { active = true, enabled, time, webhook, lastSentDate }) {
      stmt.setSchedule.run(active ? 1 : 0, enabled ? 1 : 0, time, webhook, lastSentDate || null, nowIso(), classId);
    },
    markScheduleSent(classId, date) {
      stmt.markSent.run(date, classId);
    },
    listEnabledSchedules() {
      return stmt.enabledSchedules.all().map(row => ({
        classId: row.id,
        schedule: { enabled: true, time: row.wecom_time, webhook: row.wecom_webhook, lastSentDate: row.wecom_last_sent_date || undefined }
      }));
    },
    getQqSchedule(classId) {
      const cls = this.getClass(classId);
      return cls ? cls.qq : { enabled: false, time: '18:00', groupOpenid: '' };
    },
    classPin(classId) {
      return db.prepare('SELECT value FROM schema_meta WHERE key=?').get('class_pin:'+classId)?.value;
    },
    setClassPin(classId, hash) { stmt.setSchemaMeta.run('class_pin:'+classId, hash); },
    getPushState(classId, provider) {
      const row = db.prepare('SELECT value FROM schema_meta WHERE key=?').get('push:' + provider + ':' + classId);
      return row ? JSON.parse(row.value) : {};
    },
    setPushState(classId, provider, value) {
      stmt.setSchemaMeta.run('push:' + provider + ':' + classId, JSON.stringify(value));
    },
    releaseSystem(identity, stored, targets) {
      db.transaction(()=>{
        const clear=db.prepare("UPDATE classes SET qq_app_id='',qq_app_secret='' WHERE id=?");
        for (const id of stored) clear.run(id);
        // Stale columns may also exist on a personal binding. Never reset its target or plan.
        const detach=db.prepare("UPDATE classes SET qq_group_openid='',qq_active=0,qq_enabled=0,updated_at=? WHERE id=?");
        for (const id of targets) {
          detach.run(nowIso(),id);
          this.setPushState(id,'qq_official',{revision:randomUUID()});
        }
        this.setPushState(identity,'retired_system',{disabled:true});
      }).immediate();
    },
    saveQqBinding(classId, schedule, state, provider = 'qq_official') {
      db.transaction(() => {
        this.setQqSchedule(classId, schedule);
        this.setPushState(classId, provider, state);
      }).immediate();
    },
    setQqSchedule(classId, { active = true, enabled, time, groupOpenid, appId = '', appSecret = '', lastSentDate }) {
      if (appSecret && vault) appSecret=vault.seal('class:'+classId,appSecret);
      stmt.setQqSchedule.run(active ? 1 : 0, enabled ? 1 : 0, time, groupOpenid, appId, appSecret, lastSentDate || null, nowIso(), classId);
    },
    reserveQqSend(classId,date) {
      return db.prepare(`UPDATE classes SET qq_last_sent_date=? WHERE id=? AND archived_at IS NULL AND qq_active=1
        AND qq_enabled=1 AND coalesce(qq_last_sent_date,'')<>?`).run(date,classId,date).changes>0;
    },
    markQqScheduleSent(classId, date) {
      stmt.markQqSent.run(date, classId);
    },
    listEnabledQqSchedules() {
      return stmt.enabledQqSchedules.all().map(row => ({
        classId: row.id,
        schedule: { enabled: true, time: row.qq_time, groupOpenid: row.qq_group_openid, lastSentDate: row.qq_last_sent_date || undefined }
      }));
    },
    addAudit({ actor, action, classId = null, target = null, details = {}, ip = null }) {
      const result = stmt.insertAudit.run(actor, action, classId, target, JSON.stringify(details || {}), nowIso(), ip);
      const id = Number(result.lastInsertRowid);
      if (id % 100 === 0) stmt.pruneAudit.run(20_000);
      return id;
    },
    listAudit(classId, limit = 100) {
      const bounded = Math.max(1, Math.min(200, Number(limit) || 100));
      const rows = classId ? stmt.listAuditByClass.all(classId, bounded) : stmt.listAuditAll.all(bounded);
      return rows.map(row => ({
        id: row.id,
        actor: row.actor,
        ip: row.ip || null,
        action: row.action,
        classId: row.class_id || null,
        target: row.target || null,
        details: JSON.parse(row.details || '{}'),
        createdAt: row.created_at
      }));
    },
    close() {
      db.close();
    }
  };
}
