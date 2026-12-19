import { workerPasswords } from './password.mjs';
import { DurableObject } from 'cloudflare:workers';
import { version } from '../package.json';
import { createApp, defaultSubjects } from '../lib/app.mjs';
import { createStore } from '../lib/store.mjs';
import { durableDatabase } from './database.mjs';
import { dispatch, assetHandler } from './http.mjs';
import { workerBackups } from './backups.mjs';

export class School extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const started = Date.now();
    const store = createStore(durableDatabase(ctx.storage), defaultSubjects, { reconcile: false });
    if (!store.getUser('admin') && !/^.{8,128}$/u.test(env.ADMIN_PASSWORD?.trim() || '')) return;
    this.app = createApp({
      passwords: workerPasswords, store, backups: workerBackups(ctx.storage),
      env: { ...env, APP_VERSION: version, TRUST_PROXY: '0', COOKIE_SECURE: '1' },
      serveAsset: assetHandler(env.ASSETS),
      uptime: () => (Date.now() - started) / 1000
    });
  }
  fetch(request) {
    if (!this.app) return new Response('请先设置 ADMIN_PASSWORD 密钥（8–128 个字符）。', { status: 503 });
    return dispatch(request, this.app.handle);
  }
  async tick(time) {
    if (!this.app) return;
    if (new Date(time).getUTCMinutes() === 0) this.app.gcSessions();
    await this.app.runScheduledSendTick();
    await this.app.runDailyBackup();
  }
}

function school(env) {
  return env.SCHOOL.getByName('default');
}
export default {
  fetch(request, env) { return school(env).fetch(request); },
  async scheduled(event, env) { await school(env).tick(event.scheduledTime); }
};
