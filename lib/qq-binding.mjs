import crypto from 'node:crypto';
import { isValidQqGroupOpenid, qqCredentials } from './push.mjs';
import { createQqGateway } from './qq-gateway.mjs';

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

function bindingCode(data) {
  if (typeof data?.content !== 'string' || typeof data.group_openid !== 'string' ||
      !isValidQqGroupOpenid(data.group_openid)) return null;
  return /^(?:<@!?\d+>\s*)?\/?绑定\s*([a-f0-9]{12})$/i.exec(data.content.trim())?.[1]?.toUpperCase();
}

export function createQqBindings(store, userForToken, recordAudit, subscribe = createQqGateway(), services = {}) {
  const {credentials = qqCredentials, checkPermission, deliver, change} = services;
  const attempts = new Map();
  function cancel(classId) {
    const attempt = attempts.get(classId);
    attempts.delete(classId);
    clearTimeout(attempt?.timer);
    attempt?.unsubscribe?.();
  }
  function prune() {
    for (const [id, attempt] of attempts) if (attempt.expiresAt <= Date.now()) cancel(id);
  }
  const allowed=services.allowed || ((u,key)=>u?.classId===key);
  function valid(a) {
    const user = userForToken(a.token);
    return attempts.get(a.classId) === a && a.expiresAt > Date.now() && user?.role === 'teacher' &&
      !user.mustChangePassword && allowed(user,a.classId) &&
      (!a.settings.botId || credentials(a.settings)?.clientSecret===a.bot.clientSecret) && store.getClass(a.classId)?.archived === false;
  }
  function taken(a, group) {
    return store.listClasses().some(c => c.id !== a.classId && c.qq.groupOpenid === group &&
      credentials(c.qq)?.appId === a.bot.appId);
  }
  function fail(a,error) {
    if (attempts.get(a.classId) !== a) return;
    cancel(a.classId);
    attempts.set(a.classId,{id:a.id,token:a.token,error,expiresAt:a.expiresAt});
  }
  function start(user,token,body,selected) {
    prune();
    const mode = body.mode ?? 'websocket';
    const {classId} = user;
    const previous = store.getQqSchedule(classId);
    const settings=selected || previous;
    const bot = credentials(settings);
    if (!bot || !['websocket','webhook'].includes(mode) || (previous.groupOpenid && body.replace !== true)) return null;
    cancel(classId);
    const code = crypto.randomBytes(6).toString('hex').toUpperCase();
    const id = crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now()+600_000;
    const a = {id,classId,settings,previousBot:previous.botId,code,expiresAt,token,bot,mode,ready:mode==='webhook',stage:'waiting',previous:previous.groupOpenid};
    attempts.set(classId,a);
    a.timer = setTimeout(()=>{ if (attempts.get(classId) === a) cancel(classId); },600_000);
    a.timer.unref?.();
    if (mode === 'websocket') {
      a.unsubscribe = subscribe(bot,{
        ready() { a.ready = true; delete a.reconnecting; },
        reconnecting(n) {
          if (!a.code) {a.unsubscribe?.();return;}
          a.ready=false;
          a.reconnecting=n;
        },
        mention(data) { if (a.code && bindingCode(data) === a.code) identify(a,data); },
        change(event) { handleChange(bot,event); },
        fail(error) { fail(a,error); }
      });
    }
    return {id,code,expiresAt,mode,ready:a.ready};
  }
  function identify(a,data) {
    if (!valid(a) || !a.ready || !a.code || data.author?.bot) return false;
    delete a.code;
    if (taken(a,data.group_openid)) {
      fail(a,'该群已绑定其他班级，请联系管理员核实。');
      return false;
    }
    a.group = data.group_openid;
    a.author = {member_openid:data.author?.member_openid,member_role:data.author?.member_role};
    a.stage = 'identified';
    recordAudit(userForToken(a.token),'qq.identified',{classId:a.classId});
    return true;
  }
  function handleChange(bot,event) {
    const group = event.d?.group_openid;
    if (!group || !isValidQqGroupOpenid(group)) return;
    for (const c of store.listClasses()) {
      if (c.qq.groupOpenid === group && credentials(c.qq)?.appId === bot.appId) change?.(c.id,event);
    }
    for (const a of attempts.values()) {
      if (a.bot?.appId !== bot.appId || a.group !== group) continue;
      if (event.t === 'GROUP_DEL_ROBOT') fail(a,'机器人已退群，请重新邀请。');
      else if (event.d.allow_proactive_msg === false) fail(a,'主动消息权限已关闭，请群主授权后重试。');
    }
  }
  function webhook(headers,raw) {
    prune();
    const appId = headers['x-bot-appid'];
    if (!/^\d{1,32}$/.test(appId)) return null;
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { return null; }
    const data = event?.d;
    const pending = [...attempts.values()].filter(a=>a.mode==='webhook' && a.bot.appId===appId);
    const bots = () => [...pending.map(a=>a.bot), ...store.listClasses().filter(c=>!c.archived)
      .map(c=>credentials(c.qq)).filter(b=>b?.appId===appId)];
    if (event?.op === 13) {
      if (!fresh(data?.event_ts) || typeof data.plain_token !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(data.plain_token)) return null;
      const bot = bots()[0];
      if (!bot) return null;
      const signature = crypto.sign(null,Buffer.from(data.event_ts+data.plain_token),signingKey(bot.clientSecret));
      return {plain_token:data.plain_token,signature:signature.toString('hex')};
    }
    const ack = {op:12,d:0};
    if (event?.op !== 0) return ack;
    if (['GROUP_DEL_ROBOT','GROUP_BOT_PROACTIVE_MSG_CHANGE'].includes(event.t)) {
      const bot = bots().find(b=>authentic(headers,raw,b.clientSecret));
      if (!bot) return null;
      handleChange(bot,event);
      return ack;
    }
    if (event.t !== 'GROUP_AT_MESSAGE_CREATE') return ack;
    const code = bindingCode(data);
    const attempt = code && pending.find(a=>a.code===code);
    if (!attempt) return ack;
    if (!authentic(headers,raw,attempt.bot.clientSecret)) return null;
    identify(attempt,data);
    return ack;
  }
  function status(a) {
    return { ready:a.ready,reconnecting:a.reconnecting,stage:a.stage,groupName:a.groupName,role:a.role,permission:a.permission,
      error:a.error,problem:a.problem };
  }
  async function check(a) {
    if (!valid(a) || !['identified','denied','error'].includes(a.stage)) return false;
    a.stage = 'checking';
    delete a.problem;
    const checked = await checkPermission(a.bot,a.group,a.author);
    if (!valid(a)) return false;
    a.groupName = checked.groupName;
    a.role = checked.role;
    a.permission = checked.permission;
    if (checked.error) {
      a.stage = checked.status;
      a.problem = checked.error;
      return true;
    }
    a.stage = 'checked';
    return true;
  }
  async function test(a) {
    if (!valid(a) || a.stage !== 'checked') return false;
    if (taken(a,a.group)) { fail(a,'该群已绑定其他班级。'); return false; }
    a.stage = 'sending';
    const pin = crypto.randomInt(100000,1000000).toString();
    const result = await deliver({...a.settings,groupOpenid:a.group,stillValid:()=>valid(a) && !taken(a,a.group)},
      'HomeworkHub 班级群绑定测试\n验证码：'+pin+'\n请班主任核对目标群后，在作业系统中填写。请勿转发。');
    if (!valid(a)) return false;
    recordAudit(userForToken(a.token),'qq.bind_test',{classId:a.classId,details:{ok:result.ok,error:result.error}});
    if (!result.ok) {
      a.stage = result.bindingStatus || 'error';
      a.problem = result.error;
      return true;
    }
    a.pin = pin;
    a.tries = 0;
    a.stage = 'confirm';
    return true;
  }
  function confirm(a,pin,req) {
    if (!valid(a) || a.stage !== 'confirm' || !a.pin) return '请先发送测试消息。';
    if (typeof pin !== 'string' || pin !== a.pin) {
      recordAudit(userForToken(a.token),'qq.verify_failed',{classId:a.classId},req);
      if (++a.tries >= 5) {
        fail(a,'验证码错误次数过多，请重新绑定。');
        return '验证码错误次数过多，请重新绑定。';
      }
      return '验证码不正确，请核对目标群内的测试消息。';
    }
    const current = store.getQqSchedule(a.classId);
    if (taken(a,a.group) || current.groupOpenid !== a.previous || current.botId!==a.previousBot) {
      fail(a,'绑定关系已变化，请重新核实。');
      return '绑定关系已变化，请重新核实。';
    }
    const name = a.groupName || '';
    store.saveQqBinding(a.classId,{...current,groupOpenid:a.group},{
      botId:a.settings.botId,boundApp:a.bot.appId,revision:crypto.randomUUID(),status:'bound',mode:a.mode,groupName:name,eventTime:Math.floor(Date.now()/1000),
      last:{createdAt:new Date().toISOString(),ok:true,kind:'test'}
    });
    cancel(a.classId);
    recordAudit(userForToken(a.token),a.previous ? 'qq.rebind' : 'qq.bind',
      {classId:a.classId,details:{mode:a.mode,role:a.role}},req);
    return null;
  }
  return {
    start, webhook, prune, status, check, test, confirm,
    get(classId) { prune(); return attempts.get(classId); },
    cancel,
    cancelToken(token) {for (const [id,a] of attempts) if (a.token===token) cancel(id);},
    clear() { for (const id of attempts.keys()) cancel(id); }
  };
}
