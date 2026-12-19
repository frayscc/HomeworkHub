import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('generated administrator credentials stay out of logs and expire on password change', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'homework-bootstrap-'));
  const file = path.join(dir, 'initial-admin-password.txt');
  const port = 5200 + Math.floor(Math.random() * 800);
  const origin = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, COOKIE_SECURE: '0', ADMIN_PASSWORD: '' }
  });
  let output = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (server.exitCode === null) {
      const stopped = once(server, 'exit');
      server.kill('SIGTERM');
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100 && !output.includes('Login page:'); i++) {
    assert.equal(server.exitCode, null);
    await delay(50);
  }
  const password = (await readFile(file, 'utf8')).trim();
  assert.ok(password.length >= 16);
  assert.ok(!output.includes(password));
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  const login = () => fetch(origin + '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ username: 'admin', password })
  });
  const response = await login();
  assert.equal((await response.json()).user.mustChangePassword, true);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const changed = await fetch(origin + '/api/users/password', {
    method: 'PUT', headers: { 'content-type': 'application/json', cookie, origin },
    body: JSON.stringify({ currentPassword: password, password: 'test-only-password' })
  });
  assert.equal(changed.status, 200);
  await assert.rejects(stat(file), { code: 'ENOENT' });
  assert.equal((await login()).status, 401);
  assert.ok(!output.includes(password));
});
