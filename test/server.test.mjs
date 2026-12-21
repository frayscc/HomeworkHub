import { createPrivateKey, randomBytes, sign, verify } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(__dirname, '..', 'server.mjs');
const ADMIN_PASSWORD = 'testpass';
const worker = process.env.HH_RUNTIME === 'workers';
const version = worker ? JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version : 'test-version';

let proc;
let dataDir;
let base;

async function startServer() {
  dataDir = await mkdtemp(path.join(tmpdir(), 'hw-test-'));
  const port = 4100 + Math.floor(Math.random() * 800);
  base = `http://127.0.0.1:${port}`;
  const settings = { ADMIN_PASSWORD, QQ_BOT_APP_ID:'123456', QQ_BOT_APP_SECRET:'test-secret', SUPER_ADMIN_PIN: '67329104', CLASSROOM_MAINTENANCE_KEY: 'maintenance-secret' };
  const args = worker ? [
    'node_modules/wrangler/wrangler-dist/cli.js', 'dev', '--local', '--test-scheduled', '--upstream-protocol', 'http',
    // Wrangler rewrites Origin when it matches its local proxy host.
    '--local-upstream', 'school.example',
    '--ip', '127.0.0.1', '--port', String(port), '--persist-to', dataDir,
    ...Object.entries(settings).flatMap(([key, value]) => ['--var', key + ':' + value])
  ] : [SERVER];
  proc = spawn(process.execPath, args, {
    env: { ...process.env, ...settings, PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: '0',
      APP_VERSION: version, TZ: 'Asia/Shanghai', TRUST_PROXY: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  for (let i = 0; i < 200; i += 1) {
    if (proc.exitCode !== null) throw new Error('Test server exited early');
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) return;
    } catch {
      // server not up yet
    }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not become healthy in time');
}

async function stopServer() {
  if (proc && proc.exitCode === null) {
    proc.kill('SIGTERM');
    await new Promise(r => proc.on('exit', r));
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
}

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie');
  return raw ? raw.split(';')[0] : null;
}

async function login(username, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  return { status: res.status, body: await res.json(), cookie: cookieFrom(res) };
}

function api(pathname, { method = 'GET', cookie, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  return fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
}

function sseReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next() {
      while (true) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block.split('\n').find(line => line.startsWith('data: '));
          if (data) return JSON.parse(data.slice(6));
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error('SSE stream ended');
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
    cancel() { return reader.cancel(); }
  };
}

before(startServer);
after(stopServer);

test('onboarding, disposable demo and guarded recovery with a safety copy', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const post = (route, body, auth = cookie) => api('/api/' + route, { method:'POST', cookie:auth, body });
  const dashboard = async auth => (await api('/api/dashboard', { cookie:auth })).json();
  assert.equal((await dashboard(cookie)).setup.available, true);
  const { name } = await (await post('backups')).json();
  const setup = { school:'测试学校', name:'202415班', username:'202415', password:randomBytes(16).toString('hex'), subjects:['语文','数学','英语'] };
  assert.equal((await post('setup', { ...setup, subjects:[] })).status, 400);
  assert.equal((await post('setup', setup)).status, 200);
  assert.equal((await post('setup', setup)).status, 409);
  const { cookie: entry } = await login(setup.username, setup.password);
  assert.ok(entry);
  assert.equal((await post('demo', { enable:true }, entry)).status, 403);
  const { id } = await (await post('demo', { enable:true })).json();
  assert.ok(id);
  assert.equal((await dashboard(cookie)).setup.demo, id);
  const demo = await (await api('/api/state?class=' + id, { cookie })).json();
  assert.equal(demo.days[demo.today].items.length, 3);
  assert.equal((await post('demo', { enable:false, id:'default' })).status, 400);
  assert.equal((await post('demo', { enable:false, id })).status, 200);
  const restore = { name, password:ADMIN_PASSWORD, confirm:name };
  assert.equal((await post('backups/restore', restore, entry)).status, 403);
  assert.equal((await post('backups/restore', { ...restore, password:'incorrect' })).status, 403);
  assert.equal((await post('backups/restore', { ...restore, confirm:'wrong' })).status, 403);
  const response = await post('backups/restore', restore);
  assert.equal(response.status, 200);
  const { safety } = await response.json();
  assert.ok(safety && safety !== name);
  assert.notEqual((await api('/api/dashboard', { cookie })).status, 200);
  const { cookie: fresh } = await login('admin', ADMIN_PASSWORD);
  assert.equal((await dashboard(fresh)).setup.available, true);
  const stale = await api('/api/day',{method:'PUT',cookie:fresh,body:{epoch:'',items:[]}});
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).error,'snapshot restored');
  assert.ok((await (await api('/api/backups', { cookie:fresh })).json()).files.some(f => f.name === safety));
});


test('GET /healthz returns ok', async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test('login with wrong password is rejected', async () => {
  const { status, body } = await login('admin', 'nope');
  assert.equal(status, 401);
  assert.equal(body.ok, false);
});

test('login is rate limited after repeated failures', async () => {
  let last = 401;
  for (let i = 0; i < 6; i += 1) {
    last = (await login('ghost', 'x')).status;
  }
  assert.equal(last, 429);
});

test('admin login succeeds and sets a session cookie', async () => {
  const { status, body, cookie } = await login('admin', ADMIN_PASSWORD);
  assert.equal(status, 200);
  assert.equal(body.user.role, 'admin');
  assert.ok(cookie, 'expected a session cookie');
});

test('creating an existing username cannot silently replace its password', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const first = await api('/api/users', {
    method: 'POST', cookie: admin.cookie,
    body: { username: 'stableuser', password: 'original-pass', role: 'classroom', mustChangePassword: false }
  });
  assert.equal(first.status, 200);
  const duplicate = await api('/api/users', {
    method: 'POST', cookie: admin.cookie,
    body: { username: 'stableuser', password: 'replacement-pass', role: 'classroom', mustChangePassword: false }
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await login('stableuser', 'original-pass')).status, 200);
  assert.equal((await login('stableuser', 'replacement-pass')).status, 401);
});

test('admin can inspect accounts, edit profile separately, and reset another password', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const createdClass = await (await api('/api/classes', {
    method: 'POST', cookie: admin.cookie, body: { name: '202421班', slug: 'account-test' }
  })).json();
  const classId = createdClass.class.id;
  await api('/api/users', {
    method: 'POST', cookie: admin.cookie,
    body: { username: 'profileuser', password: 'profile-old', role: 'classroom', classId, mustChangePassword: false }
  });

  const users = (await (await api('/api/users', { cookie: admin.cookie })).json()).users;
  assert.ok(users.some(user => user.username === 'admin'));
  assert.equal(Object.hasOwn(users.find(user => user.username === 'profileuser'), 'passwordHash'), false);

  const updated = await api('/api/users', {
    method: 'PUT', cookie: admin.cookie,
    body: { username: 'profileuser', role: 'teacher', classId }
  });
  assert.equal(updated.status, 200);
  assert.equal((await login('profileuser', 'profile-old')).body.user.role, 'teacher');

  const reset = await api('/api/users/password', {
    method: 'PUT', cookie: admin.cookie,
    body: { username: 'profileuser', password: 'profile-new' }
  });
  assert.equal(reset.status, 200);
  assert.equal((await login('profileuser', 'profile-old')).status, 401);
  const relogin = await login('profileuser', 'profile-new');
  assert.equal(relogin.status, 200);
  assert.equal(relogin.body.user.mustChangePassword, true);
});

test('session cookie is persistent (Max-Age + Expires) so Safari keeps it', async () => {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
  });
  const raw = res.headers.get('set-cookie') || '';
  assert.match(raw, /Max-Age=\d+/, 'expected a Max-Age attribute');
  assert.match(raw, /Expires=/, 'expected an absolute Expires attribute');
  const maxAge = Number(raw.match(/Max-Age=(\d+)/)[1]);
  assert.ok(maxAge >= 60 * 60 * 24 * 119, 'expected a multi-month lifetime');
});

test('new teacher accounts must change a strong initial password before using the app', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const weak = await api('/api/users', {
    method: 'POST', cookie: admin.cookie,
    body: { username: 'weak-user', password: 'short', role: 'classroom' }
  });
  assert.equal(weak.status, 400);

  const created = await api('/api/users', {
    method: 'POST', cookie: admin.cookie,
    body: { username: 'first-login-user', password: 'initial123', role: 'teacher', classId: 'default' }
  });
  assert.equal(created.status, 200);
  const first = await login('first-login-user', 'initial123');
  assert.equal(first.body.user.mustChangePassword, true);

  const page = await fetch(`${base}/admin.html`, { headers: { cookie: first.cookie }, redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.equal(page.headers.get('location'), '/change-password.html');
  assert.equal((await api('/api/state', { cookie: first.cookie })).status, 403);
  assert.equal((await api('/change-password.html', { cookie: first.cookie })).status, 200);

  const wrong = await api('/api/users/password', {
    method: 'PUT', cookie: first.cookie,
    body: { currentPassword: 'not-the-password', password: 'replacement123' }
  });
  assert.equal(wrong.status, 400);
  const changed = await api('/api/users/password', {
    method: 'PUT', cookie: first.cookie,
    body: { currentPassword: 'initial123', password: 'replacement123' }
  });
  assert.equal(changed.status, 200);
  assert.match(changed.headers.get('set-cookie') || '', /Max-Age=0/);

  const active = await login('first-login-user', 'replacement123');
  assert.equal(active.body.user.mustChangePassword, false);
  assert.equal((await api('/api/state', { cookie: active.cookie })).status, 200);
});

test('classroom accounts use kiosk sessions and require maintenance unlock to change password or logout', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  await api('/api/users', {
    method: 'POST', cookie: admin.cookie,
    body: { username: 'kiosk-user', password: 'kiosk-pass', role: 'classroom', classId: 'default' }
  });
  const kiosk = await login('kiosk-user', 'kiosk-pass');
  assert.equal(kiosk.status, 200);
  assert.equal(kiosk.body.user.mustChangePassword, false);
  const maxAge = Number(kiosk.cookie ? (await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'kiosk-user', password: 'kiosk-pass' })
  })).headers.get('set-cookie').match(/Max-Age=(\d+)/)[1] : 0);
  assert.ok(maxAge >= 60 * 60 * 24 * 180);

  const passwordPage = await api('/change-password.html', { cookie: kiosk.cookie });
  assert.equal(passwordPage.status, 200);
  assert.equal(passwordPage.url.endsWith('/classroom.html'), true);
  assert.equal((await api('/api/users/password', {
    method: 'PUT', cookie: kiosk.cookie,
    body: { currentPassword: 'kiosk-pass', password: 'kiosk-pass-new' }
  })).status, 403);
  assert.equal((await api('/api/auth/logout', { method: 'POST', cookie: kiosk.cookie })).status, 403);
  assert.equal((await api('/api/classroom/maintenance', {
    method: 'POST', cookie: kiosk.cookie, body: { key: 'wrong-secret' }
  })).status, 403);
  assert.equal((await api('/api/classroom/maintenance', {
    method: 'POST', cookie: kiosk.cookie, body: { key: 'maintenance-secret' }
  })).status, 200);
  const me = await (await api('/api/auth/me', { cookie: kiosk.cookie })).json();
  assert.equal(me.user.maintenanceUnlocked, true);
  assert.equal((await api('/api/auth/logout', { method: 'POST', cookie: kiosk.cookie })).status, 200);
});

test('security headers and same-origin checks protect browser mutations', async () => {
  const loginPage = await api('/login.html');
  assert.equal(loginPage.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(loginPage.headers.get('x-frame-options'), 'DENY');
  assert.match(loginPage.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

  const crossOrigin = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://attacker.invalid' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
  });
  assert.equal(crossOrigin.status, 403);
  const sameOrigin = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: worker ? 'http://school.example' : base },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
  });
  assert.equal(sameOrigin.status, 200);
  const wrongScheme = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: worker ? 'https://school.example' : base.replace('http:', 'https:') },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD })
  });
  assert.equal(wrongScheme.status, 403);
});

test('audit records are class-scoped and never contain secrets', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2026-08-08';
  await fetch(base + '/api/day?class=default', {
    method: 'PUT',
    headers: { cookie: admin.cookie, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.4, 203.0.113.9' },
    body: JSON.stringify({ date, entries: { '语文': '审计测试作业' } })
  });
  const res = await api('/api/audit?class=default&limit=20', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  const rows = (await res.json()).audit;
  const saved = rows.find(row => row.action === 'homework.save' && row.target === date);
  assert.equal(saved.actor, 'admin');
  assert.equal(saved.ip, worker ? '127.0.0.1' : '203.0.113.9');
  assert.equal(saved.classId, 'default');
  assert.equal(JSON.stringify(saved).includes(ADMIN_PASSWORD), false);

  const classroom = await login('classroom1', 'pass1234');
  assert.equal((await api('/api/audit?class=default', { cookie: classroom.cookie })).status, 401);
});

test('SSE sends an incremental day event after the initial state', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events?class=default`, {
    headers: { cookie: admin.cookie }, signal: controller.signal
  });
  const events = sseReader(response);
  try {
    const initial = await events.next();
    assert.equal(initial.type, 'state');
    await api('/api/day?class=default', {
      method: 'PUT', cookie: admin.cookie,
      body: { date: '2026-08-09', entries: { '数学': '增量推送测试' } }
    });
    const update = await events.next();
    assert.equal(update.type, 'day');
    assert.equal(update.date, '2026-08-09');
    assert.equal(update.day.entries['数学'], '增量推送测试');
    assert.equal(Object.hasOwn(update, 'state'), false);
  } finally {
    await events.cancel();
    controller.abort();
  }
});

test('anonymous /api/state is rejected; logged-in user sees history', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  await api('/api/day', { method: 'PUT', cookie, body: { date: '2020-01-01', entries: { '语文': '历史作业' } } });

  const anon = await api('/api/state');
  assert.equal(anon.status, 401, 'anonymous access must be rejected');

  const full = await (await api('/api/state', { cookie })).json();
  assert.equal('2020-01-01' in full.days, true, 'logged-in user should see the stored day');
});

function todayKey() {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = Object.fromEntries(formatter.formatToParts(new Date()).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

test('classroom accounts cannot change the subject list', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  await api('/api/users', { method: 'POST', cookie: admin.cookie, body: { username: 'classroom1', password: 'pass1234', role: 'classroom', mustChangePassword: false } });
  const cr = await login('classroom1', 'pass1234');

  const before = (await (await api('/api/state', { cookie: admin.cookie })).json()).subjects;
  const today = todayKey();

  await api('/api/day', { method: 'PUT', cookie: cr.cookie, body: { date: today, subjects: ['HACKED'], entries: {} } });
  const afterClassroom = (await (await api('/api/state', { cookie: admin.cookie })).json()).subjects;
  assert.deepEqual(afterClassroom, before, 'classroom must not change subjects');

  await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date: today, subjects: ['语文', '数学'], entries: {} } });
  const afterAdmin = (await (await api('/api/state', { cookie: admin.cookie })).json()).subjects;
  assert.deepEqual(afterAdmin, ['语文', '数学'], 'admin should change subjects');
});

test('PUT /api/subjects rejects classroom but allows teacher within own class', async () => {
  const cr = await login('classroom1', 'pass1234');
  const res = await api('/api/subjects', { method: 'PUT', cookie: cr.cookie, body: { subjects: ['x'] } });
  assert.equal(res.status, 401);
});

test('classroom accounts can only edit today\'s homework', async () => {
  const cr = await login('classroom1', 'pass1234');
  const res = await api('/api/day', { method: 'PUT', cookie: cr.cookie, body: { date: '2020-02-02', entries: { '语文': '过去' } } });
  assert.equal(res.status, 403);
});

test('classroom can read any past day for reference but not write it', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date: '2019-09-09', entries: { '语文': '历史参考' } } });

  const cr = await login('classroom1', 'pass1234');
  const res = await api('/api/day?date=2019-09-09', { cookie: cr.cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.entries['语文'], '历史参考', 'classroom should be able to read past days');

  const write = await api('/api/day', { method: 'PUT', cookie: cr.cookie, body: { date: '2019-09-09', entries: { '语文': '改写' } } });
  assert.equal(write.status, 403, 'classroom must not be able to write past days');
});

test('GET /api/day requires login and validates the date', async () => {
  assert.equal((await api('/api/day?date=2019-09-09')).status, 401);
  const cr = await login('classroom1', 'pass1234');
  assert.equal((await api('/api/day?date=not-a-date', { cookie: cr.cookie })).status, 400);
  assert.equal((await api('/api/day?date=2026-02-30', { cookie: cr.cookie })).status, 400);
  assert.equal((await api('/api/day', { method: 'PUT', cookie: cr.cookie, body: { date: '2026-13-01', entries: {} } })).status, 400);
});

test('public metadata and authenticated state expose authoritative date and app version', async () => {
  const metaRes = await api('/api/meta');
  assert.equal(metaRes.status, 200);
  const meta = await metaRes.json();
  assert.equal(meta.appVersion, version);
  assert.equal(meta.today, todayKey());
  assert.equal(meta.timezone, 'Asia/Shanghai');
  assert.equal(metaRes.headers.get('x-homeworkhub-version'), version);

  const css = await api('/styles.css');
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('cache-control'), 'no-cache');

  const admin = await login('admin', ADMIN_PASSWORD);
  const state = await (await api('/api/state', { cookie: admin.cookie })).json();
  assert.equal(state.appVersion, meta.appVersion);
  assert.equal(state.today, meta.today);
});

test('release cache headers revalidate application files but keep fonts immutable', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const page = await api('/classroom.html', { cookie: admin.cookie });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.equal(page.headers.get('x-homeworkhub-version'), version);
  const pageText = await page.text();
  assert.ok(pageText.includes('/styles.css?v=' + version));
  assert.ok(pageText.includes('/sw.js?v=' + version));
  assert.doesNotMatch(pageText, /__APP_VERSION__/);

  const css = await api('/styles.css');
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('cache-control'), 'no-cache');
  assert.equal(css.headers.get('x-homeworkhub-version'), version);

  const font = await api('/fonts/LXGWWenKai-UI.woff2');
  assert.equal(font.status, 200);
  assert.match(font.headers.get('cache-control') || '', /max-age=31536000/);
  assert.match(font.headers.get('cache-control') || '', /immutable/);

  const meta = await api('/api/meta');
  assert.equal(meta.headers.get('cache-control'), 'no-store');
});

test('push settings persist per class, omit credentials, and enforce the channel switch', async () => {
  assert.equal((await api('/api/qq/schedule')).status, 401);
  const admin = await login('admin', ADMIN_PASSWORD);
  assert.equal((await api('/api/qq/schedule', { cookie: admin.cookie })).status, 403);
  assert.equal((await api('/api/wecom/schedule', { method: 'PUT', cookie: admin.cookie, body: {} })).status, 403);
  const classRes = await api('/api/classes', { method: 'POST', cookie: admin.cookie, body: { name: '202422班', slug: 'push-scope-test' } });
  const { class: cls } = await classRes.json();
  await api('/api/users', { method: 'POST', cookie: admin.cookie, body: { role: 'teacher', classId: cls.id, username: 'push_head', password: 'push-head-pass', mustChangePassword: false } });
  const { cookie } = await login('push_head', 'push-head-pass');
  const settings = { active: false, enabled: true, time: '17:30' };
  assert.equal((await api('/api/qq/schedule?class=default',{method:'PUT',cookie,body:settings})).status,403);
  for (const key of ['groupOpenid','appId','appSecret']) {
    assert.equal((await api('/api/qq/schedule',{method:'PUT',cookie,body:{[key]:'override'}})).status,400);
  }
  const saved = await api('/api/qq/schedule', { method: 'PUT', cookie, body: settings });
  assert.equal(saved.status, 200);
  for (const response of [saved, await api('/api/qq/schedule', { cookie })]) {
    const { schedule } = await response.json();
    assert.equal(schedule.configured,false);
    assert.doesNotMatch(JSON.stringify(schedule),/system|系统机器人/);
    assert.equal(schedule.bound,false);
    assert.equal(schedule.active,false);
    assert.equal(schedule.time,'17:30');
    assert.doesNotMatch(JSON.stringify(schedule),/appId|appSecret|groupOpenid|test-secret/);
  }
  assert.equal((await api('/api/qq/send-text', { method: 'POST', cookie, body: { content: '测试' } })).status, 409);
  const wecom = await api('/api/wecom/schedule', {
    method: 'PUT', cookie, body: { active: false, webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test' }
  });
  assert.equal(wecom.status, 200);
  const { schedule } = await wecom.json();
  assert.equal(schedule.hasWebhook, true);
  assert.equal(Object.hasOwn(schedule, 'webhook'), false);
});

test('robot scans, group changes and QQ scheduling require a teacher with explicit scope', async()=>{
  const admin=await login('admin',ADMIN_PASSWORD);
  const head=await login('push_head','push-head-pass');
  const entry=await login('classroom1','pass1234');
  const get=(who,path)=>api('/api/qq/'+path,{cookie:who.cookie});
  const post=(who,path,body={})=>api('/api/qq/'+path,{method:'POST',cookie:who.cookie,body});
  const approval={username:'push_head',confirm:true};
  assert.equal((await get(entry,'robots')).status,403);
  for (const path of ['robots/scan','robots/remove','binding','unlink','test']) {
    assert.equal((await post(head,path+'?class=default',{confirm:true})).status,403);
    assert.equal((await post(entry,path)).status,403);
  }
  assert.equal((await post(head,'robots/grant?class=default',approval)).status,403);
  assert.equal((await post(admin,'robots/grant?class=default',approval)).status,200);
  const inventory=await (await get(head,'robots')).json();
  assert.ok(inventory.classes.some(c=>c.id==='default'));
  assert.doesNotMatch(JSON.stringify(inventory),/appSecret|appId|test-secret/);
  assert.equal((await get(head,'schedule?class=default')).status,200);
  assert.equal((await post(head,'send-text?class=default',{content:'test'})).status,403);
  assert.equal((await post(head,'binding?class=default',{botId:'invalid'})).status,403);
  assert.equal((await post(admin,'robots/grant?class=default',{username:'',confirm:true})).status,200);
  assert.equal((await get(head,'schedule?class=default')).status,403);
});

test('teachers cannot select system bots, signed system webhooks remain supported', async () => {
  const { cookie } = await login('push_head', 'push-head-pass');
  const path = '/api/qq/binding';
  const start = () => api(path, { method:'POST', cookie, body:{mode:'webhook'} });
  for (const other of [await login('admin', ADMIN_PASSWORD), await login('classroom1', 'pass1234')]) {
    assert.equal((await api(path, { method:'POST', cookie:other.cookie, body:{} })).status, 403);
  }
  assert.equal((await api(path+'?class=default', { method:'POST', cookie, body:{} })).status, 403);
  assert.equal((await start()).status,403);
  assert.equal((await api(path,{method:'POST',cookie,body:{botId:'system'}})).status,403);
  assert.equal((await api('/api/qq/invitation?bot=system',{cookie})).status,403);
  const key = createPrivateKey({format:'der',type:'pkcs8',key:Buffer.concat([
    Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from('test-secret'.repeat(3).slice(0,32))
  ])});
  const ts = String(Math.floor(Date.now()/1000));
  const callback = (payload, overrides = {}) => {
    const body = JSON.stringify(payload, null, 2);
    return fetch(base+'/api/qq/webhook',{method:'POST',body,headers:{
      'content-type':'application/json','x-bot-appid':'123456','x-signature-timestamp':ts,
      'x-signature-ed25519':sign(null,Buffer.from(ts+body),key).toString('hex'),...overrides
    }});
  };
  const challenge = await (await callback({op:13,d:{event_ts:ts,plain_token:'QQtoken42'}})).json();
  assert.equal(challenge.plain_token,'QQtoken42');
  assert.ok(verify(null,Buffer.from(ts+'QQtoken42'),key,Buffer.from(challenge.signature,'hex')));
  const event = {op:0,t:'GROUP_DEL_ROBOT',d:{group_openid:'QQ_NEW_123456'}};
  assert.equal((await callback(event,{'x-bot-appid':'654321'})).status,403);
  assert.equal((await callback(event,{'x-signature-ed25519':'00'.repeat(64)})).status,403);
  assert.equal((await callback(event)).status,200);
  const schedule = (await (await api('/api/qq/schedule',{cookie})).json()).schedule;
  assert.equal(schedule.bound,false);
  assert.equal(schedule.time,'17:30');
  assert.equal((await api('/api/qq/unlink',{cookie,method:'POST',body:{}})).status,403);
  assert.equal((await api('/api/qq/binding',{cookie,method:'POST',body:{appId:'bad'}})).status,400);
  const help = await api('/api/qq/assistance',{cookie,method:'POST',body:{}});
  assert.equal((await help.json()).schedule.help,true);
  const admin = await login('admin',ADMIN_PASSWORD);
  const dashboard = await (await api('/api/dashboard',{cookie:admin.cookie})).json();
  const cls=dashboard.classes.find(c=>c.slug==='push-scope-test');
  assert.ok(cls.needsRobotHelp);
  const overview=async()=> (await api('/api/qq/robots',{cookie:admin.cookie})).json();
  const data=await overview();
  const alert=data.classes.find(c=>c.id===cls.id).alert;
  const post=(path,body,auth=admin.cookie)=>api('/api/qq/robots/'+path,{method:'POST',cookie:auth,body});
  const dismiss='dismiss?class='+cls.id;
  assert.equal((await post(dismiss,{confirm:true,alert},cookie)).status,403);
  assert.equal((await post(dismiss,{confirm:true,alert})).status,200);
  assert.equal((await overview()).classes.find(c=>c.id===cls.id).help,false);
  const release={key:data.systems[0].key,confirm:true};
  assert.equal((await post('release',release,cookie)).status,403);
  assert.equal((await post('release',{...release,confirm:false})).status,403);
  assert.equal((await post('release',release)).status,200);
  assert.deepEqual((await overview()).systems,[]);
});

test('concurrent edits to different subjects are merged without data loss', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-05-12';
  await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date, entries: { '语文': '原语文', '数学': '原数学' } } });
  const base = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();

  const first = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, entries: { ...base.entries, '语文': '新语文' } }
  });
  assert.equal(first.status, 200);

  const second = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, entries: { ...base.entries, '数学': '新数学' } }
  });
  assert.equal(second.status, 200);
  const merged = await second.json();
  assert.equal(merged.merged, true);
  assert.deepEqual(merged.entries, { '语文': '新语文', '数学': '新数学' });
});

test('concurrent edits to the same subject return a conflict', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-05-13';
  await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date, entries: { '语文': '原内容' } } });
  const base = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, entries: { '语文': '设备甲' } }
  });
  const conflict = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, entries: { '语文': '设备乙' } }
  });
  assert.equal(conflict.status, 409);
  const body = await conflict.json();
  assert.deepEqual(body.conflicts, ['语文']);
  assert.equal(body.current.entries['语文'], '设备甲');
});

test('legacy newline homework is exposed as stable structured items', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-06-01';
  await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, entries: { '数学': '第一项\n\n第二项\n无' } }
  });
  const day = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  assert.deepEqual(day.items.map(item => item.content), ['第一项', '第二项']);
  assert.ok(day.items.every(item => item.id && item.assignedDate === date));
});

test('structured items mirror legacy text and can be queried by due date', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-06-02';
  const dueDate = '2025-06-06';
  await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date, entries: { '数学': '练习册\n订正试卷' } } });
  const base = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  const items = base.items.map((item, index) => ({ ...item, dueDate: index === 0 ? dueDate : null }));
  const savedRes = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, items }
  });
  assert.equal(savedRes.status, 200);
  const saved = await savedRes.json();
  assert.equal(saved.entries['数学'], '练习册\n订正试卷');
  assert.equal(saved.items.find(item => item.content === '练习册').dueDate, dueDate);

  const due = await (await api(`/api/due-items?date=${dueDate}`, { cookie: admin.cookie })).json();
  assert.equal(due.items.length, 1);
  assert.equal(due.items[0].content, '练习册');
  assert.equal(due.items[0].assignedDate, date);
});

test('legacy clients preserve item ids and due dates when inserting a line', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-06-02';
  const before = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  const tracked = before.items.find(item => item.content === '练习册');
  await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, entries: { '数学': '新增项目\n练习册\n订正试卷' } }
  });
  const after = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  const preserved = after.items.find(item => item.content === '练习册');
  assert.equal(preserved.id, tracked.id);
  assert.equal(preserved.dueDate, tracked.dueDate);
});

test('concurrent due-date edits on different items are merged', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-06-09';
  await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date, entries: { '数学': '项目甲\n项目乙' } } });
  const base = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  const firstItems = base.items.map((item, index) => ({ ...item, dueDate: index === 0 ? '2025-06-10' : null }));
  const secondItems = base.items.map((item, index) => ({ ...item, dueDate: index === 1 ? '2025-06-11' : null }));

  const first = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, baseItems: base.items, items: firstItems }
  });
  assert.equal(first.status, 200);
  const second = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, baseItems: base.items, items: secondItems }
  });
  assert.equal(second.status, 200);
  const merged = await second.json();
  assert.deepEqual(merged.items.map(item => item.dueDate), ['2025-06-10', '2025-06-11']);
});

test('concurrent due-date edits on the same item return a conflict', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-06-09';
  const base = await (await api(`/api/day?date=${date}`, { cookie: admin.cookie })).json();
  const firstItems = base.items.map((item, index) => ({ ...item, dueDate: index === 0 ? '2025-06-12' : item.dueDate }));
  const secondItems = base.items.map((item, index) => ({ ...item, dueDate: index === 0 ? '2025-06-13' : item.dueDate }));
  await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, baseItems: base.items, items: firstItems }
  });
  const conflict = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, revision: base.updatedAt, baseEntries: base.entries, baseItems: base.items, items: secondItems }
  });
  assert.equal(conflict.status, 409);
  assert.deepEqual((await conflict.json()).itemConflicts, [base.items[0].id]);
});

test('due-item queries require login and remain isolated by class', async () => {
  assert.equal((await api('/api/due-items?date=2025-09-02')).status, 401);
  const admin = await login('admin', ADMIN_PASSWORD);
  const created = await (await api('/api/classes', {
    method: 'POST', cookie: admin.cookie, body: { name: '202423班', slug: 'due-test' }
  })).json();
  const date = '2025-09-01';
  const dueDate = '2025-09-02';
  await api(`/api/day?class=${created.class.id}`, {
    method: 'PUT', cookie: admin.cookie,
    body: { date, items: [{ subject: '数学', content: '班级专属项目', dueDate }] }
  });
  const own = await (await api(`/api/due-items?date=${dueDate}&class=${created.class.id}`, { cookie: admin.cookie })).json();
  const other = await (await api(`/api/due-items?date=${dueDate}&class=default`, { cookie: admin.cookie })).json();
  assert.equal(own.items.some(item => item.content === '班级专属项目'), true);
  assert.equal(other.items.some(item => item.content === '班级专属项目'), false);
});

test('today-due summary defaults to the authoritative server date', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const created = await (await api('/api/classes', {
    method: 'POST', cookie: admin.cookie, body: { name: '202424班', slug: 'today-due-summary' }
  })).json();
  const dueDate = todayKey();
  const assigned = new Date(`${dueDate}T00:00:00Z`);
  assigned.setUTCDate(assigned.getUTCDate() - 1);
  const assignedDate = assigned.toISOString().slice(0, 10);
  await api(`/api/day?class=${created.class.id}`, {
    method: 'PUT', cookie: admin.cookie,
    body: { date: assignedDate, items: [{ subject: '语文', content: '背诵课文', dueDate }] }
  });

  const res = await api(`/api/due-items?class=${created.class.id}`, { cookie: admin.cookie });
  assert.equal(res.status, 200);
  const summary = await res.json();
  assert.equal(summary.date, dueDate);
  assert.equal(summary.today, dueDate);
  assert.deepEqual(summary.items.map(item => ({ subject: item.subject, content: item.content, assignedDate: item.assignedDate })), [
    { subject: '语文', content: '背诵课文', assignedDate }
  ]);
});

test('structured item validation rejects invalid due dates and multiline items', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const date = '2025-07-01';
  const invalidDue = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, items: [{ subject: '语文', content: '内容', dueDate: date }] }
  });
  assert.equal(invalidDue.status, 400);

  const multiline = await api('/api/day', {
    method: 'PUT', cookie: admin.cookie,
    body: { date, items: [{ subject: '语文', content: '第一行\n第二行', dueDate: '2025-07-02' }] }
  });
  assert.equal(multiline.status, 400);
});

test('oversized request body returns 413', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const big = JSON.stringify({ date: todayKey(), entries: { '语文': 'a'.repeat(1_100_000) } });
  const res = await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: big });
  assert.equal(res.status, 413);
});

test('logged-in state is capped at the recent days window', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  for (let i = 0; i < 65; i += 1) {
    const date = new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10);
    await api('/api/day', { method: 'PUT', cookie: admin.cookie, body: { date, entries: {} } });
  }
  const full = await (await api('/api/state', { cookie: admin.cookie })).json();
  assert.ok(Object.keys(full.days).length <= 60, `expected <= 60 days, got ${Object.keys(full.days).length}`);
});

test('the retired image endpoints do not render or send images', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  assert.equal((await api('/api/poster.svg', { cookie })).status, 404);
  assert.equal((await api('/api/poster.png', { cookie })).status, 404);
  assert.equal((await api('/api/qq/poster.png', { cookie })).status, 404);
  assert.equal((await api('/api/qq/send-poster', { method: 'POST', cookie, body: {} })).status, 404);
});

test('admin can create a class and bind a teacher to it', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const created = await (await api('/api/classes', { method: 'POST', cookie: admin.cookie, body: { name: '202425班', slug: '3b' } })).json();
  assert.equal(created.ok, true);
  const classId = created.class.id;
  const r = await api('/api/users', { method: 'POST', cookie: admin.cookie, body: { username: 'teacher3b', password: 'pass1234', role: 'classroom', classId, mustChangePassword: false } });
  assert.equal(r.status, 200);
  const me = await (await api('/api/auth/me', { cookie: (await login('teacher3b', 'pass1234')).cookie })).json();
  assert.equal(me.user.classId, classId);
});

test('duplicate class slug is rejected', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const res = await api('/api/classes', { method: 'POST', cookie: admin.cookie, body: { name: '202426班', slug: '3b' } });
  assert.equal(res.status, 409);
});

test('classes can be archived, restored, and only then permanently deleted', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const created = await (await api('/api/classes', {
    method: 'POST', cookie: admin.cookie, body: { name: '202427班', slug: 'graduated-test' }
  })).json();
  const classId = created.class.id;

  const activeDelete = await api('/api/classes', { method: 'DELETE', cookie: admin.cookie, body: { id: classId } });
  assert.equal(activeDelete.status, 409);

  const archived = await api('/api/classes/archive', {
    method: 'PUT', cookie: admin.cookie, body: { id: classId, archived: true }
  });
  assert.equal(archived.status, 200);
  assert.equal((await archived.json()).class.archived, true);
  const listed = (await (await api('/api/classes', { cookie: admin.cookie })).json()).classes;
  assert.equal(listed.find(cls => cls.id === classId).archived, true);

  const blockedWrite = await api(`/api/day?class=${classId}`, {
    method: 'PUT', cookie: admin.cookie, body: { date: '2026-09-15', entries: { '数学': '不应保存' } }
  });
  assert.equal(blockedWrite.status, 409);

  const restored = await api('/api/classes/archive', {
    method: 'PUT', cookie: admin.cookie, body: { id: classId, archived: false }
  });
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).class.archived, false);

  await api('/api/classes/archive', { method: 'PUT', cookie: admin.cookie, body: { id: classId, archived: true } });
  const removed = await api('/api/classes', { method: 'DELETE', cookie: admin.cookie, body: { id: classId } });
  assert.equal(removed.status, 200);
});

test('default class may be archived but cannot be deleted', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const archived = await api('/api/classes/archive', {
    method: 'PUT', cookie: admin.cookie, body: { id: 'default', archived: true }
  });
  assert.equal(archived.status, 200);
  const removed = await api('/api/classes', { method: 'DELETE', cookie: admin.cookie, body: { id: 'default' } });
  assert.equal(removed.status, 400);
  const restored = await api('/api/classes/archive', {
    method: 'PUT', cookie: admin.cookie, body: { id: 'default', archived: false }
  });
  assert.equal(restored.status, 200);
});

test('homework is isolated between classes', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const created = await (await api('/api/classes', { method: 'POST', cookie: admin.cookie, body: { name: '202428班', slug: '4a' } })).json();
  const classId = created.class.id;
  await api('/api/users', { method: 'POST', cookie: admin.cookie, body: { username: 'teacher4a', password: 'pass1234', role: 'teacher', classId, mustChangePassword: false } });

  const t4 = await login('teacher4a', 'pass1234');
  await api('/api/day', { method: 'PUT', cookie: t4.cookie, body: { date: '2026-05-01', entries: { '语文': '四班作业' } } });

  const own = await (await api('/api/state', { cookie: t4.cookie })).json();
  assert.equal(own.days['2026-05-01'].entries['语文'], '四班作业');

  const other = await (await api('/api/state', { cookie: (await login('classroom1', 'pass1234')).cookie })).json();
  assert.notEqual(other.days['2026-05-01']?.entries?.['语文'], '四班作业');
});

test('a teacher cannot write to another class via ?class= override', async () => {
  const t4 = await login('teacher4a', 'pass1234');
  await api('/api/day?class=default', { method: 'PUT', cookie: t4.cookie, body: { date: '2026-05-02', entries: { '语文': '越权写入' } } });

  const admin = await login('admin', ADMIN_PASSWORD);
  const def = await (await api('/api/state?class=default', { cookie: admin.cookie })).json();
  assert.notEqual(def.days['2026-05-02']?.entries?.['语文'], '越权写入');
});

test('teacher can change own class subjects but classroom redirects from /admin.html', async () => {
  const t4 = await login('teacher4a', 'pass1234');
  const r = await api('/api/subjects', { method: 'PUT', cookie: t4.cookie, body: { subjects: ['语文', '数学', '英语'] } });
  assert.equal(r.status, 200);

  const cr = await login('classroom1', 'pass1234');
  const res = await fetch(`${base}/admin.html`, { headers: { cookie: cr.cookie }, redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/classroom.html');
});

test('logged-in users are redirected from / to their workspace by role', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const adminRes = await fetch(`${base}/`, { headers: { cookie: admin.cookie }, redirect: 'manual' });
  assert.equal(adminRes.status, 302);
  assert.equal(adminRes.headers.get('location'), '/admin.html');

  const teacher = await login('teacher4a', 'pass1234');
  const teacherRes = await fetch(`${base}/`, { headers: { cookie: teacher.cookie }, redirect: 'manual' });
  assert.equal(teacherRes.status, 302);
  assert.equal(teacherRes.headers.get('location'), '/admin.html');

  const cr = await login('classroom1', 'pass1234');
  const crRes = await fetch(`${base}/`, { headers: { cookie: cr.cookie }, redirect: 'manual' });
  assert.equal(crRes.status, 302);
  assert.equal(crRes.headers.get('location'), '/classroom.html');
});

test('anonymous visitors are sent to login from /', async () => {
  const res = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location') || '', /\/login\.html/);
});

test('already-logged-in user is bounced off /login.html', async () => {
  const cr = await login('classroom1', 'pass1234');
  const res = await fetch(`${base}/login.html`, { headers: { cookie: cr.cookie }, redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/classroom.html');
});

test('admin overview lists each class with its teacher and classroom accounts', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const { classes } = await (await api('/api/classes', { cookie: admin.cookie })).json();
  const fourA = classes.find(c => c.slug === '4a');
  assert.equal(fourA.teacher, 'teacher4a');
  const def = classes.find(c => c.id === 'default');
  assert.ok(def.classrooms.includes('classroom1'));
});

test('GET /c/<slug> serves the viewer to logged-in users only', async () => {
  const anon = await fetch(`${base}/c/4a`, { redirect: 'manual' });
  assert.equal(anon.status, 302, 'anonymous must be redirected to login');
  assert.match(anon.headers.get('location') || '', /\/login\.html/);

  const admin = await login('admin', ADMIN_PASSWORD);
  const res = await fetch(`${base}/c/4a`, { headers: { cookie: admin.cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /id="grid"/);
});

test('/api/state?class=<slug> resolves slug to that class', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  assert.equal((await api('/api/state?class=4a')).status, 401, 'anonymous must be rejected');
  const res = await api('/api/state?class=4a', { cookie: admin.cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.class?.slug, '4a');
});

test('admin can set per-class font scale and it is clamped', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const r1 = await api('/api/classes/font-scale?class=4a', { method: 'PUT', cookie: admin.cookie, body: { fontScale: 1.4 } });
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).fontScale, 1.4);

  const r2 = await api('/api/classes/font-scale?class=4a', { method: 'PUT', cookie: admin.cookie, body: { fontScale: 10 } });
  assert.equal((await r2.json()).fontScale, 2.0);

  const state = await (await api('/api/state?class=4a', { cookie: admin.cookie })).json();
  assert.equal(state.class.fontScale, 2.0);
});

test('teacher can adjust own class font scale but not another class', async () => {
  const t4 = await login('teacher4a', 'pass1234');
  const own = await api('/api/classes/font-scale', { method: 'PUT', cookie: t4.cookie, body: { fontScale: 1.2 } });
  assert.equal(own.status, 200);
  assert.equal((await own.json()).fontScale, 1.2);

  await api('/api/classes/font-scale?class=default', { method: 'PUT', cookie: t4.cookie, body: { fontScale: 0.6 } });
  const admin = await login('admin', ADMIN_PASSWORD);
  const def = await (await api('/api/state?class=default', { cookie: admin.cookie })).json();
  assert.notEqual(def.class.fontScale, 0.6);
});

test('font scale rejects non-numeric input', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const res = await api('/api/classes/font-scale?class=4a', { method: 'PUT', cookie: admin.cookie, body: { fontScale: 'big' } });
  assert.equal(res.status, 400);
});

test('administrators can create a class with a head teacher and update the binding atomically', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const teacher = { username: 'new_head_class', password: 'teacherpass123' };
  const create = body => api('/api/classes', { method: 'POST', cookie, body });
  assert.equal((await create({ name: '202429班', teacher: { username: teacher.username } })).status, 400);
  assert.equal((await create({name:'测试班'})).status,400);
  assert.equal((await create({name:'202440班',teacher:{username:'202440',password:teacher.password}})).status,409);
  const created = await create({ name: '202429班', teacher });
  assert.equal((await create({name:'202429班',slug:'another-slug'})).status,409);
  assert.equal(created.status, 200);
  const result = await created.json();
  assert.equal(result.class.teacher, teacher.username);
  assert.ok(result.class.slug);
  assert.ok(!JSON.stringify(result).includes(teacher.password));

  const firstLogin = await login(teacher.username, teacher.password);
  assert.equal(firstLogin.body.user.mustChangePassword, true);
  const me = await (await api('/api/auth/me', { cookie: firstLogin.cookie })).json();
  assert.equal(me.user.classId, result.class.id);

  const update = body => api('/api/classes', {
    method: 'PUT', cookie, body: { id: result.class.id, name: '202430班', slug: 'updated-class', ...body }
  });
  assert.equal((await update({ teacher: { username: 'admin', password: 'different-password' } })).status, 409);
  assert.equal((await update({ slug: 'updated-class', teacher: { username: teacher.username, password: 'reset-password' } })).status, 200);
  assert.equal((await api('/api/state', { cookie: firstLogin.cookie })).status, 401);
  const updatedLogin = await login(teacher.username, 'reset-password');
  assert.equal(updatedLogin.body.user.mustChangePassword, true);

  assert.equal((await update({ teacher: { username: 'replacement_head', password: 'replacement-pass' } })).status, 200);
  assert.equal((await api('/api/state', { cookie: updatedLogin.cookie })).status, 401);
  const list = await (await api('/api/classes', { cookie })).json();
  assert.equal(list.classes.find(cls => cls.id === result.class.id).teacher, 'replacement_head');
  assert.equal((await create({ name: '202431班', teacher: { username: 'replacement_head' } })).status, 409);
  const after = await (await api('/api/classes', { cookie })).json();
  assert.equal(after.classes.length, list.classes.length);
});

test('board colors are admin-only, class-scoped and pushed with live tomorrow counts', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const created = await api('/api/classes', { method: 'POST', cookie, body: { name: '202432班', slug: 'palette-test' } });
  const id = (await created.json()).class.id;
  const set = (boardTheme, auth = cookie, target = id) => api('/api/classes/board-theme?class=' + target, {
    method: 'PUT', cookie: auth, body: { boardTheme }
  });
  assert.equal((await set('ocean', (await login('classroom1', 'pass1234')).cookie)).status, 403);
  assert.equal((await set('rose', (await login('teacher4a', 'pass1234')).cookie)).status, 403);
  assert.equal((await set('unknown')).status, 400);
  assert.equal((await set('rose', cookie, 'invalid-class')).status, 404);
  const events = sseReader(await api('/api/events?class=' + id, { cookie }));
  try {
    const { state } = await events.next();
    assert.equal(state.class.boardTheme, 'sage');
    assert.equal((await set('daily')).status, 200);
    assert.equal((await events.next()).class.boardTheme, 'daily');
    const dueDate = new Date(Date.parse(state.today) + 86400000).toISOString().slice(0, 10);
    const date = new Date(Date.parse(state.today) - 86400000).toISOString().slice(0, 10);
    const saved = await api('/api/day?class=' + id, { method: 'PUT', cookie, body: {
      date, items: [{ subject: '语文', content: '默写', dueDate }, { subject: '数学', content: '复习' }]
    } });
    assert.equal(saved.status, 200);
    assert.deepEqual((await events.next()).tomorrow.counts, { '语文': 1 });
    const current = await (await api('/api/state?class=' + id, { cookie })).json();
    assert.equal(current.class.boardTheme, 'daily');
    assert.deepEqual(current.tomorrow.counts, { '语文': 1 });
    assert.equal((await (await api('/api/state?class=default', { cookie })).json()).class.boardTheme, 'sage');
  } finally {
    await events.cancel();
  }
});

test('empty homework skips both channels before accessing a robot', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const created = await api('/api/classes', { method: 'POST', cookie, body: { name: '202433班', slug: 'empty-push-class' } });
  const { class: cls } = await created.json();
  for (const channel of ['qq', 'wecom']) {
    const path = '/api/' + channel + '/send-text?class=' + cls.id;
    const skipped = await api(path, { method: 'POST', cookie, body: {} });
    assert.equal(skipped.status, 200);
    assert.deepEqual(await skipped.json(), { ok: true, skipped: true, sent: 0 });
    const notice = await api(path, { method: 'POST', cookie, body: { content: '临时通知' } });
    assert.equal(notice.status, 400, 'custom notices still require a configured robot');
    assert.equal(Object.hasOwn(await notice.json(), 'skipped'), false);
  }
});

test('history reminders link once, respect class and locks, and never create a second deadline',async()=>{
  const {cookie}=await login('admin',ADMIN_PASSWORD);
  const teacher=await login('push_head','push-head-pass');
  const cls=(await (await api('/api/auth/me',{cookie:teacher.cookie})).json()).user.classId;
  const today=todayKey();
  const offset=n=>new Date(Date.parse(today)+n*86400000).toISOString().slice(0,10);
  const date=offset(-4), dueDate=offset(2), subject='语文';
  const query='?class='+cls;
  const get=async path=>(await api('/api/'+path+query,{cookie})).json();
  const {epoch}=await get('state');
  const put=(path,body)=>api('/api/'+path+query,{cookie,method:'PUT',body});
  const save=items=>put('day',{date,items});
  const original={subject,content:'阅读第九章',dueDate};
  const {items:[item]}=await (await save([original])).json();
  const change=(visible,overrides={},auth=teacher.cookie)=>api('/api/reminders'+query,{
    method:'PUT',cookie:auth,body:{date:today,epoch,subject,id:item.id,visible,...overrides}});
  const choices=await (await api('/api/reminders'+query+'&subject=语文&assigned='+date,{cookie})).json();
  assert.equal(choices.choices[0].id,item.id);
  assert.equal((await change(true,{},(await login('classroom1','pass1234')).cookie)).status,403);
  assert.equal((await change(true,{date})).status,409);
  assert.equal((await change(true,{subject:'数学'})).status,409);
  assert.equal((await change(true)).status,200);
  assert.equal((await (await change(true)).json()).items.length,1);
  assert.equal((await get('day')).items.length,0);
  const due=async()=>(await (await api('/api/due-items'+query+'&date='+dueDate,{cookie})).json()).items;
  assert.deepEqual((await due()).map(i=>i.id),[item.id]);
  assert.equal((await (await api('/api/dashboard',{cookie})).json()).classes.find(c=>c.id===cls).filled,1);
  const preview=await get('deliveries');
  assert.match(preview.qqPreview,/①阅读第九章（\d+月\d+日上交）/);
  assert.match(preview.preview,/①阅读第九章/);
  const lock=action=>put('subject-locks',{date:today,subject,action,pin:'547921'});
  assert.equal((await lock('configure')).status,200);
  assert.equal((await lock('lock')).status,200);
  assert.equal((await change(false)).status,423);
  assert.equal((await lock('unlock')).status,200);
  await save([{...item,content:'阅读第十章'}]);
  assert.equal((await get('reminders')).items[0].content,'阅读第十章');
  assert.equal((await change(false)).status,200);
  assert.equal((await due()).length,1);
  assert.equal((await get('reminders')).items.length,0);
  await change(true);
  await save([]);
  assert.equal((await get('reminders')).items.length,0);
  assert.equal((await due()).length,0);
});

test('subject PIN locks protect text, due dates and subject visibility until unlocked', async () => {
  const admin = await login('admin', ADMIN_PASSWORD);
  const classroom = await login('classroom1', 'pass1234');
  const date = todayKey();
  const lock = (action, subject, pin, cookie = classroom.cookie) => api('/api/subject-locks', {
    method: 'PUT', cookie, body: { action, subject, pin, date }
  });
  assert.equal((await lock('lock', '语文')).status, 409);
  assert.equal((await lock('configure', '语文', '392748')).status, 403);
  assert.equal((await lock('configure', '语文', '392748', admin.cookie)).status, 200);
  assert.equal((await lock('configure', '数学', '392748', admin.cookie)).status, 409);
  assert.equal((await lock('configure', '数学', '195827', admin.cookie)).status, 200);
  const write = (body, cookie = classroom.cookie) => api('/api/day', { method: 'PUT', cookie, body: { date, ...body } });
  const initial = await write({ items: [{ subject: '语文', content: '背诵古诗' }, { subject: '数学', content: '练习一' }] });
  assert.equal(initial.status, 200);
  assert.equal((await lock('lock', '语文')).status, 200);
  const state = await (await api('/api/state', { cookie: classroom.cookie })).json();
  assert.deepEqual(state.subjectLocks.locked, ['语文']);
  assert.doesNotMatch(JSON.stringify(state.subjectLocks), /pinHash|392748/);
  assert.equal((await write({ entries: { '数学': '练习二' } })).status, 423);
  assert.equal((await write({ entries: { '数学': '练习二' } }, admin.cookie)).status, 423);
  const { items } = await initial.json();
  const later = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  assert.equal((await write({ items: items.map(item => item.subject === '语文' ? { ...item, dueDate: later } : item) })).status, 423);
  assert.equal((await write({ items: items.map(item => item.subject === '数学' ? { ...item, content: '练习二' } : item) })).status, 200);
  assert.equal((await api('/api/subjects', { method: 'PUT', cookie: admin.cookie, body: { subjects: ['数学'] } })).status, 423);
  assert.equal((await lock('unlock', '语文')).status, 400);
  assert.equal((await lock('unlock', '语文', '195827')).status, 403);
  assert.equal((await lock('unlock', '语文', '67329104', admin.cookie)).status, 200);
  assert.equal((await write({ entries: { '数学': '练习二' } })).status, 200);
});

test('head teachers can set and reset PINs only in their own class', async () => {
  const { cookie } = await login('teacher4a', 'pass1234');
  const { user } = await (await api('/api/auth/me', { cookie })).json();
  const configure = (id, pin) => api('/api/subject-locks?class=' + id, {
    method: 'PUT', cookie, body: { action: 'configure', subject: '语文', pin }
  });
  assert.equal((await configure('default', '823941')).status, 403);
  assert.equal((await configure(user.classId, '823941')).status, 200);
  assert.equal((await configure(user.classId, '752401')).status, 200);
  const change = (action, pin) => api('/api/subject-locks', {
    method: 'PUT', cookie, body: { action, subject: '语文', date: todayKey(), pin }
  });
  assert.equal((await change('lock')).status, 200);
  assert.equal((await change('unlock', '823941')).status, 403);
  assert.equal((await change('unlock', '752401')).status, 200);
  const common=(id,pin)=>api('/api/subject-locks?class='+id,{method:'PUT',cookie,body:{action:'configureClass',pin}});
  assert.equal((await common('default','732189')).status,403);
  assert.equal((await common(user.classId,'752401')).status,409);
  assert.equal((await common(user.classId,'732189')).status,200);
  assert.equal((await configure(user.classId,'732189')).status,409);
  assert.equal((await change('lock')).status,200);
  assert.equal((await change('unlock','732189')).status,200);
});

test('head teachers manage a shared entry account only in their own class', async () => {
  const head = await login('teacher4a', 'pass1234');
  const me = await (await api('/api/auth/me', { cookie: head.cookie })).json();
  const classId = me.user.classId;
  const payload = { username: '202428', password: 'entry1234', role: 'classroom' };
  const create = body => api('/api/users', { method: 'POST', cookie: head.cookie, body });
  assert.equal((await create({ ...payload, role: 'admin' })).status, 403);
  assert.equal((await create({ ...payload, role: 'subject_teacher' })).status, 400);
  assert.equal((await create({ ...payload, classId: 'default' })).status, 403);
  assert.equal((await login(payload.username,'')).status,401);
  const pending=await (await api('/api/users?class='+classId,{cookie:head.cookie})).json();
  assert.ok(pending.users.some(u=>u.username===payload.username && u.needsPassword));
  assert.equal((await api('/api/users/password',{method:'PUT',cookie:head.cookie,body:payload})).status,200);
  assert.equal((await create({ ...payload, username: 'second_entry4a' })).status, 409);
  assert.equal((await api('/api/users?class=default', { cookie: head.cookie })).status, 403);
  const accounts = await (await api('/api/users?class=' + classId, { cookie: head.cookie })).json();
  assert.deepEqual(accounts.users.map(user => user.role).sort(), ['classroom', 'teacher']);
  const admin = await login('admin', ADMIN_PASSWORD);
  const administrators = await (await api('/api/users?scope=admins', { cookie: admin.cookie })).json();
  assert.ok(administrators.users.every(account => account.role === 'admin'));

  const { cookie } = await login(payload.username, payload.password);
  assert.equal((await fetch(base, { headers: { cookie }, redirect: 'manual' })).headers.get('location'), '/classroom.html');
  const body = { date: '2020-12-03', entries: { '语文': '本班历史作业' } };
  assert.equal((await api('/api/day', { method: 'PUT', cookie, body })).status, 403);
  assert.equal((await api('/api/qq/schedule', { cookie })).status, 403);
  assert.equal((await api('/api/subject-locks',{method:'PUT',cookie,body:{action:'configureClass',pin:'222333'}})).status,403);
  assert.equal((await api('/api/users', { cookie })).status, 401);
  const reset = username => api('/api/users/password', {
    method: 'PUT', cookie: head.cookie, body: { username, password: 'new-entry-pass' }
  });
  assert.equal((await reset('classroom1')).status, 401);
  assert.equal((await reset(payload.username)).status, 200);
  assert.equal((await api('/api/day', { cookie })).status, 401);
  const renewed = await login(payload.username, 'new-entry-pass');
  assert.equal(renewed.status, 200);
  assert.equal(renewed.body.user.mustChangePassword, false);
  const remove = username => api('/api/users', { method: 'DELETE', cookie: head.cookie, body: { username } });
  assert.equal((await remove('classroom1')).status, 403);
  assert.equal((await remove(payload.username)).status, 200);
});

test('class overview, delivery preview and hidden homework stay scoped and consistent', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const teacher = (await login('teacher4a', 'pass1234')).cookie;
  const classroom = (await login('classroom1', 'pass1234')).cookie;
  for (const other of [teacher, classroom]) {
    assert.equal((await api('/api/dashboard', { cookie: other })).status, 403);
  }
  assert.equal((await api('/api/deliveries', { cookie: classroom })).status, 403);
  assert.equal((await api('/api/state?class=unknown-4', { cookie })).status, 404);
  const created = await api('/api/classes', { method: 'POST', cookie, body: { name: '202434班', slug: 'verify4' } });
  const { class: cls } = await created.json();
  const query = '?class=' + cls.id;
  const get = async route => (await api('/api/' + route + query, { cookie })).json();
  const put = (route, body) => api('/api/' + route + query, { method: 'PUT', cookie, body });
  const send = body => api('/api/wecom/send-text' + query, { method: 'POST', cookie, body });
  const row = async () => (await get('dashboard')).classes.find(c => c.id === cls.id);
  const { today } = await get('state');
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const write = (date, items) => put('day', { date, items });
  const math = { subject: '数学', content: '计算题' };
  const chinese = { subject: '语文', content: '古诗背诵' };
  const original = await (await write(yesterday, [{ ...chinese, dueDate: today }])).json();
  assert.equal((await write(today, [chinese, math])).status, 200);
  assert.equal((await row()).filled, 2);
  assert.equal((await row()).due, 1);
  const { preview } = await get('deliveries');
  assert.match(preview, /古诗背诵/);
  assert.equal((await put('subjects', { subjects: ['数学'] })).status, 200);
  assert.equal((await write(yesterday, [math])).status, 200);
  assert.equal((await write(today, [math])).status, 200);
  assert.equal((await row()).filled, 1);
  assert.equal((await row()).due, 0);
  assert.equal((await get('due-items')).items.length, 0);
  assert.doesNotMatch((await get('deliveries')).preview, /古诗背诵/);
  assert.equal((await send({ date: today, preview })).status, 409);
  assert.equal((await get('deliveries')).history.length, 0);
  assert.equal((await send({})).status, 400);
  const delivery = await get('deliveries');
  assert.equal(delivery.history[0].ok, false);
  assert.equal(delivery.history[0].channel, 'wecom');
  assert.doesNotMatch(JSON.stringify(delivery.schedules), /webhook|appSecret|groupOpenid/i);
  assert.equal((await row()).delivery, 'failed');
  const clear=async (failureId,auth=cookie)=>api('/api/dashboard/clear',{method:'POST',cookie:auth,
    body:{confirm:true,alerts:[{id:cls.id,failureId}]}});
  const first=(await row()).failureId;
  assert.equal((await clear(first,teacher)).status,403);
  assert.equal((await clear(first)).status,200);
  assert.equal((await row()).delivery,'acknowledged');
  assert.deepEqual((await get('deliveries')).history,delivery.history);
  assert.equal((await send({})).status,400);
  assert.equal((await clear(first)).status,409);
  assert.equal((await row()).delivery,'failed');
  const pinned = await (await api('/api/deliveries' + query, { cookie: teacher })).json();
  assert.deepEqual(pinned, await (await api('/api/deliveries', { cookie: teacher })).json());
  assert.equal((await put('subjects', { subjects: ['数学', '语文'] })).status, 200);
  assert.equal((await get('due-items')).items[0].id, original.items[0].id);
  assert.equal((await row()).due, 1);
  assert.match((await get('deliveries')).preview, /古诗背诵/);
  assert.equal((await api('/api/classes/archive', { method: 'PUT', cookie, body: { id: cls.id, archived: true } })).status, 200);
  assert.equal(await row(), undefined);
});

test('backups require admin role, valid schedule and password-confirmed file downloads', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const teacher = (await login('teacher4a', 'pass1234')).cookie;
  for (const method of ['GET', 'POST', 'PUT']) {
    assert.equal((await api('/api/backups', { method, cookie: teacher })).status, 403);
  }
  const list = async () => (await api('/api/backups', { cookie })).json();
  const configure = (enabled, time) => api('/api/backups', { method: 'PUT', cookie, body: { enabled, time } });
  assert.equal((await list()).settings.enabled, false);
  assert.equal((await configure(true, '24:01')).status, 400);
  assert.equal((await configure(true, '23:55')).status, 200);
  assert.deepEqual((await list()).settings, { enabled: true, time: '23:55', lastDate: null });
  assert.equal((await configure(false, '02:00')).status, 200);
  if (worker) {
    // Force the logical snapshot across several storage chunks.
    const items = Array.from({ length: 120 }, (_, i) => ({ subject: '数学', content: i + '练'.repeat(900) }));
    const large = await api('/api/day', { method: 'PUT', cookie, body: { date: '2021-04-17', items } });
    assert.equal(large.status, 200);
  }
  const { name } = await (await api('/api/backups', { method: 'POST', cookie })).json();
  const { files } = await list();
  assert.ok(files.some(f => f.name === name && f.size > 0 && !f.automatic));
  const download = (file, password, auth = cookie) => api('/api/backups/download', {
    method: 'POST', cookie: auth, body: { name: file, password }
  });
  assert.equal((await download(name, ADMIN_PASSWORD, teacher)).status, 403);
  assert.equal((await download(name, 'wrong')).status, 403);
  assert.equal((await download('../homework.db', ADMIN_PASSWORD)).status, 404);
  const file = await download(name, ADMIN_PASSWORD);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('cache-control'), 'no-store');
  const bytes = Buffer.from(await file.arrayBuffer());
  if (worker) {
    assert.ok(bytes.length > 512 * 1024);
    const snapshot = JSON.parse(bytes);
    assert.equal(snapshot.format, 'homeworkhub-snapshot-v1');
    assert.equal(snapshot.tables.sessions, undefined);
    const source = path.join(dataDir, 'backup.json');
    const target = path.join(dataDir, 'offline.db');
    await writeFile(source, bytes);
    const convert = () => execFileSync(process.execPath, ['scripts/snapshot-to-db.mjs', source, target], { stdio: 'pipe' });
    convert();
    assert.throws(convert, /EEXIST/);
    const db = new Database(target, { readonly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) FROM homework_items WHERE assigned_date='2021-04-17'").pluck().get(), 120);
      assert.ok(db.prepare('SELECT count(*) FROM subject_pins').pluck().get() > 0);
      assert.equal(db.prepare('SELECT count(*) FROM sessions').pluck().get(), 0);
      assert.equal(db.prepare('SELECT count(*) FROM classes WHERE wecom_enabled OR qq_enabled').pluck().get(), 0);
    } finally { db.close(); }
  } else {
    assert.equal(bytes.subarray(0, 15).toString(), 'SQLite format 3');
  }
  const audit = await (await api('/api/audit?scope=all', { cookie })).json();
  assert.ok(audit.audit.some(row => row.action === 'backup.download' && row.target === name));
});

if (worker) test('Workers cron creates one daily snapshot across duplicate ticks', async () => {
  const { cookie } = await login('admin', ADMIN_PASSWORD);
  const body = { enabled: true, time: '00:00' };
  assert.equal((await api('/api/backups', { method: 'PUT', cookie, body })).status, 200);
  for (let i = 0; i < 2; i++) {
    const tick = await api('/cdn-cgi/handler/scheduled?cron=*+*+*+*+*');
    assert.equal(tick.status, 200);
    await tick.text();
  }
  const { files, settings } = await (await api('/api/backups', { cookie })).json();
  assert.equal(settings.lastDate, todayKey());
  assert.equal(files.filter(f => f.automatic).length, 1);
});

test('web font ships with its OFL notice on both runtimes', async () => {
  const license = await api('/fonts/LICENSE-LXGW.txt');
  assert.equal(license.status, 200);
  assert.match(await license.text(), /Copyright 2021-2026 LXGW/);
  assert.equal((await api('/fonts/NotoSansSC-Regular.woff2')).status, 404);
});

test('merged deadlines follow stable item IDs, and deadline edits conflict with deletion',async () => {
  const { cookie }=await login('admin',ADMIN_PASSWORD);
  const date='2025-06-16', subject='数学';
  const save = body=>api('/api/day',{method:'PUT',cookie,body:{date,...body}});
  const base=await (await save({items:[{subject,content:'第一题'}]})).json();
  const edit={revision:base.updatedAt,baseEntries:base.entries,baseItems:base.items};
  const dated={...base.items[0],dueDate:'2025-06-18'};
  assert.equal((await save({...edit,items:[{subject,content:'新增'},...base.items]})).status,200);
  const result=await (await save({...edit,items:[dated]})).json();
  assert.equal(result.items[1].id,dated.id);
  assert.equal(result.items[1].dueDate,dated.dueDate);
  assert.equal((await save({...edit,items:[]})).status,409);
});
