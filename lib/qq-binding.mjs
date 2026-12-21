import crypto from 'node:crypto';
import { isValidQqGroupOpenid, qqCredentials } from './push.mjs';

// QQ uses a 32-byte Ed25519 seed made by repeating the AppSecret bytes.
function signingKey(secret) {
  const bytes = Buffer.from(secret);
  const seed = Buffer.alloc(32).fill(bytes);
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  return crypto.createPrivateKey({ key: Buffer.concat([prefix, seed]), format: 'der', type: 'pkcs8' });
}

function fresh(ts) {
  return /^\d{10}$/.test(ts) && Math.abs(Date.now() - Number(ts) * 1000) <= 300_000;
}

function authentic(headers, raw, secret) {
  const ts = headers['x-signature-timestamp'];
  const signature = headers['x-signature-ed25519'];
  if (!fresh(ts) || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  const key = crypto.createPublicKey(signingKey(secret));
  return crypto.verify(null, Buffer.concat([Buffer.from(ts), raw]), key, Buffer.from(signature, 'hex'));
}

export function createQqBindings(store, userForToken, recordAudit) {
  // One short-lived attempt per class. A restart cancels pending attempts only.
  const attempts = new Map();
  function prune() {
    for (const [id, attempt] of attempts) {
      if (attempt.expiresAt <= Date.now()) attempts.delete(id);
    }
  }
  function start(user, token, body) {
    prune();
    const previous = store.getQqSchedule(user.classId);
    const appId = String(body.appId ?? previous.appId).trim();
    const appSecret = String(body.appSecret ?? (appId === previous.appId ? previous.appSecret : '')).trim();
    const bot = qqCredentials({ appId, appSecret });
    if (!bot || !/^\d{1,32}$/.test(bot.appId) || appSecret.length > 512 ||
        Boolean(appId) !== Boolean(appSecret)) return null;
    const code = crypto.randomBytes(5).toString('hex').toUpperCase();
    const id = crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now() + 600_000;
    attempts.set(user.classId, { id, code, expiresAt, token, bot, appId, appSecret });
    return { id, code, expiresAt };
  }

  function webhook(headers, raw) {
    prune();
    const appId = headers['x-bot-appid'];
    if (!/^\d{1,32}$/.test(appId)) return null;
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return null; }
    const data = event?.d;
    const pending = [...attempts.values()].filter(item => item.bot?.appId === appId);
    if (event?.op === 13) {
      // Limit validation challenges to QQ token syntax, never arbitrary message bodies.
      if (!fresh(data?.event_ts) || typeof data.plain_token !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(data.plain_token)) return null;
      const bot = pending.at(-1)?.bot || store.listClasses().filter(c => !c.archived)
        .map(c => qqCredentials(c.qq)).find(b => b?.appId === appId);
      if (!bot) return null;
      const signature = crypto.sign(null, Buffer.from(data.event_ts + data.plain_token), signingKey(bot.clientSecret));
      return { plain_token: data.plain_token, signature: signature.toString('hex') };
    }
    const ack = { op: 12, d: 0 };
    if (event?.op !== 0 || event.t !== 'GROUP_AT_MESSAGE_CREATE' || typeof data?.content !== 'string') return ack;
    const code = /^(?:<@!?\d+>\s*)?\/?绑定\s*([a-f0-9]{10})$/i.exec(data.content.trim())?.[1]?.toUpperCase();
    const attempt = pending.find(item => item.code === code);
    if (!attempt) return ack;
    if (typeof data.group_openid !== 'string' || !isValidQqGroupOpenid(data.group_openid) ||
        !authentic(headers, raw, attempt.bot.clientSecret)) return null;
    const user = userForToken(attempt.token);
    if (user?.role !== 'teacher' || user.mustChangePassword || attempts.get(user.classId) !== attempt ||
        store.getClass(user.classId)?.archived !== false) return null;
    const current = store.getQqSchedule(user.classId);
    store.setQqSchedule(user.classId, { ...current, appId: attempt.appId, appSecret: attempt.appSecret,
      groupOpenid: data.group_openid });
    attempts.set(user.classId, { id: attempt.id, bound: true, expiresAt: Date.now() + 600_000 });
    recordAudit(user, 'qq.bind', { classId: user.classId });
    return ack;
  }
  return {
    start, webhook, prune,
    get(classId) { prune(); return attempts.get(classId); },
    cancel(classId) { attempts.delete(classId); },
    clear() { attempts.clear(); }
  };
}
