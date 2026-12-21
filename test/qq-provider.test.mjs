import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrivateKey, sign } from 'node:crypto';
import { openStore } from '../db.mjs';
import { createQqProvider } from '../lib/qq-provider.mjs';
import { createApp } from '../lib/app.mjs';

const old = {appId:'11111',appSecret:'private-legacy',groupOpenid:'LEGACY_GROUP',active:true,enabled:true,time:'00:00'};
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(),'hh-qq-'));
  const ctx = {dir,store:openStore(dir,['语文']), calls:[], messages:[], response:{allow_proactive_msg:true},session:true};
  t.after(()=>{ ctx.provider?.binding.clear(); ctx.store.close(); rmSync(dir,{recursive:true,force:true}); });
  ctx.store.createClass({id:'other',name:'二班',slug:'other'});
  ctx.store.setQqSchedule('default',old);
  ctx.env = {ADMIN_PASSWORD:'not-a-real-password',QQ_BOT_APP_ID:old.appId,
    QQ_BOT_APP_SECRET:old.appSecret,TZ:'UTC',SCHEDULE_GRACE_MINUTES:'1440'};
  ctx.user = {role:'teacher',username:'teacher',classId:'default'};
  ctx.provider = createQqProvider({store:ctx.store,env:ctx.env,
    userForToken:()=>ctx.session ? ctx.user : null,
    recordAudit:()=>{},getToken:async()=>'fake',
    subscribe:(_bot,listener)=>{ctx.listener=listener;listener.ready();return ()=>{};},
    fetchRequest:async url=>{
      ctx.calls.push(url);
      if(url.endsWith('/bot_state')) return Response.json(ctx.response);
      if(url.endsWith('/info')) return Response.json({group_name:'模拟新群'});
      if(url.endsWith('/users/@me')) return Response.json({username:'机器人',share_url:'https://qun.qq.com/test'});
      throw Error('Unexpected request');
    },
    sendText:async(_channel,_settings,content)=>{
      ctx.messages.push(content);
      return ctx.failure || {ok:true,status:200,sent:1};
    }});
  const binding = ctx.provider.binding;
  ctx.start = (group='CANDIDATE_GROUP')=>{
    const {code} = binding.start(ctx.user,'session',{replace:true});
    const data = {group_openid:group,content:'绑定 '+code,author:{member_role:'admin'}};
    ctx.listener.mention(data);
    return binding.get(ctx.user.classId);
  };
  ctx.binding = binding;
  return ctx;
}

test('legacy credentials, schedule and delivery history survive restart and run once',async t=>{
  const ctx = fixture(t);
  const {store,env} = ctx;
  const day = new Date().toISOString().slice(0,10);
  store.saveDay('default',day,{'语文':'背诵课文'});
  store.addAudit({actor:'teacher',action:'qq.send',classId:'default',details:{ok:true,sent:1}});
  const dir = ctx.dir;
  store.close();
  const reopened = ctx.store = openStore(dir,['语文']);
  assert.equal(reopened.getQqSchedule('default').appSecret,old.appSecret);
  const requests = [];
  const app = createApp({store:reopened,env:{...env,QQ_BOT_APP_ID:'99999',QQ_BOT_APP_SECRET:'other-key'},
    fetchRequest:async (url,opts)=>{
      requests.push([url,JSON.parse(opts.body)]);
      return Response.json(url.includes('/app/') ? {access_token:'mock'} : {id:'mock'});
    }});
  await app.runScheduledSendTick();
  await app.runScheduledSendTick();
  assert.equal(requests.length,2);
  assert.equal(requests[0][1].clientSecret,old.appSecret);
  assert.ok(requests[1][0].endsWith('/LEGACY_GROUP/messages'));
  assert.match(requests[1][1].content,/背诵课文/);
  const history = reopened.pushHistory('default');
  assert.equal(history.length,2);
  assert.equal(history[0].scheduled,true);
  assert.equal(history[1].actor,'teacher');
  assert.equal(reopened.getPushState('default','qq_official').status,'bound');
});

test('QQ permission denied, unavailable and lost session never overwrite the old target',async t=>{
  const ctx = fixture(t);
  const a = ctx.start();
  const {binding,store} = ctx;
  ctx.response = {allow_proactive_msg:false};
  await binding.check(a);
  assert.equal(a.stage,'denied');
  assert.equal(await binding.test(a),false);
  assert.equal(ctx.messages.length,0);
  ctx.response = {code:11253};
  await binding.check(a);
  assert.equal(a.permission,'unknown');
  assert.equal(a.role,'admin');
  ctx.failure = {ok:false,platformCode:40054016};
  await binding.test(a);
  assert.match(a.problem,/下线/);
  assert.equal(store.getQqSchedule('default').groupOpenid,old.groupOpenid);
  ctx.session = false;
  assert.equal(await binding.check(a),false);
});

test('group conflicts, changing teachers, replay and guessing are rejected',async t=>{
  const ctx = fixture(t);
  const {binding,store} = ctx;
  store.setQqSchedule('other',{...old,groupOpenid:'TAKEN_GROUP'});
  assert.match(ctx.start('TAKEN_GROUP').error,/其他班级/);
  const a=ctx.start();
  await binding.check(a);
  await Promise.all([binding.test(a),binding.test(a)]);
  assert.equal(ctx.messages.length,1);
  const pin=ctx.messages[0].match(/验证码：(\d{6})/)[1];
  assert.ok(!JSON.stringify(binding.status(a)).includes(pin));
  ctx.user.classId='other';
  assert.ok(binding.confirm(a,pin));
  ctx.user.classId='default';
  for(let i=0;i<5;i++) assert.ok(binding.confirm(a,'invalid'));
  assert.ok(binding.confirm(a,pin));
  assert.equal(store.getQqSchedule('default').groupOpenid,old.groupOpenid);
  const b=ctx.start();
  await binding.check(b);
  await binding.test(b);
  const correct=ctx.messages[1].match(/验证码：(\d{6})/)[1];
  assert.equal(binding.confirm(b,correct),null);
  assert.ok(binding.confirm(b,correct));
  assert.equal(store.getQqSchedule('default').groupOpenid,'CANDIDATE_GROUP');
  assert.equal(store.getQqSchedule('default').time,old.time);
  assert.equal(store.getQqSchedule('other').groupOpenid,'TAKEN_GROUP');
  assert.equal(ctx.provider.describe('default',store.getQqSchedule('default')).groupName,'模拟新群');
  ctx.provider.unlink('default');
  assert.equal(store.getQqSchedule('default').enabled,false);
  assert.equal(store.getQqSchedule('default').appSecret,old.appSecret);
});

test('provider responds to permission and removal events and sanitizes delivery failures',async t=>{
  const ctx = fixture(t);
  const {provider}=ctx;
  assert.equal((await provider.invitation('default')).link,'https://qun.qq.com/test');
  ctx.start();
  const event={t:'GROUP_BOT_PROACTIVE_MSG_CHANGE',d:{timestamp:100,group_openid:old.groupOpenid,allow_proactive_msg:false}};
  ctx.listener.change(event);
  assert.equal(provider.describe('default',old).status,'denied');
  ctx.listener.change({t:'GROUP_DEL_ROBOT',d:{...event.d,timestamp:101}});
  ctx.listener.change(event);
  assert.equal(provider.describe('default',old).status,'left');
  ctx.failure={ok:false,platformCode:40034105};
  await provider.send('default',old,'test');
  assert.match(provider.describe('default',old).last.error,/群主/);
  ctx.failure={ok:false,platformCode:40034101};
  await provider.send('default',old,'test');
  assert.equal(provider.describe('default',old).status,'left');
  assert.doesNotMatch(JSON.stringify(provider.describe('default',old)),/private-legacy|LEGACY_GROUP|11111/);
});

test('only signed QQ lifecycle events affect an existing group without a live binding attempt',t=>{
  const {binding,provider}=fixture(t);
  const now = Math.floor(Date.now()/1000);
  const raw = Buffer.from(JSON.stringify({op:0,t:'GROUP_DEL_ROBOT',d:{timestamp:now,group_openid:old.groupOpenid}}));
  const headers = {'x-bot-appid':old.appId,'x-signature-timestamp':String(now)};
  assert.equal(binding.webhook(headers,raw),null);
  assert.equal(provider.describe('default',old).status,'bound');
  const key = createPrivateKey({format:'der',type:'pkcs8',key:Buffer.concat([
    Buffer.from('302e020100300506032b657004220420','hex'),Buffer.alloc(32).fill(old.appSecret)
  ])});
  headers['x-signature-ed25519']=sign(null,Buffer.concat([Buffer.from(String(now)),raw]),key).toString('hex');
  assert.deepEqual(binding.webhook(headers,raw),{op:12,d:0});
  assert.equal(provider.describe('default',old).status,'left');
});
