import { workerPasswords } from './password.mjs';
import { DurableObject } from 'cloudflare:workers';
import { version } from '../package.json';
import { createApp, defaultSubjects } from '../lib/app.mjs';
import {createVault} from '../lib/qq-vault.mjs';
import { createStore } from '../lib/store.mjs';
import { durableDatabase } from './database.mjs';
import { dispatch, assetHandler } from './http.mjs';
import { workerBackups } from './backups.mjs';

export class School extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const started = Date.now();
    let vaultKey=env.QQ_VAULT_KEY;
    if (!vaultKey) {
      // Private instance key, excluded from portable SQL snapshots.
      const sql=ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS instance_keys (name TEXT PRIMARY KEY, value TEXT NOT NULL)');
      vaultKey=sql.exec("SELECT value FROM instance_keys WHERE name='qq'").toArray()[0]?.value;
      if (!vaultKey) {
        vaultKey=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
        sql.exec("INSERT INTO instance_keys VALUES ('qq',?)",vaultKey);
      }
    }
    const store = createStore(durableDatabase(ctx.storage), defaultSubjects, { reconcile:false,vault:createVault(vaultKey) });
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
