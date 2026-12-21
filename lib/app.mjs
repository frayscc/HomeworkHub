import { nativePasswords } from './password.mjs';
import { isIP } from 'node:net';
import crypto from 'node:crypto';
import { DEFAULT_CLASS_ID } from './store.mjs';
import { createQqTokenProvider, createTextSender, formatHomeworkText, isAllowedWecomWebhook } from './push.mjs';
import { createRobotManager } from './robots.mjs';
import { createQqProvider } from './qq-provider.mjs';
import { shouldRunSchedule } from './schedule.mjs';

const CN = {
  none: '无',
  chinese: '语文',
  math: '数学',
  english: '英语',
  physics: '物理',
  chemistry: '化学',
  history: '历史',
  civics: '道法'
};
export const defaultSubjects = [CN.chinese, CN.math, CN.english, CN.physics, CN.chemistry, CN.history, CN.civics];

// Never enable classroom maintenance with a key copied from an old deployment guide.
const exampleKeys = new Set([
  'replace-with-a-private-maintenance-key',
  'choose-a-private-string-of-at-least-8-characters'
]);

export function maintenanceKeyMatches(configured, candidate) {
  const key = String(configured || '');
  if ([...key.trim()].length < 8 || exampleKeys.has(key.trim())) return false;
  const expected = Buffer.from(key);
  const received = Buffer.from(String(candidate || ''));
  return received.length === expected.length && crypto.timingSafeEqual(expected, received);
}

export function createApp({ store, backups, env, serveAsset, uptime, initialPasswordFile, startQrConnect, passwords = nativePasswords, fetchRequest = fetch }) {
  const { hashPassword, verifyPassword } = passwords;
  const clients = new Set();
  const SESSION_COOKIE = 'homework_session';
  const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 120; // admin / teacher: ~4 months
  const CLASSROOM_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 180; // fixed classroom terminal: one semester
  const LOGIN_WINDOW_MS = 60_000;
  const LOGIN_MAX_ATTEMPTS = 5;
  const MIN_PASSWORD_LENGTH = 8;
  const loginAttempts = new Map();
  const MAX_BODY_BYTES = 1024 * 1024;
  const MAX_HOMEWORK_ITEMS_PER_DAY = 200;
  const MAX_HOMEWORK_ITEM_LENGTH = 1000;
  const STATE_RECENT_DAYS = 60;
  const SSE_HEARTBEAT_MS = 25_000;
  const COOKIE_SECURE = env.COOKIE_SECURE !== '0';
  const APP_VERSION = String(env.APP_VERSION || 'dev').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80) || 'dev';
  const APP_TIMEZONE = env.TZ || 'Asia/Shanghai';
  const TRUST_PROXY = env.TRUST_PROXY === '1';
  const CLASSROOM_MAINTENANCE_KEY = String(env.CLASSROOM_MAINTENANCE_KEY || '');
  const CLASSROOM_MAINTENANCE_TTL_MS = 10 * 60 * 1000;
  const SCHEDULE_GRACE_MINUTES = Math.max(0, Math.min(1440, Number(env.SCHEDULE_GRACE_MINUTES) || 180));
  const classroomMaintenance = new Map();
  const getToken = createQqTokenProvider(fetchRequest);
  const sendText = createTextSender(fetchRequest, getToken);
  const robots=createRobotManager({store,env,startQrConnect,userForToken,recordAudit,getToken,fetchRequest});
  const qq = createQqProvider({ robots, store, env, userForToken, recordAudit, getToken, sendText, fetchRequest });
  const qqBindings = qq.binding;
  // Existing channel names stay stable in schedules and delivery history.
  const providers = new Map([
    ['wecom', { id:'wecom', settings:key=>store.getSchedule(key), listScheduled:()=>store.listEnabledSchedules(),
      markSent:(key,date)=>store.markScheduleSent(key,date),
      describe:(_key,{webhook,...safe})=>({...safe,hasWebhook:Boolean(webhook)}),
      save(key,settings,body) {
        settings.webhook = String(body.webhook ?? settings.webhook).trim();
        if ((settings.webhook || (settings.active && settings.enabled)) && !isAllowedWecomWebhook(settings.webhook))
          return '请输入有效的企业微信 Webhook';
        store.setSchedule(key,settings);
      },
      send:(_id,settings,text)=>sendText('wecom',settings,text) }],
    ['qq',qq]
  ]);

  const superPin = env.SUPER_ADMIN_PIN || '';
  const superPinHash = /^\d{8,12}$/.test(superPin) ? hashPassword(superPin) : null;

  function resolveInitialAdminPassword() {
    const fromEnv = String(env.ADMIN_PASSWORD || '').trim();
    if (fromEnv && !validPassword(fromEnv)) throw new Error('ADMIN_PASSWORD must contain 8–128 characters');
    if (fromEnv) return { password: fromEnv, generated: false };
    return { password: crypto.randomBytes(18).toString('base64url'), generated: true };
  }

  function bootstrapAdmin() {
    if (store.getUser('admin')) return;
    const { password, generated } = resolveInitialAdminPassword();
    if (generated) initialPasswordFile.write(password);
    store.upsertUser({
      username: 'admin',
      role: 'admin',
      passwordHash: hashPassword(password),
      mustChangePassword: generated,
      classId: null
    });
    if (generated) console.warn('[auth] Read initial-admin-password.txt in the data directory privately. Change the password on first login.');
  }

  function parseCookies(req) {
    return Object.fromEntries(String(req.headers.cookie || '')
      .split(';')
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => {
        const index = part.indexOf('=');
        return index === -1 ? [part, ''] : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }));
  }

  function sessionCookie(value, maxAge) {
    // Emit both Max-Age and an absolute Expires date. Safari/WebKit can treat a
    // Max-Age-only cookie as a session cookie and drop it when the tab/window
    // closes; an explicit Expires keeps the session persistent across browsers.
    const expires = new Date(Date.now() + maxAge * 1000).toUTCString();
    const flags = ['Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`, `Expires=${expires}`];
    if (COOKIE_SECURE) flags.push('Secure');
    return `${SESSION_COOKIE}=${value}; ${flags.join('; ')}`;
  }

  function sessionMaxAge(user) {
    return user?.role === 'classroom' ? CLASSROOM_SESSION_MAX_AGE_SECONDS : SESSION_MAX_AGE_SECONDS;
  }

  function setSessionCookie(res, token, user) {
    res.setHeader('set-cookie', sessionCookie(encodeURIComponent(token), sessionMaxAge(user)));
  }

  function clearSessionCookie(res) {
    res.setHeader('set-cookie', sessionCookie('', 0));
  }

  function isSessionExpired(session, user) {
    const created = Date.parse(session?.createdAt || '');
    if (!Number.isFinite(created)) return false;
    return Date.now() - created > sessionMaxAge(user) * 1000;
  }

  function userForToken(token) {
    if (!token) return null;
    const session = store.getSession(token);
    if (!session) return null;
    const user = store.getUser(session.username);
    if (!user || isSessionExpired(session, user)) return null;
    return user ? { username: user.username, role: user.role, classId: user.classId, mustChangePassword: user.mustChangePassword } : null;
  }

  function getSessionUser(req) {
    return userForToken(parseCookies(req)[SESSION_COOKIE]);
  }

  function hasClassroomMaintenance(req) {
    const token = parseCookies(req)[SESSION_COOKIE];
    const expiresAt = token ? classroomMaintenance.get(token) : 0;
    if (!expiresAt || expiresAt <= Date.now()) {
      if (token) classroomMaintenance.delete(token);
      return false;
    }
    return true;
  }

  function gcSessions() {
    qqBindings.prune();
    try {
      const cutoff = new Date(Date.now() - CLASSROOM_SESSION_MAX_AGE_SECONDS * 1000).toISOString();
      const removed = store.gcSessions(cutoff);
      for (const [token, expiresAt] of classroomMaintenance) if (expiresAt <= Date.now()) classroomMaintenance.delete(token);
      pruneLoginAttempts();
      if (removed) console.log(`[gc] removed ${removed} expired session(s)`);
    } catch (error) {
      console.error('[gc] session cleanup failed', error);
    }
  }

  function clientIp(req) {
    const forwarded = TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : '';
    const address = isIP(forwarded) ? forwarded : req.socket?.remoteAddress;
    if (!isIP(address || '')) return null;
    return address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
  }

  function validPassword(password) {
    const length = [...String(password || '')].length;
    return length >= MIN_PASSWORD_LENGTH && length <= 128;
  }

  function isSameOriginRequest(req) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '')) return true;
    const origin = String(req.headers.origin || '');
    if (!origin) return true;
    try {
      const forwardedHost = TRUST_PROXY ? req.headers['x-forwarded-host'] : '';
      const expectedHost = String(forwardedHost || req.headers.host || '').split(',')[0].trim();
      const forwardedProto = TRUST_PROXY ? req.headers['x-forwarded-proto'] : '';
      const expectedProto = String(forwardedProto || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
      const parsed = new URL(origin);
      return parsed.host === expectedHost && parsed.protocol === `${expectedProto}:`;
    } catch {
      return false;
    }
  }

  function loginRateState(key) {
    const rec = loginAttempts.get(key);
    if (!rec || Date.now() > rec.resetAt) return null;
    return rec;
  }

  function registerLoginFailure(key) {
    const now = Date.now();
    const rec = loginAttempts.get(key);
    if (!rec || now > rec.resetAt) {
      loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    } else {
      rec.count += 1;
    }
  }

  function pruneLoginAttempts() {
    const now = Date.now();
    for (const [key, rec] of loginAttempts) {
      if (now > rec.resetAt) loginAttempts.delete(key);
    }
  }

  function hasRole(req, roles) {
    const user = getSessionUser(req);
    if (user && roles.includes(user.role)) return user;
    return null;
  }

  function redirect(res, location) {
    res.writeHead(302, { location, 'cache-control': 'no-store' });
    res.end();
  }

  // The app is closed: only these paths are reachable without a session — the
  // health check, the login page, the assets the login page needs to render,
  // and the auth endpoints themselves. Everything else (pages, homework data,
  // SSE) requires login, so no anonymous visitor can see any class.
  const PUBLIC_PATHS = new Set([
    '/healthz',
    '/login.html',
    '/styles.css',
    '/sw.js',
    '/api/auth/login',
    '/api/auth/me',
    '/api/auth/logout',
    '/api/meta'
  ]);

  const PASSWORD_CHANGE_PATHS = new Set([
    '/change-password.html',
    '/api/auth/me',
    '/api/auth/logout',
    '/api/users/password',
    '/api/classroom/maintenance',
    '/api/meta',
    '/styles.css',
    '/sw.js'
  ]);

  function isPublicPath(pathname) {
    return PUBLIC_PATHS.has(pathname) || pathname.startsWith('/fonts/');
  }

  // Where each role lands after signing in: classroom accounts go to the entry
  // page, teachers and admins to the management backend.
  function landingPage(role) {
    return role === 'classroom' ? '/classroom.html' : '/admin.html';
  }

  function tomorrowSummary(classId, today) {
    const date = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    const counts = new Map();
    const visible = new Set(store.getClass(classId)?.subjects);
    for (const item of store.getDueItems(classId, date)) {
      if (visible.has(item.subject) && item.assignedDate <= today) counts.set(item.subject, (counts.get(item.subject) || 0) + 1);
    }
    return { today, counts: Object.fromEntries(counts) };
  }

  function classStateForUser(classId, user) {
    const state = user ? store.getState(classId, STATE_RECENT_DAYS) : store.getTodayState(classId, todayKey());
    if (!state) return state;
    state.today = todayKey();
    if (user?.role === 'classroom') {
      for (const date of Object.keys(state.days || {})) if (date > state.today) delete state.days[date];
    }
    state.timezone = APP_TIMEZONE;
    state.appVersion = APP_VERSION;
    if (user) state.epoch = store.epoch();
    if (user) state.subjectLocks = subjectLockState(classId, state.today);
    const cls = store.getClass(classId);
    if (cls) {
      state.class = { id: cls.id, name: cls.name, slug: cls.slug, fontScale: cls.fontScale, boardTheme: cls.boardTheme, archived: cls.archived, archivedAt: cls.archivedAt };
      state.tomorrow = tomorrowSummary(classId, state.today);
      for (const day of Object.values(state.days || {})) day.items = sortItemsForClass(cls, day.items || []);
    }
    return state;
  }

  function sortItemsForClass(cls, items) {
    const subjectRank = new Map((cls?.subjects || []).map((subject, index) => [subject, index]));
    return [...items].sort((left, right) =>
      (subjectRank.get(left.subject) ?? 999) - (subjectRank.get(right.subject) ?? 999) ||
      left.assignedDate.localeCompare(right.assignedDate) || left.sortOrder - right.sortOrder
    );
  }

  function slugify(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
  }

  // Resolve which class a request targets. Teachers are pinned to their own
  // class (any ?class= override is ignored); admins and anonymous viewers may
  // pass ?class=<id|slug>. Only an omitted class selects the default.
  function resolveClassId(url, user) {
    if (user && user.role !== 'admin') return user.classId || null; // teacher & classroom pinned
    const requested = url.searchParams.get('class');
    if (requested) {
      if (store.getClass(requested)) return requested;
      const bySlug = store.getClassBySlug(requested);
      return bySlug?.id || null;
    }
    return DEFAULT_CLASS_ID;
  }

  function canManageClassroomUser(user, target) {
    return user.role === 'teacher' && user.classId && target?.role === 'classroom' &&
      target.classId === user.classId && !store.getClass(user.classId)?.archived;
  }

  function subjectLockState(classId, date) {
    const locked = store.getLockedSubjects(classId, date);
    return {
      date, locked,
      classPinConfigured: !!store.classPin(classId),
      configured: store.getSubjectPins(classId).map(row => row.subject),
      items: locked.length ? store.getDay(classId, date).items.filter(item => locked.includes(item.subject)) : []
    };
  }

  function rejectArchivedClass(res, classId) {
    const cls = classId ? store.getClass(classId) : null;
    if (!cls?.archived) return false;
    sendJson(res, { ok: false, error: 'class is archived' }, 409);
    return true;
  }

  function broadcast(classId, event) {
    for (const client of clients) {
      if (client.classId !== classId) continue;
      try {
        const user = userForToken(client.token);
        if (!user) throw new Error('expired session');
        if (event.type === 'day' && user.role === 'classroom' &&
            event.date > event.today) continue;
        const text = `data: ${JSON.stringify({ appVersion: APP_VERSION, ...event })}\n\n`;
        client.res.write(text);
      } catch {
        clients.delete(client);
        try { client.res.end(); } catch {}
      }
    }
  }

  function sendJson(res, data, status = 200) {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-homeworkhub-version': APP_VERSION
    });
    res.end(JSON.stringify(data));
  }

  function recordAudit(user, action, { classId = null, target = null, details = {} } = {}, req = null) {
    try {
      store.addAudit({ actor: user?.username || 'system', action, classId, target, details, ip: req ? clientIp(req) : null });
    } catch (error) {
      console.error('[audit] failed', error);
    }
  }

  class PayloadTooLargeError extends Error {}

  async function readRawBody(req, limit = MAX_BODY_BYTES) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) {
        throw new PayloadTooLargeError('request body too large');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function readBody(req) {
    const text = (await readRawBody(req)).toString('utf8');
    return text ? JSON.parse(text) : {};
  }

  function todayKey() {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = Object.fromEntries(formatter.formatToParts(new Date()).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function isValidDateKey(value) {
    const text = String(value || '');
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }

  function sameEntries(left, right) {
    return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
  }

  function mergeEntries(base, local, remote) {
    const merged = {};
    const conflicts = [];
    const keys = new Set([...Object.keys(base || {}), ...Object.keys(local || {}), ...Object.keys(remote || {})]);
    for (const key of keys) {
      const before = String(base?.[key] ?? '');
      const mine = String(local?.[key] ?? '');
      const theirs = String(remote?.[key] ?? '');
      if (mine === before) merged[key] = theirs;
      else if (theirs === before || mine === theirs) merged[key] = mine;
      else conflicts.push(key);
    }
    return { entries: merged, conflicts };
  }

  function normalizeEntriesPayload(value, allowedSubjects) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { entries: {}, error: null };
    const allowed = new Set(allowedSubjects);
    const entries = {};
    let itemCount = 0;
    for (const [subject, raw] of Object.entries(value)) {
      if (!allowed.has(subject)) return { error: `unknown subject: ${subject}` };
      const text = String(raw ?? '').replace(/\r/g, '');
      const lines = text.split('\n').map(line => line.trim()).filter(line => line && line !== CN.none && line !== '—');
      if (lines.some(line => line.length > MAX_HOMEWORK_ITEM_LENGTH)) return { error: `homework item too long: ${subject}` };
      itemCount += lines.length;
      entries[subject] = text;
    }
    if (itemCount > MAX_HOMEWORK_ITEMS_PER_DAY) return { error: 'too many homework items' };
    return { entries, error: null };
  }

  function normalizeItemsPayload(value, assignedDate, allowedSubjects) {
    if (!Array.isArray(value)) return { error: 'items must be an array' };
    if (value.length > MAX_HOMEWORK_ITEMS_PER_DAY) return { error: 'too many homework items' };
    const allowed = new Set(allowedSubjects);
    const seenIds = new Set();
    const subjectOrder = new Map();
    const items = [];
    for (const raw of value) {
      const subject = String(raw?.subject || '').trim();
      const rawContent = String(raw?.content || '');
      if (/\r|\n/.test(rawContent)) return { error: 'homework item content must be a single line' };
      const content = rawContent.trim();
      const id = String(raw?.id || '').trim();
      const dueDate = raw?.dueDate ? String(raw.dueDate) : null;
      if (!allowed.has(subject)) return { error: `unknown subject: ${subject}` };
      if (!content || content === CN.none || content === '—') continue;
      if (content.length > MAX_HOMEWORK_ITEM_LENGTH) return { error: `homework item too long: ${subject}` };
      if (id && (id.length > 100 || seenIds.has(id))) return { error: 'invalid or duplicate homework item id' };
      if (dueDate && (!isValidDateKey(dueDate) || dueDate <= assignedDate)) return { error: 'due date must be after assigned date' };
      if (id) seenIds.add(id);
      const sortOrder = subjectOrder.get(subject) || 0;
      subjectOrder.set(subject, sortOrder + 1);
      items.push({ id, subject, content, dueDate, sortOrder });
    }
    const grouped = Object.fromEntries(allowedSubjects.map(subject => [subject, []]));
    for (const item of items) grouped[item.subject].push(item.content);
    const entries = Object.fromEntries(allowedSubjects.map(subject => [subject, grouped[subject].join('\n')]));
    return { items, entries, error: null };
  }

  function mergeItemDueDates(baseItems, localItems, remoteItems) {
    const baseById = new Map(baseItems.filter(item => item.id).map(item => [item.id, item]));
    const remoteById = new Map(remoteItems.filter(item => item.id).map(item => [item.id, item]));
    const localById = new Map(localItems.filter(item => item.id).map(item => [item.id, item]));
    const conflicts = [];
    // Deleting a line on one device must not discard a deadline added on another.
    for (const [id, base] of baseById) {
      const mine = localById.get(id);
      const theirs = remoteById.get(id);
      if (Boolean(mine) !== Boolean(theirs) && ((mine || theirs).dueDate || null) !== (base.dueDate || null))
        conflicts.push(id);
    }
    const items = localItems.map(item => {
      if (!item.id) return item;
      const base = baseById.get(item.id);
      const remote = remoteById.get(item.id);
      if (!base || !remote) return item;
      const before = base.dueDate || null;
      const mine = item.dueDate || null;
      const theirs = remote.dueDate || null;
      if (mine === before) return { ...item, dueDate: theirs };
      if (theirs === before || mine === theirs) return item;
      conflicts.push(item.id);
      return item;
    });
    return { items, conflicts };
  }

  function deliveryResult({ ok, sent, total, error, provider, reference, pending }) {
    return { ok, sent, total, provider, reference, pending, error: ok ? undefined : error };
  }

  let lastBackupAttempt = 0;
  async function runDailyBackup() {
    if (restoring || backups.busy || Date.now() - lastBackupAttempt < 300_000) return;
    const settings = store.backupSettings();
    if (!settings.enabled) return;
    const { date, time } = currentLocalScheduleParts();
    if (settings.lastDate === date || time < settings.time) return;
    lastBackupAttempt = Date.now();
    try {
      const name = await backups.create(date);
      store.markBackup(date);
      recordAudit(null, 'backup.daily', { target: name });
    } catch (error) {
      console.error('[backup] daily backup failed', error);
      recordAudit(null, 'backup.failed');
    }
  }

  function teacherSchedule(user, classId, settings) {
    const info = qq.describe(classId,settings);
    if (robots.candidate(user,classId,settings.botId)) return info;
    return { active:info.active, enabled:info.enabled, time:info.time, provider:info.provider,
      capabilities:info.capabilities, mode:'websocket', help:info.help, botId:'',
      configured:false, bound:false, replacing:info.bound, status:'unbound' };
  }

  function homeworkText(classId, date, channel) {
    const cls = store.getClass(classId);
    const { items } = store.getDay(classId, date);
    const reminders=store.getReminders(classId,date).map(item=>({...item,reminder:true}));
    return formatHomeworkText(date, cls.subjects, items.concat(reminders), channel === "qq");
  }

  function currentLocalScheduleParts() {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    });
    const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}`
    };
  }

  let sendingSchedule = false;

  async function runScheduledSendTick() {
    if (restoring || sendingSchedule) return;
    sendingSchedule = true;
    try {
      const now = currentLocalScheduleParts();
      for (const [channel, provider] of providers) {
        const jobs = provider.listScheduled();
        for (const { classId, schedule } of jobs) {
          if (!shouldRunSchedule({
            nowDate: now.date, nowTime: now.time, scheduleTime: schedule.time,
            lastSentDate: schedule.lastSentDate, graceMinutes: SCHEDULE_GRACE_MINUTES
          })) continue;
          const current = provider.settings(classId);
          if (store.getClass(classId)?.archived || !current.active || !current.enabled ||
              current.time !== schedule.time) continue;
          const content = homeworkText(classId, now.date, channel);
          if (!content) continue;
          // Persist the day's reservation before the first network call. An ambiguous POST is never replayed.
          if (channel==='qq' && !store.reserveQqSend(classId,now.date)) continue;
          const result = await provider.send(classId, current, content,{username:'system',date:now.date,scheduledTime:schedule.time});
          if (channel!=='qq' && (result.ok || result.sent > 0)) provider.markSent(classId, now.date);
          recordAudit(null, channel + '.send_scheduled', {
            classId, target: now.date, details: { ...deliveryResult(result), scheduledTime: schedule.time }
          });
          if (!result.ok && !result.pending) console.warn('[schedule]', channel, classId, result.error);
        }
      }
    } catch (error) {
      console.error('[schedule] failed', error);
    } finally {
      sendingSchedule = false;
    }
  }

  let restoring = false;
  let activeWrites = 0;
  let releaseInfo;
  async function handle(req, res) {
    const write = !['GET', 'HEAD'].includes(req.method);
    if (restoring && write) return sendJson(res, { ok:false, error:'正在恢复数据，请稍后重试' }, 503);
    if (write) activeWrites++;
    try { return await route(req, res); }
    finally { if (write) activeWrites--; }
  }

  async function route(req, res) {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader('x-frame-options', 'DENY');
      res.setHeader('referrer-policy', 'same-origin');
      res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' blob: data: https://*.qq.com https://*.qlogo.cn; font-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");

      if (!isSameOriginRequest(req)) {
        sendJson(res, { ok: false, error: 'cross-origin request rejected' }, 403);
        return;
      }

      if (url.pathname === '/api/qq/webhook' && req.method === 'POST') {
        const reply = qqBindings.webhook(req.headers, await readRawBody(req, 128 * 1024));
        return reply ? sendJson(res, reply) : sendJson(res, { ok: false }, 403);
      }

      // Gate every non-public path behind a valid session. Navigations are sent
      // to the login page (preserving where they were headed); API calls get 401.
      if (!isPublicPath(url.pathname)) {
        if (!getSessionUser(req)) {
          if (url.pathname.startsWith('/api/')) {
            sendJson(res, { ok: false, error: 'login required' }, 401);
          } else {
            redirect(res, `/login.html?next=${encodeURIComponent(url.pathname + url.search)}`);
          }
          return;
        }
      }

      const requestUser = getSessionUser(req);
      const passwordPathAllowed = PASSWORD_CHANGE_PATHS.has(url.pathname) || url.pathname.startsWith('/fonts/');
      if (requestUser?.mustChangePassword && !passwordPathAllowed) {
        if (url.pathname.startsWith('/api/')) sendJson(res, { ok: false, error: 'password change required', code: 'PASSWORD_CHANGE_REQUIRED' }, 403);
        else redirect(res, '/change-password.html');
        return;
      }

      if (url.pathname === '/healthz') {
        sendJson(res, { ok: true, uptime: Math.round(uptime()) });
        return;
      }

      if (url.pathname === '/admin.html') {
        const sessionUser = getSessionUser(req);
        if (!sessionUser) {
          redirect(res, '/login.html?next=/admin.html');
          return;
        }
        if (sessionUser.role === 'classroom') {
          redirect(res, '/classroom.html');
          return;
        }
      }

      if (requestUser?.role === 'classroom' &&
          (url.pathname === '/view.html' || url.pathname.startsWith('/c/'))) {
        redirect(res, '/classroom.html');
        return;
      }

      if (url.pathname === '/classroom.html' && !hasRole(req, ['admin', 'teacher', 'classroom'])) {
        redirect(res, '/login.html?next=/classroom.html');
        return;
      }

      if (url.pathname === '/change-password.html' && requestUser?.role === 'classroom' && !hasClassroomMaintenance(req)) {
        redirect(res, '/classroom.html');
        return;
      }

      // Anonymous requests never reach here (the gate above redirects them to
      // login), so route the signed-in user straight to their workspace.
      if (url.pathname === '/' && req.method === 'GET') {
        redirect(res, landingPage(getSessionUser(req)?.role));
        return;
      }

      // Already signed in? Skip the login form and go to the workspace.
      if (url.pathname === '/login.html' && req.method === 'GET') {
        const sessionUser = getSessionUser(req);
        if (sessionUser) {
          redirect(res, landingPage(sessionUser.role));
          return;
        }
      }

      if (url.pathname === '/api/events') {
        const token = parseCookies(req)[SESSION_COOKIE];
        const user = userForToken(token);
        const classId = resolveClassId(url, user);
        if (!classId || !store.getClass(classId)) return sendJson(res, { ok: false, error: '班级不存在' }, 404);
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-homeworkhub-version': APP_VERSION,
          'x-accel-buffering': 'no'
        });
        const client = { res, token, classId };
        clients.add(client);
        res.write(`data: ${JSON.stringify({ type: 'state', state: classStateForUser(classId, user) })}\n\n`);
        const heartbeat = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(heartbeat);
          }
        }, SSE_HEARTBEAT_MS);
        req.on('close', () => {
          clearInterval(heartbeat);
          clients.delete(client);
        });
        return;
      }

      if (url.pathname === '/api/dashboard/clear' && req.method === 'POST') {
        const user=hasRole(req,['admin']);
        if (!user) return sendJson(res,{error:'仅管理员可清除提醒'},403);
        const body=await readBody(req);
        const today=todayKey();
        if (!Array.isArray(body?.alerts) || !body.alerts.length || body.confirm!==true)
          return sendJson(res,{error:'请确认需要清除的推送提醒'},400);
        const current=store.dashboard(today);
        const matches=current.filter(c=>c.delivery==='failed' &&
          body.alerts.some(a=>a?.id===c.id && a.failureId===c.failureId));
        if (matches.length!==body.alerts.length)
          return sendJson(res,{error:'推送状态已变化，请刷新后重试'},409);
        for (const c of matches) {
          store.setPushState(c.id,'delivery_ack',{day:today,id:c.failureId});
          recordAudit(user,'delivery.clear',{classId:c.id,details:{failureId:c.failureId}},req);
        }
        return sendJson(res,{ok:true});
      }

      if (url.pathname === '/api/dashboard' && req.method === 'GET') {
        if (!hasRole(req, ['admin'])) return sendJson(res, { ok: false, error: '仅管理员可查看' }, 403);
        const today = todayKey();
        return sendJson(res, { ok: true, today, timezone: APP_TIMEZONE, classes: store.dashboard(today), setup: store.setupState(), version: APP_VERSION });
      }

      if (url.pathname === '/api/deliveries' && req.method === 'GET') {
        const user = hasRole(req, ['admin', 'teacher']);
        if (!user) return sendJson(res, { ok: false, error: '无查看权限' }, 403);
        const id = resolveClassId(url, user);
        const cls = id && store.getClass(id);
        if (!cls) return sendJson(res, { ok: false, error: '班级不存在' }, 404);
        const today = todayKey();
        const schedules = [...providers].map(([channel,provider]) => {
          const { active, enabled, time, lastSentDate } = provider.settings(id);
          return {channel,active,enabled,time,lastSentDate,provider:provider.id,revision:provider.revision?.(id)};
        });
        return sendJson(res, { ok: true, today, timezone: APP_TIMEZONE, schedules,
          preview: homeworkText(id, today), qqPreview: homeworkText(id, today, "qq"), history: store.pushHistory(id) });
      }

      if (['/api/setup', '/api/demo', '/api/release'].includes(url.pathname)) {
        if (!hasRole(req, ['admin'])) return sendJson(res, { ok:false, error:'仅管理员可操作' }, 403);
        if (req.method === 'GET' && url.pathname === '/api/release') {
          if (!releaseInfo || releaseInfo.expires < Date.now()) {
            try {
              const response = await fetch('https://api.github.com/repos/frayscc/HomeworkHub/releases/latest', {
                headers: { 'User-Agent': 'HomeworkHub' }, signal: AbortSignal.timeout(6000)
              });
              const latest = (await response.json()).tag_name;
              if (!response.ok || !/^v\d+\.\d+\.\d+$/.test(latest)) throw new Error();
              releaseInfo = { latest: latest.slice(1), expires: Date.now() + 3600000 };
            } catch { return sendJson(res, { ok:false, error:'无法连接 GitHub，请稍后重试' }, 502); }
          }
          return sendJson(res, { ok:true, latest:releaseInfo.latest, version:APP_VERSION });
        }
        if (req.method !== 'POST') return sendJson(res, { ok:false }, 405);
        const body = await readBody(req) || {};
        const user = hasRole(req, ['admin']);
        if (!user) return sendJson(res, { ok:false }, 403);
        if (url.pathname === '/api/demo') {
          if (typeof body.enable !== 'boolean' || (!body.enable && (!body.id || body.id !== store.setupState().demo)))
            return sendJson(res, { ok:false, error:'请刷新后确认演示班' }, 400);
          const today = todayKey();
          const id = store.demo(body.enable, today, new Date(Date.parse(today)+86400000).toISOString().slice(0,10));
          if (id === false) return sendJson(res, { ok:false, error:'请先解除演示班账号绑定并确保有其他在用班级' }, 409);
          recordAudit(user, body.enable ? 'demo.create' : 'demo.remove', { target: id || body.id }, req);
          return sendJson(res, { ok:true, id });
        }
        if (url.pathname !== '/api/setup') return sendJson(res, { ok:false }, 405);
        const { school, name, subjects, password = '' } = body;
        const username = typeof name === 'string' ? name.trim().slice(0,-1) : '';
        const label = s => typeof s === 'string' && s.trim().length > 0 && s.length <= 40;
        if (!label(school) || !label(name) || !/^20\d{4}班$/.test(name.trim()) ||
            typeof password !== 'string' || (password && (!validPassword(password) || !password.trim())) ||
            !Array.isArray(subjects) || !subjects.length || subjects.length > 15 || new Set(subjects).size !== subjects.length ||
            !subjects.every(s => label(s) && /^[\u4e00-\u9fff]{1,12}$/.test(s)))
          return sendJson(res, { ok:false, error:'请检查校名、班级、学科和录入账号信息' }, 400);
        if (password && verifyPassword(password, store.getUser(user.username).passwordHash))
          return sendJson(res, { ok:false, error:'请为教室设置独立密码' }, 400);
        if (!store.onboard({ school:school.trim(), name:name.trim(), subjects, username, passwordHash:password ? hashPassword(password) : "" }))
          return sendJson(res, { ok:false, error:'已有班级或作业，请改用班级管理' }, 409);
        recordAudit(user, 'school.setup', { classId:DEFAULT_CLASS_ID }, req);
        return sendJson(res, { ok:true });
      }

      if (['/api/backups','/api/backups/download','/api/backups/restore'].includes(url.pathname)) {
        const user = hasRole(req, ['admin']);
        if (!user) return sendJson(res, { ok: false, error: '仅管理员可管理备份' }, 403);
        if (url.pathname !== '/api/backups') {
          if (req.method !== 'POST') return sendJson(res, { ok: false }, 405);
          const { name, password, confirm } = await readBody(req) || {};
          if (hasRole(req, ['admin'])?.username !== user.username) return sendJson(res, { ok:false }, 403);
          const key = 'backup:' + user.username;
          if (loginRateState(key)?.count >= LOGIN_MAX_ATTEMPTS) return sendJson(res, { ok: false, error: '请稍后再试' }, 429);
          if (!password || typeof password !== 'string' || !verifyPassword(password, store.getUser(user.username).passwordHash)) {
            registerLoginFailure(key);
            return sendJson(res, { ok: false, error: '当前密码不正确' }, 403);
          }
          loginAttempts.delete(key);
          const file = (await backups.list()).find(f => f.name === name);
          if (!file) return sendJson(res, { ok: false, error: '备份不存在' }, 404);
          if (url.pathname.endsWith('/restore')) {
            if (confirm !== name || user.username !== 'admin')
              return sendJson(res, { ok:false, error:'请用内置 admin 账号确认恢复文件' }, 403);
            if (activeWrites !== 1 || sendingSchedule || backups.busy || restoring)
              return sendJson(res, { ok:false, error:'仍有写入或定时任务，请稍后重试' }, 409);
            restoring = true;
            try {
              const snapshot = backups.read(name);
              const safety = await backups.create();
              store.restore(snapshot);
              robots.clear();
              robots.pinSystemTargets();
              qqBindings.clear();
              classroomMaintenance.clear();
              for (const client of [...clients]) {
                try { client.res.end(); } catch {}
                clients.delete(client);
              }
              clearSessionCookie(res);
              recordAudit(user, 'backup.restore', { target:name, details:{ safety } }, req);
              return sendJson(res, { ok:true, safety });
            } catch {
              recordAudit(user, 'backup.restore_failed', { target:name }, req);
              return sendJson(res, { ok:false, error:'恢复未完成，请检查备份版本、文件完整性和可用空间' }, 409);
            } finally { restoring = false; }
          }
          recordAudit(user, 'backup.download', { target: file.name }, req);
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store',
            'content-length': file.size, 'content-disposition': 'attachment; filename="' + file.name + '"' });
          await backups.download(file.name, res);
          return;
        }
        if (req.method === 'POST') {
          if (backups.busy) return sendJson(res, { ok: false, error: '已有备份进行中' }, 409);
          try {
            const name = await backups.create();
            recordAudit(user, 'backup.create', { target: name }, req);
            return sendJson(res, { ok: true, name });
          } catch (error) {
            console.error('[backup]', error);
            recordAudit(user, 'backup.failed', {}, req);
            return sendJson(res, { ok: false, error: '备份失败，请检查存储空间和目录权限' }, 500);
          }
        }
        if (req.method === 'PUT') {
          const { enabled, time } = await readBody(req) || {};
          if (typeof enabled !== 'boolean' || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
            return sendJson(res, { ok: false, error: '备份时间无效' }, 400);
          store.setBackupSettings(enabled, time);
          recordAudit(user, 'backup.settings', { details: { enabled, time } }, req);
          return sendJson(res, { ok: true, settings: store.backupSettings() });
        }
        if (req.method !== 'GET') return sendJson(res, { ok: false }, 405);
        return sendJson(res, { ok: true, files: await backups.list(), settings: store.backupSettings(),
          format: backups.format || 'sqlite', size: await backups.size(), timezone: APP_TIMEZONE, version: APP_VERSION, uptime: Math.floor(uptime()) });
      }

      if (url.pathname === '/api/state' && req.method === 'GET') {
        const user = hasRole(req, ['admin', 'teacher', 'classroom']);
        const classId = resolveClassId(url, user);
        if (!classId || !store.getClass(classId)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        sendJson(res, classStateForUser(classId, user));
        return;
      }

      if (url.pathname === '/api/meta' && req.method === 'GET') {
        sendJson(res, { ok: true, appVersion: APP_VERSION, today: todayKey(), timezone: APP_TIMEZONE, serverTime: Date.now() });
        return;
      }

      if (url.pathname === '/api/due-items' && req.method === 'GET') {
        const user = getSessionUser(req);
        const classId = resolveClassId(url, user);
        const cls = classId ? store.getClass(classId) : null;
        if (!cls) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        const date = url.searchParams.get('date') || todayKey();
        if (!isValidDateKey(date)) {
          sendJson(res, { ok: false, error: 'invalid date' }, 400);
          return;
        }
        if (user.role === 'classroom' && date !== todayKey()) {
          sendJson(res, { ok: false, error: 'classroom accounts can only read items due today' }, 403);
          return;
        }
        const items = sortItemsForClass(cls, store.getDueItems(classId, date))
          .filter(item => cls.subjects.includes(item.subject) && (user.role !== 'classroom' || item.assignedDate <= todayKey()));
        sendJson(res, { ok: true, date, today: todayKey(), timezone: APP_TIMEZONE, appVersion: APP_VERSION, items });
        return;
      }

      if (url.pathname === '/api/auth/me' && req.method === 'GET') {
        const user = getSessionUser(req);
        sendJson(res, { ok: true, user: user ? { ...user, maintenanceUnlocked: user.role === 'classroom' && hasClassroomMaintenance(req) } : null });
        return;
      }

      if (url.pathname === '/api/classroom/maintenance' && req.method === 'POST') {
        const user = getSessionUser(req);
        const token = parseCookies(req)[SESSION_COOKIE];
        if (!user || user.role !== 'classroom' || !token) {
          sendJson(res, { ok: false, error: 'classroom account required' }, 403);
          return;
        }
        const rateKey = `${clientIp(req)}:classroom-maintenance`;
        const rate = loginRateState(rateKey);
        if (rate && rate.count >= LOGIN_MAX_ATTEMPTS) {
          sendJson(res, { ok: false, error: 'maintenance unlock rate limited' }, 429);
          return;
        }
        const body = await readBody(req);
        if (!maintenanceKeyMatches(CLASSROOM_MAINTENANCE_KEY, body.key)) {
          registerLoginFailure(rateKey);
          sendJson(res, { ok: false, error: 'invalid maintenance key' }, 403);
          return;
        }
        loginAttempts.delete(rateKey);
        classroomMaintenance.set(token, Date.now() + CLASSROOM_MAINTENANCE_TTL_MS);
        sendJson(res, { ok: true, expiresInSeconds: Math.round(CLASSROOM_MAINTENANCE_TTL_MS / 1000) });
        return;
      }

      if (url.pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const rateKey = `${clientIp(req)}:${username.toLowerCase()}`;
        const rate = loginRateState(rateKey);
        if (rate && rate.count >= LOGIN_MAX_ATTEMPTS) {
          const retryAfter = Math.ceil((rate.resetAt - Date.now()) / 1000);
          res.setHeader('retry-after', String(retryAfter));
          sendJson(res, { ok: false, error: `尝试过于频繁，请 ${retryAfter} 秒后再试` }, 429);
          return;
        }
        const user = store.getUser(username);
        if (!user?.passwordHash || !verifyPassword(password, user.passwordHash)) {
          registerLoginFailure(rateKey);
          sendJson(res, { ok: false, error: 'invalid username or password' }, 401);
          return;
        }
        loginAttempts.delete(rateKey);
        const token = crypto.randomBytes(32).toString('hex');
        store.createSession(token, username);
        setSessionCookie(res, token, user);
        sendJson(res, { ok: true, user: { username, role: user.role, mustChangePassword: user.mustChangePassword } });
        return;
      }

      if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
        const token = parseCookies(req)[SESSION_COOKIE];
        const user = userForToken(token);
        if (user?.role === 'classroom' && !hasClassroomMaintenance(req)) {
          sendJson(res, { ok: false, error: 'classroom maintenance unlock required' }, 403);
          return;
        }
        qqBindings.cancelToken(token);
        robots.cancelToken(token);
        if (token) store.deleteSession(token);
        if (token) classroomMaintenance.delete(token);
        clearSessionCookie(res);
        sendJson(res, { ok: true });
        return;
      }

      if (url.pathname === '/api/subject-locks' && req.method === 'PUT') {
        const body = await readBody(req);
        const user = hasRole(req, ['admin', 'teacher', 'classroom']);
        const configuring = ['configure','configureClass'].includes(body?.action);
        if (!user || (configuring && !['admin', 'teacher'].includes(user.role))) {
          sendJson(res, { ok: false, error: '没有操作权限' }, 403);
          return;
        }
        const classId = resolveClassId(url, user);
        const cls = classId && store.getClass(classId);
        if (!cls) {
          sendJson(res, { ok: false, error: '班级不存在' }, 404);
          return;
        }
        const requested = url.searchParams.get('class');
        if (configuring && user.role === 'teacher' && requested &&
            requested !== classId && requested !== cls.slug) {
          return sendJson(res, { ok: false, error: '只能设置本班 PIN' }, 403);
        }
        if (rejectArchivedClass(res, classId)) return;
        const { action, subject, pin } = body || {};
        const date = todayKey();
        if (action !== 'configureClass' && (!['configure', 'lock', 'unlock'].includes(action) || !cls.subjects.includes(subject) ||
            (action !== 'configure' && body.date !== date))) {
          sendJson(res, { ok: false, error: '请选择当天的有效学科' }, 400);
          return;
        }
        if (action !== 'lock' && (typeof pin !== 'string' || !/^\d{6,12}$/.test(pin))) {
          sendJson(res, { ok: false, error: '请输入 6–12 位数字 PIN' }, 400);
          return;
        }
        const pins = store.getSubjectPins(classId);
        const pinHash = pins.find(row => row.subject === subject)?.pinHash;
        const classHash = store.classPin(classId);
        if (action === 'lock' && !pinHash && !classHash) {
          sendJson(res, { ok: false, error: '请先为该学科设置解锁 PIN' }, 409);
          return;
        }
        if (action === 'unlock') {
          const keys = ['subject-pin:class:' + classId, 'subject-pin:ip:' + clientIp(req)];
          if (keys.some(key => (loginRateState(key)?.count || 0) >= LOGIN_MAX_ATTEMPTS)) {
            sendJson(res, { ok: false, error: 'PIN 尝试次数过多，请稍后再试' }, 429);
            return;
          }
          const matches = (classHash && verifyPassword(pin, classHash)) || (pinHash && verifyPassword(pin, pinHash)) ||
            (superPinHash && verifyPassword(pin, superPinHash));
          if (!matches) {
            keys.forEach(registerLoginFailure);
            sendJson(res, { ok: false, error: 'PIN 错误或该科尚未设置 PIN' }, 403);
            return;
          }
        }
        if (configuring) {
          const common = action === 'configureClass';
          if ((superPinHash && verifyPassword(pin, superPinHash)) ||
              (!common && classHash && verifyPassword(pin, classHash)) ||
              pins.some(row => (common || row.subject !== subject) && verifyPassword(pin, row.pinHash))) {
            sendJson(res, { ok: false, error: '通用 PIN、各科 PIN 和超级管理员 PIN 不能相同' }, 409);
            return;
          }
          if (common) {
            store.setClassPin(classId, hashPassword(pin));
            recordAudit(user, 'class.pin_set', { classId }, req);
          } else {
            store.setSubjectPin(classId, subject, hashPassword(pin));
            recordAudit(user, 'subject.pin_set', { classId, target: subject }, req);
          }
        } else if (store.setSubjectLock(classId, date, subject, action === 'lock')) {
          recordAudit(user, action === 'lock' ? 'subject.lock' : 'subject.unlock', { classId, target: subject, details: { date } }, req);
        }
        const subjectLocks = subjectLockState(classId, date);
        broadcast(classId, { type: 'subject-locks', subjectLocks, today: date });
        sendJson(res, { ok: true, subjectLocks });
        return;
      }

      if (url.pathname==='/api/reminders' && ['GET','PUT'].includes(req.method)) {
        const body=req.method==='PUT'?await readBody(req):null;
        const user=hasRole(req,['admin','teacher','classroom']);
        const fail=(error,status=400)=>sendJson(res,{ok:false,error},status);
        if (!user) return fail('请先登录',403);
        const classId=resolveClassId(url,user);
        const cls=classId && store.getClass(classId);
        const requested=url.searchParams.get('class');
        if (!cls || (requested && requested!==cls.id && requested!==cls.slug)) return fail('无权操作此班级',403);
        const today=todayKey();
        const date=body?.date || url.searchParams.get('date') || today;
        if (!isValidDateKey(date) || date>today) return fail('请选择今天或以前的日期');
        const subject=body?.subject || url.searchParams.get('subject');
        if (subject && !cls.subjects.includes(subject)) return fail('请选择在用学科');
        let choices;
        if (req.method==='PUT') {
          if (rejectArchivedClass(res,classId)) return;
          if (body?.date!==today || body.epoch!==store.epoch()) return fail('日期或数据已变化，请刷新',409);
          if (!subject || typeof body.id!=='string' || typeof body.visible!=='boolean') return fail('请选择历史作业');
          const result=store.setReminder(classId,date,subject,body.id,body.visible);
          if (result.error) return fail(result.error,result.status);
          if (result.changed) {
            recordAudit(user,body.visible?'reminder.add':'reminder.remove',{classId,target:subject,details:{date,id:body.id}},req);
            broadcast(classId,{type:'reminders',today,date});
          }
        } else if (subject) {
          const assigned=url.searchParams.get('assigned') || '';
          if (date!==today || (assigned && (!isValidDateKey(assigned) || assigned>=today))) return fail('请选择今天以前的布置日期');
          choices=store.historyChoices(classId,subject,today,assigned);
        }
        const items=store.getReminders(classId,date).filter(item=>cls.subjects.includes(item.subject));
        return sendJson(res,{ok:true,date,items,choices});
      }

      if (url.pathname === '/api/day' && req.method === 'GET') {
        const user = getSessionUser(req);
        const classId = resolveClassId(url, user);
        if (!classId || !store.getClass(classId)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        const date = url.searchParams.get('date') || todayKey();
        if (!isValidDateKey(date)) {
          sendJson(res, { ok: false, error: 'invalid date' }, 400);
          return;
        }
        if (user.role === 'classroom' && date > todayKey()) {
          sendJson(res, { ok: false, error: 'account cannot read future dates' }, 403);
          return;
        }
        const day = store.getDay(classId, date);
        sendJson(res, { ok: true, date, entries: day.entries, items: sortItemsForClass(store.getClass(classId), day.items), updatedAt: day.updatedAt, today: todayKey(), appVersion: APP_VERSION });
        return;
      }

      if (url.pathname === '/api/day' && req.method === 'PUT') {
        const body = await readBody(req);
        const user = hasRole(req, ['admin', 'teacher', 'classroom']);
        if (!user) {
          sendJson(res, { ok: false, error: 'login required' }, 403);
          return;
        }
        const classId = resolveClassId(url, user);
        if (!classId || !store.getClass(classId)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        if (rejectArchivedClass(res, classId)) return;
        const date = body.date || todayKey();
        if (!isValidDateKey(date)) {
          sendJson(res, { ok: false, error: 'invalid date' }, 400);
          return;
        }
        if (user.role === 'classroom' && date !== todayKey()) {
          sendJson(res, { ok: false, error: 'account cannot edit this date' }, 403);
          return;
        }
        if (Object.hasOwn(body, 'epoch') && body.epoch !== store.epoch())
          return sendJson(res, { ok:false, error:'snapshot restored' }, 409);
        const hasItems = Object.hasOwn(body, 'items');
        const subjects = !hasItems && user.role !== 'classroom' && Array.isArray(body.subjects)
          ? body.subjects.map(s => String(s).trim()).filter(Boolean) : [];
        const cls = store.getClass(classId);
        const allowedSubjects = subjects.length ? subjects : cls.subjects;
        const normalized = hasItems
          ? normalizeItemsPayload(body.items, date, allowedSubjects)
          : normalizeEntriesPayload(body.entries, allowedSubjects);
        if (normalized.error) {
          sendJson(res, { ok: false, error: normalized.error }, 400);
          return;
        }
        const localEntries = normalized.entries;
        let preferredItems = hasItems ? normalized.items : null;
        const hasRevision = Object.hasOwn(body, 'revision');
        const current = store.getDay(classId, date);
        let entriesToSave = localEntries;
        let merged = false;
        if (hasRevision && body.revision !== current.updatedAt) {
          const visible = entries => Object.fromEntries(Object.entries(entries || {}).filter(([name]) => allowedSubjects.includes(name)));
          const base = normalizeEntriesPayload(visible(body.baseEntries), allowedSubjects);
          if (base.error || !body.baseEntries || typeof body.baseEntries !== 'object' || Array.isArray(body.baseEntries)) {
            sendJson(res, { ok: false, error: 'edit conflict', current }, 409);
            return;
          }
          const result = mergeEntries(base.entries, localEntries, visible(current.entries));
          if (result.conflicts.length) {
            sendJson(res, { ok: false, error: 'edit conflict', conflicts: result.conflicts, current }, 409);
            return;
          }
          if (hasItems) {
            const baseItems = normalizeItemsPayload(Array.isArray(body.baseItems) ?
              body.baseItems.filter(item => allowedSubjects.includes(item?.subject)) : [], date, allowedSubjects);
            if (baseItems.error || !Array.isArray(body.baseItems)) {
              sendJson(res, { ok: false, error: 'edit conflict', current }, 409);
              return;
            }
            const itemMerge = mergeItemDueDates(baseItems.items, normalized.items, current.items);
            if (itemMerge.conflicts.length) {
              sendJson(res, { ok: false, error: 'edit conflict', itemConflicts: itemMerge.conflicts, current }, 409);
              return;
            }
            // Remote insertions or reordering can change slots. Preserve the
            // server IDs and map local deadline changes back by stable ID.
            const byId = new Map(itemMerge.items.filter(i => i.id).map(i => [i.id, i]));
            preferredItems = allowedSubjects.flatMap(subject => {
              const remoteWins = (base.entries[subject] || '') === (localEntries[subject] || '') &&
                (localEntries[subject] || '') !== (current.entries[subject] || '');
              if (!remoteWins) return itemMerge.items.filter(i => i.subject === subject);
              return current.items.filter(i => i.subject === subject).map(i => {
                const local = byId.get(i.id);
                return local ? { ...i, dueDate: local.dueDate } : i;
              });
            });
          }
          const mergedPayload = normalizeEntriesPayload(result.entries, allowedSubjects);
          if (mergedPayload.error) {
            sendJson(res, { ok: false, error: mergedPayload.error }, 400);
            return;
          }
          entriesToSave = mergedPayload.entries;
          merged = !sameEntries(entriesToSave, localEntries);
        }
        const today = todayKey();
        // Hiding a subject changes its visibility only. Keep its rows, IDs and deadlines.
        const hidden = current.items.filter(item => !allowedSubjects.includes(item.subject));
        if (hidden.length) {
          entriesToSave = { ...entriesToSave };
          for (const item of hidden) entriesToSave[item.subject] = current.entries[item.subject];
          if (preferredItems) preferredItems = preferredItems.concat(hidden);
        }
        const saved = store.saveDay(classId, date, entriesToSave, preferredItems, { today, subjects: subjects.length ? subjects : undefined });
        if (saved.blockedSubjects) {
          sendJson(res, { ok: false, error: '部分学科已锁定', subjectLocks: subjectLockState(classId, today) }, 423);
          return;
        }
        recordAudit(user, 'homework.save', { classId, target: date, details: { itemCount: saved.items.length, merged } }, req);
        broadcast(classId, { type: 'day', date, today, tomorrow: tomorrowSummary(classId, today), day: { entries: saved.entries, items: sortItemsForClass(cls, saved.items), updatedAt: saved.updatedAt } });
        sendJson(res, {
          ok: true, date, class: classId, entries: saved.entries,
          items: sortItemsForClass(cls, saved.items), updatedAt: saved.updatedAt, merged
        });
        return;
      }

      if (url.pathname === '/api/subjects' && req.method === 'PUT') {
        const user = hasRole(req, ['admin', 'teacher']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const subjects = Array.isArray(body.subjects) ? body.subjects.map(s => String(s).trim()).filter(Boolean) : [];
        if (!subjects.length || new Set(subjects).size !== subjects.length) {
          sendJson(res, { ok: false, error: 'empty subjects' }, 400);
          return;
        }
        const classId = resolveClassId(url, user);
        if (!store.getClass(classId)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        if (rejectArchivedClass(res, classId)) return;
        if (store.getLockedSubjects(classId, todayKey()).some(subject => !subjects.includes(subject))) {
          sendJson(res, { ok: false, error: '请先解锁即将停用的学科' }, 423);
          return;
        }
        store.setSubjects(classId, subjects);
        recordAudit(user, 'subjects.update', { classId, details: { subjects } }, req);
        broadcast(classId, { type: 'subjects', subjects, today: todayKey(), tomorrow: tomorrowSummary(classId, todayKey()) });
        sendJson(res, { ok: true, subjects });
        return;
      }

      if (url.pathname === '/api/classes' && req.method === 'GET') {
        const user = getSessionUser(req);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        if (user.role === 'admin') {
          sendJson(res, { ok: true, classes: store.listClassesWithTeacher() });
        } else if (user.classId) {
          const all = store.listClassesWithTeacher();
          sendJson(res, { ok: true, classes: all.filter(c => c.id === user.classId) });
        } else {
          sendJson(res, { ok: true, classes: [] });
        }
        return;
      }

      if (url.pathname === '/api/classes' && ['POST', 'PUT'].includes(req.method)) {
        const user = hasRole(req, ['admin']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const create = req.method === 'POST';
        const id = create ? 'c_' + crypto.randomBytes(6).toString('hex') : String(body.id || '').trim();
        const existing = create ? null : store.getClass(id);
        if (!create && !existing) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        const name = String(body.name || '').trim();
        if ((create || name !== existing.name) && !/^20\d{4}班$/.test(name))
          return sendJson(res,{ok:false,error:'班级名称须为六位班级号加“班”，例如 202415班'},400);
        if ((create || name !== existing.name) && store.listClasses().some(c=>c.id!==id && c.name===name))
          return sendJson(res,{ok:false,error:'班级名称已存在，请检查已归档班级'},409);
        const customSlug = String(body.slug || '').trim();
        const slug = slugify(customSlug || name) || (!customSlug ? existing?.slug || id.replace('_', '-') : '');
        if (!name || !slug) {
          sendJson(res, { ok: false, error: '请填写有效的班级名称和班级链接代码' }, 400);
          return;
        }

        let teacher;
        if (body.teacher !== undefined) {
          if (!body.teacher || typeof body.teacher.username !== 'string' ||
              (body.teacher.password !== undefined && typeof body.teacher.password !== 'string')) {
            sendJson(res, { ok: false, error: '班主任账号格式无效' }, 400);
            return;
          }
          const username = body.teacher.username.trim();
          const password = body.teacher.password || '';
          if ((username && !/^[a-zA-Z0-9_-]{3,32}$/.test(username)) ||
              (password && (!username || !validPassword(password)))) {
            sendJson(res, { ok: false, error: '请输入有效的班主任用户名和 8–128 位密码' }, 400);
            return;
          }
          teacher = { username, passwordHash: password ? hashPassword(password) : undefined };
        }

        try {
          const error = store.saveClassWithTeacher({ id, name, slug, create, teacher });
          if (error) {
            if (error === 'entry_taken') return sendJson(res,{ok:false,error:'班级号已被其他账号占用，请先处理账号冲突'},409);
            const needsPassword = error === 'initial_password_required';
            sendJson(res, {
              ok: false,
              error: needsPassword ? '新建班主任账号需要设置初始密码' : '该用户名已被占用或已绑定其他班级'
            }, needsPassword ? 400 : 409);
            return;
          }
        } catch (error) {
          if (error.code !== 'SQLITE_CONSTRAINT_UNIQUE') throw error;
          sendJson(res, { ok: false, error: 'slug already in use' }, 409);
          return;
        }

        const username = store.getClassTeacher(id);
        recordAudit(user, create ? 'class.create' : 'class.update', {
          classId: id, target: id, details: { name, slug, teacher: username }
        }, req);
        if (teacher?.passwordHash) recordAudit(user, 'class.teacher_password_set', { classId: id, target: username }, req);
        if (!create) broadcast(id, { type: 'class', class: { id, name, slug }, today: todayKey() });
        const { wecom: _wecom, qq: _qq, ...classInfo } = store.getClass(id);
        sendJson(res, { ok: true, class: { ...classInfo, teacher: username } });
        return;
      }

      if (url.pathname === '/api/classes/board-theme' && req.method === 'PUT') {
        const user = hasRole(req, ['admin']);
        if (!user) return sendJson(res, { ok: false, error: '仅管理员可设置主题' }, 403);
        const body = await readBody(req);
        const classId = url.searchParams.get('class');
        const theme = body?.boardTheme;
        if (!classId || !store.getClass(classId)) return sendJson(res, { ok: false, error: '班级不存在' }, 404);
        if (rejectArchivedClass(res, classId)) return;
        if (!['sage', 'ocean', 'iris', 'rose', 'amber', 'teal', 'daily'].includes(theme)) {
          return sendJson(res, { ok: false, error: '请选择有效的主题色' }, 400);
        }
        store.setBoardTheme(classId, theme);
        recordAudit(user, 'class.board_theme', { classId, details: { theme } }, req);
        broadcast(classId, { type: 'class', class: { id: classId, boardTheme: theme }, today: todayKey() });
        return sendJson(res, { ok: true, boardTheme: theme });
      }

      if (url.pathname === '/api/classes/font-scale' && req.method === 'PUT') {
        const user = getSessionUser(req);
        if (!user || !['admin', 'teacher'].includes(user.role)) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const classId = resolveClassId(url, user);
        if (!classId || !store.getClass(classId)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        if (rejectArchivedClass(res, classId)) return;
        const body = await readBody(req);
        const requested = Number(body.fontScale);
        if (!Number.isFinite(requested)) {
          sendJson(res, { ok: false, error: 'fontScale must be a number' }, 400);
          return;
        }
        const scale = Math.max(0.6, Math.min(2.0, Math.round(requested * 10) / 10));
        store.setFontScale(classId, scale);
        recordAudit(user, 'class.font_scale', { classId, details: { fontScale: scale } }, req);
        broadcast(classId, { type: 'class', class: { id: classId, fontScale: scale }, today: todayKey() });
        sendJson(res, { ok: true, fontScale: scale });
        return;
      }

      if (url.pathname === '/api/classes/archive' && req.method === 'PUT') {
        const user = hasRole(req, ['admin']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const id = String(body.id || '').trim();
        const cls = store.getClass(id);
        if (!cls) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        const archived = Boolean(body.archived);
        if (archived && !cls.archived && store.countActiveClasses() <= 1) {
          sendJson(res, { ok: false, error: 'cannot archive the last active class' }, 409);
          return;
        }
        store.setClassArchived(id, archived);
        if (archived) qqBindings.cancel(id);
        recordAudit(user, archived ? 'class.archive' : 'class.restore', { classId: id, target: id, details: { name: cls.name } }, req);
        broadcast(id, { type: 'class-archive', archived, today: todayKey() });
        const { wecom: _wecom, qq: _qq, ...classInfo } = store.getClass(id);
        sendJson(res, { ok: true, class: classInfo });
        return;
      }

      if (url.pathname === '/api/classes' && req.method === 'DELETE') {
        const user = hasRole(req, ['admin']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const id = String(body.id || '').trim();
        if (id === DEFAULT_CLASS_ID) {
          sendJson(res, { ok: false, error: 'cannot delete the default class' }, 400);
          return;
        }
        if (!store.getClass(id)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        if (!store.getClass(id).archived) {
          sendJson(res, { ok: false, error: 'archive the class before deleting it' }, 409);
          return;
        }
        store.deleteClass(id);
        recordAudit(user, 'class.delete', { classId: id, target: id }, req);
        sendJson(res, { ok: true });
        return;
      }

      if (url.pathname === '/api/users' && req.method === 'GET') {
        const user = hasRole(req, ['admin', 'teacher']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const requested = url.searchParams.get('class');
        const adminsOnly = url.searchParams.get('scope') === 'admins';
        if (user.role === 'teacher' && (adminsOnly || !user.classId || (requested && requested !== user.classId))) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 403);
          return;
        }
        const classId = user.role === 'teacher' ? user.classId : requested;
        const users = store.listUsers().filter(account => {
          if (adminsOnly) return account.role === 'admin';
          if (classId) return account.classId === classId && account.role !== 'admin';
          return user.role === 'admin';
        });
        sendJson(res, { ok: true, users });
        return;
      }

      if (url.pathname === '/api/audit' && req.method === 'GET') {
        const user = hasRole(req, ['admin', 'teacher']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const allClasses = user.role === 'admin' && url.searchParams.get('scope') === 'all';
        const classId = allClasses ? null : resolveClassId(url, user);
        if (!allClasses && (!classId || !store.getClass(classId))) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        sendJson(res, { ok: true, audit: store.listAudit(classId, url.searchParams.get('limit')) });
        return;
      }

      if (url.pathname === '/api/users' && req.method === 'POST') {
        const user = hasRole(req, ['admin', 'teacher']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const role = String(body.role || 'classroom');
        if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username) || !validPassword(password) || !['admin', 'teacher', 'classroom'].includes(role)) {
          sendJson(res, { ok: false, error: 'invalid user' }, 400);
          return;
        }
        if (user.role === 'teacher' &&
            (role !== 'classroom' || !user.classId || (body.classId && body.classId !== user.classId))) {
          sendJson(res, { ok: false, error: '只能管理本班录入账号' }, 403);
          return;
        }
        if (store.getUser(username)) {
          sendJson(res, { ok: false, error: 'username already exists' }, 409);
          return;
        }
        let classId = null;
        if (role !== 'admin') {
          classId = user.role === 'teacher' ? user.classId : String(body.classId || '').trim() || DEFAULT_CLASS_ID;
          const targetClass = store.getClass(classId);
          if (!targetClass || targetClass.archived) {
            sendJson(res, { ok: false, error: 'class not found' }, 400);
            return;
          }
        }
        if (role === 'classroom' && (user.role === 'teacher' || url.searchParams.has('class')) &&
            store.hasClassroomAccount(classId)) {
          sendJson(res, { ok: false, error: '本班已有录入账号，请使用现有账号' }, 409);
          return;
        }
        const mustChangePassword = role === 'classroom' ? false : body.mustChangePassword !== false;
        store.upsertUser({
          username,
          role,
          passwordHash: hashPassword(password),
          mustChangePassword,
          classId
        });
        recordAudit(getSessionUser(req), 'user.create', { classId, target: username, details: { role, mustChangePassword } }, req);
        sendJson(res, { ok: true });
        return;
      }

      if (url.pathname === '/api/users' && req.method === 'PUT') {
        const user = hasRole(req, ['admin']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const username = String(body.username || '').trim();
        const role = String(body.role || '');
        const target = store.getUser(username);
        if (!target || !['admin', 'teacher', 'classroom'].includes(role)) {
          sendJson(res, { ok: false, error: 'invalid user' }, 400);
          return;
        }
        if (username === 'admin' && role !== 'admin') {
          sendJson(res, { ok: false, error: 'cannot change default admin role' }, 400);
          return;
        }
        if (target.role === 'admin' && role !== 'admin' && store.countAdmins() <= 1) {
          sendJson(res, { ok: false, error: 'cannot remove the last admin' }, 409);
          return;
        }
        let classId = null;
        if (role !== 'admin') {
          classId = String(body.classId || '').trim();
          const targetClass = store.getClass(classId);
          if (!targetClass || targetClass.archived) {
            sendJson(res, { ok: false, error: 'active class required' }, 400);
            return;
          }
        }
        store.updateUserProfile(username, { role, classId });
        recordAudit(user, 'user.update', { classId, target: username, details: { previousRole: target.role, role } }, req);
        if (username === user.username) clearSessionCookie(res);
        sendJson(res, { ok: true });
        return;
      }

      if (url.pathname === '/api/users/password' && req.method === 'PUT') {
        const user = hasRole(req, ['admin', 'teacher', 'classroom']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const target = String(body.username || user.username);
        const targetUser = store.getUser(target);
        if (target !== user.username && user.role !== 'admin' && !canManageClassroomUser(user, targetUser)) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const password = String(body.password || '');
        if (!validPassword(password) || !targetUser) {
          sendJson(res, { ok: false, error: 'invalid password or user' }, 400);
          return;
        }
        if (target === user.username && user.role === 'classroom' && !hasClassroomMaintenance(req)) {
          sendJson(res, { ok: false, error: 'classroom maintenance unlock required' }, 403);
          return;
        }
        if (target === user.username) {
          const currentPassword = String(body.currentPassword || '');
          if (!verifyPassword(currentPassword, targetUser.passwordHash)) {
            sendJson(res, { ok: false, error: 'current password is incorrect' }, 400);
            return;
          }
        }
        const mustChangePassword = targetUser.role === 'classroom' ? false : target !== user.username;
        store.setPassword(target, hashPassword(password), mustChangePassword);
        if (target === 'admin') initialPasswordFile?.remove();
        recordAudit(user, target === user.username ? 'password.change' : 'password.reset', { classId: targetUser.classId, target }, req);
        if (target === user.username) clearSessionCookie(res);
        sendJson(res, { ok: true });
        return;
      }

      if (url.pathname === '/api/users' && req.method === 'DELETE') {
        const user = hasRole(req, ['admin', 'teacher']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 401);
          return;
        }
        const body = await readBody(req);
        const username = String(body.username || '').trim();
        if (username === 'admin') {
          sendJson(res, { ok: false, error: 'cannot delete default admin' }, 400);
          return;
        }
        const targetUser = store.getUser(username);
        if (user.role !== 'admin' && !canManageClassroomUser(user, targetUser)) {
          sendJson(res, { ok: false, error: '只能管理本班录入账号' }, 403);
          return;
        }
        store.deleteUser(username);
        recordAudit(user, 'user.delete', { classId: targetUser?.classId, target: username }, req);
        sendJson(res, { ok: true });
        return;
      }

      const robotRoute=/^\/api\/qq\/robots(?:\/(scan|grant|remove|release|dismiss))?$/.exec(url.pathname);
      if (robotRoute) {
        const body=req.method==='POST'?await readBody(req):{};
        const user=hasRole(req,['admin','teacher']);
        const deny=(error,status=403)=>sendJson(res,{ok:false,error},status);
        if (!user || !body || typeof body!=='object') return deny('无操作权限。');
        const action=robotRoute[1];
        const key=url.searchParams.get('class') || user.classId;
        const token=parseCookies(req)[SESSION_COOKIE];
        if (!action && req.method==='GET')
          return sendJson(res,user.role==='admin'?robots.overview():robots.inventory(user));
        let result;
        if (action==='release' && user.role==='admin' && req.method==='POST' && body.confirm===true) {
          result=robots.releaseSystem(body.key);
          if (result.error) return deny(result.error,409);
          for (const id of result.ids) qqBindings.cancel(id);
          recordAudit(user,'qq.release',{details:{classes:result.ids}},req);
          return sendJson(res,{ok:true});
        }
        if (action==='dismiss' && user.role==='admin' && req.method==='POST' && body.confirm===true && store.getClass(key)) {
          result=robots.dismiss(key,body.alert);
        } else if (action==='grant' && user.role==='admin' && req.method==='POST' && store.getClass(key) &&
            typeof body.username==='string' && body.confirm===true) {
          result=robots.grant(key,body.username.trim(),body.previous);
          if (result.ok) qqBindings.cancel(key);
        } else if (user.role==='teacher' && robots.allowed(user,key)) {
          if (action==='scan') {
            if (req.method==='POST') result=robots.begin(user,token,key,body.replace);
            else if (['GET','DELETE'].includes(req.method))
              result=robots.poll(user,token,key,url.searchParams.get('id'),req.method==='DELETE');
          } else if (action==='remove' && req.method==='POST' && body.confirm===true)
            result=robots.remove(user,body.id);
        }
        if (!result) return deny('仅可管理获授权的班级和自己的机器人。');
        if (req.method!=='GET') recordAudit(user,'qq.'+action,{classId:key,details:{ok:!result.error}},req);
        if (result.error) return deny(result.error,409);
        return sendJson(res,result);
      }

      if (['/api/qq/binding','/api/qq/invitation','/api/qq/assistance','/api/qq/test','/api/qq/unlink','/api/qq/refresh'].includes(url.pathname)) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const user = hasRole(req, ['teacher']);
        const classId = url.searchParams.get('class') || user?.classId;
        if (!robots.allowed(user,classId))
          return sendJson(res, {ok:false,error:'仅班主任可操作本班 QQ 群'},403);
        if (rejectArchivedClass(res,classId)) return;
        const settings = qq.settings(classId);
        const action = url.pathname.split('/').pop();
        const error = (message,code=400)=>sendJson(res,{ok:false,error:message},code);
        const done = ()=>sendJson(res,{ok:true,schedule:teacherSchedule(user,classId,qq.settings(classId))});
        if (!body || typeof body !== 'object') return error('无效请求');
        if (action === 'invitation' && req.method === 'GET')
          {
            const selected=robots.candidate(user,classId,url.searchParams.get('bot') || undefined);
            if (!selected) return error('机器人未授权。',403);
            return sendJson(res,await qq.invitation(classId,selected));
          }
        if (req.method === 'POST') {
          if (['refresh','unlink','test'].includes(action) && !robots.candidate(user,classId,settings.botId))
            return error('请先绑定自己的机器人。',403);
          if (action === 'refresh') {
            await qq.refresh(classId);
            return done();
          }
          if (action === 'assistance') {
            qq.update(classId,{help:true});
            recordAudit(user,'qq.help',{classId},req);
            return done();
          }
          if (action === 'unlink') {
            if (!settings.groupOpenid || body.confirm !== true) return error('请确认解除本班群绑定。');
            qq.unlink(classId);
            recordAudit(user,'qq.unlink',{classId},req);
            return done();
          }
          if (action === 'test') {
            if (!settings.groupOpenid || body.confirm !== true) return error('请确认向已绑定群发送测试消息。');
            const result = await qq.send(classId,settings,'HomeworkHub 推送测试：本群已收到班级作业系统的测试消息。',{kind:'test'});
            recordAudit(user,'qq.test',{classId,details:deliveryResult(result)},req);
            return done();
          }
        }
        if (action !== 'binding') return error('不支持的操作',405);
        const token = parseCookies(req)[SESSION_COOKIE];
        const id = url.searchParams.get('id');
        if (req.method === 'POST' && !id) {
          if ('appId' in body || 'appSecret' in body || 'groupOpenid' in body) return error('绑定使用服务端机器人配置。');
          const selected=robots.candidate(user,classId,body.botId);
          if (!selected) return error('机器人未授权。',403);
          if (!qq.validate(selected)) return error('机器人未配置，请联系管理员。',409);
          const attempt = qqBindings.start({...user,classId},token,{mode:qq.describe(classId,settings).mode,...body},selected);
          if (!attempt) return error('请确认换绑并选择有效的绑定方式。',409);
          recordAudit(user,'qq.bind_start',{classId,details:{mode:attempt.mode}},req);
          return sendJson(res,{ok:true,...attempt});
        }
        const attempt = qqBindings.get(classId);
        if (!attempt || attempt.id !== id || attempt.token !== token)
          return error('绑定会话已失效，请重新生成。',410);
        if (req.method === 'DELETE') {
          qqBindings.cancel(classId);
          recordAudit(user,'qq.bind_cancel',{classId},req);
          return sendJson(res,{ok:true,cancelled:true});
        }
        if (attempt.error) return error(attempt.error,409);
        if (req.method === 'POST' && body.action === 'check') {
          if (!await qqBindings.check(attempt)) return error('请先在目标群发送绑定口令。',409);
        } else if (req.method === 'POST' && body.action === 'test') {
          if (!await qqBindings.test(attempt)) return error('绑定状态已变化，请刷新后核实。',409);
        } else if (req.method === 'POST' && body.action === 'confirm') {
          const reason = qqBindings.confirm(attempt,body.pin,req);
          if (reason) return error(reason,409);
          return done();
        } else if (req.method !== 'GET') return error('不支持的操作',405);
        return sendJson(res,{ok:true,...qqBindings.status(attempt)});
      }

      const pushRoute = /^\/api\/([a-z_]+)\/(schedule|send-text)$/.exec(url.pathname);
      if (pushRoute && providers.has(pushRoute[1])) {
        const [, channel, action] = pushRoute;
        const user = hasRole(req, action === 'schedule' ? ['teacher'] : ['admin', 'teacher']);
        if (!user) {
          sendJson(res, { ok: false, error: 'unauthorized' }, 403);
          return;
        }
        const scope=url.searchParams.get('class');
        const requested = (user.role==='admin' || (channel==='qq' && action==='schedule' && robots.allowed(user,scope))) && scope;
        const classId = requested ? (store.getClass(requested) || store.getClassBySlug(requested))?.id : resolveClassId(url, user);
        const write = (action === 'schedule' && req.method === 'PUT') || (action === 'send-text' && req.method === 'POST');
        const body = write ? await readBody(req) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, { ok: false, error: '无效的请求内容' }, 400);
          return;
        }
        if (!classId || !store.getClass(classId)) {
          sendJson(res, { ok: false, error: 'class not found' }, 404);
          return;
        }
        if (user.role==='teacher' && (url.searchParams.has('class') && url.searchParams.get('class')!==classId ||
            classId!==user.classId && !robots.allowed(getSessionUser(req),classId)))
          return sendJson(res,{ok:false,error:'仅可操作本班推送'},403);
        const provider = providers.get(channel);
        const previous = provider.settings(classId);
        if (action === 'schedule' && req.method === 'GET') {
          sendJson(res, { ok: true, schedule: channel==='qq' ? teacherSchedule(user,classId,previous) : provider.describe(classId,previous) });
          return;
        }
        if (rejectArchivedClass(res, classId)) return;

        if (action === 'send-text' && req.method === 'POST') {
          if (!previous.active) {
            sendJson(res, { ok: false, error: '该推送渠道已关闭' }, 409);
            return;
          }
          if (channel==='qq' && user.role==='teacher' && !robots.candidate(user,classId,previous.botId))
            return sendJson(res,{ok:false,error:'请先绑定自己的机器人。'},403);
          const date = todayKey();
          const custom = body.content !== undefined;
          if (custom && (typeof body.content !== 'string' || !body.content.trim() || body.content.length > 6000)) {
            sendJson(res, { ok: false, error: '通知内容须为 1–6000 字符' }, 400);
            return;
          }
          const content = custom ? body.content.trim() : homeworkText(classId, date, channel);
          if (body.preview !== undefined && (body.preview !== content || body.date !== date)) {
            return sendJson(res, { ok: false, error: '发送内容已变化，请重新预览确认' }, 409);
          }
          if (!content) {
            recordAudit(user, channel + '.send', { classId, target: date, details: { ok: true, skipped: true, sent: 0 } }, req);
            sendJson(res, { ok: true, skipped: true, sent: 0 });
            return;
          }
          if (channel==='qq' && body.revision!==undefined && body.revision!==provider.revision(classId))
            return sendJson(res,{error:'班级群已变化，请重新预览。'},409);
          if (body.provider && body.provider!==provider.id)
            return sendJson(res,{error:'渠道已变更，请重新预览。'},409);
          const result = await provider.send(classId, previous, content,{username:user.username,ip:clientIp(req),date,custom});
          if (result.recorded) return sendJson(res,result,result.status);
          recordAudit(user, channel + '.send', { classId, target: date, details: { ...deliveryResult(result), custom } }, req);
          sendJson(res, result, result.status);
          return;
        }

        if (action === 'schedule' && req.method === 'PUT') {
          const { time = previous.time, enabled = previous.enabled, active = previous.active } = body;
          if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ||
              typeof active !== 'boolean' || typeof enabled !== 'boolean') {
            sendJson(res, { ok: false, error: '无效的推送开关或发送时间' }, 400);
            return;
          }
          if (channel==='qq' && previous.groupOpenid && !robots.candidate(user,classId,previous.botId) &&
              ((active && !previous.active) || (enabled && !previous.enabled) || time!==previous.time))
            return sendJson(res,{ok:false,error:'请先绑定自己的机器人再调整推送计划。'},403);
          const settings = { ...previous, active, enabled, time };
          const problem = provider.save(classId,settings,body);
          if (problem) return sendJson(res,{ok:false,error:problem},400);
          recordAudit(user, channel + '.schedule', { classId, details: { active, enabled, time } }, req);
          sendJson(res, { ok: true, schedule: channel==='qq' ? teacherSchedule(user,classId,settings) : provider.describe(classId,settings) });
          return;
        }
      }

      if (await serveAsset(url.pathname, res, APP_VERSION)) return;

      sendJson(res, { ok: false, error: 'not found' }, 404);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof PayloadTooLargeError) {
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });
        res.end(JSON.stringify({ ok: false, error: error.message }));
        req.destroy();
        return;
      }
      console.error(error);
      sendJson(res, { ok: false, error: error.message }, 500);
    }
  }

  bootstrapAdmin();
  return { handle, runScheduledSendTick, runDailyBackup, gcSessions, clients, closeBindings() { qqBindings.clear(); robots.clear(); } };
}
