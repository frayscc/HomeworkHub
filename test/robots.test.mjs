import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import Database from 'better-sqlite3';
import {backupService} from '../lib/backups.mjs';
import {openStore} from '../db.mjs';
import {createRobotManager} from '../lib/robots.mjs';
import {createQqProvider} from '../lib/qq-provider.mjs';
import {createApp} from '../lib/app.mjs';
import {createTextSender} from '../lib/push.mjs';

function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'hh-robots-'));
  const f={dir,store:openStore(dir,['语文']),now:Date.now(),posts:[],listeners:{}};
  const store=f.store;
  for (const id of ['two','extra']) store.createClass({id,name:id,slug:id});
  for(const [username,classId] of [['amy','default'],['bob','two']]) {
    store.upsertUser({username,classId,passwordHash:'fake',role:'teacher'});
    f[username]=store.getUser(username);
  }
  const base={store,env:f.env={},recordAudit:()=>{},userForToken:t=>store.getUser(t),
    getToken:async b=>'token-'+b.appId,fetchRequest:async url=>Response.json(url.endsWith('/bot_state')?
      {allow_proactive_msg:true}:{username:'模拟机器人',share_url:'https://qun.qq.com/example'})};
  const manager=f.manager=createRobotManager({...base,now:()=>f.now,startQrConnect(cb,options) {
    assert.equal(options.displayQrCodeToConsole,false);
    f.cb=cb;
    cb.onQrDisplayed('https://q.qq.com/example');
    return ()=>{};
  }});
  f.provider=createQqProvider({...base,robots:manager,subscribe:(bot,listener)=>{
    f.listeners[bot.appId]=listener;
    listener.ready();
    return ()=>{};
  },sendText:async(_,settings,text)=>{f.posts.push({settings,text});return {ok:true,sent:1};}});
  f.authorize=async(user,appId,replace)=>{
    const {id}=manager.begin(user,user.username,user.classId,replace);
    await f.cb.onSuccess([{appId,appSecret:'secret-'+appId}]);
    const result=manager.poll(user,user.username,user.classId,id);
    assert.ok(manager.poll(user,user.username,user.classId,id).error);
    return result;
  };
  f.bind=async(user,key,id,appId,group)=>{
    const candidate=manager.candidate(user,key,id);
    const b=f.provider.binding;
    const attempt=b.start({...user,classId:key},user.username,{replace:true},candidate);
    f.listeners[appId].mention({group_openid:group,content:'绑定 '+attempt.code});
    const a=b.get(key);
    assert.ok(await b.check(a));
    assert.ok(await b.test(a));
    assert.equal(f.posts.at(-1).settings.appId,appId);
    const pin=f.posts.at(-1).text.match(/验证码：(\d+)/)[1];
    assert.equal(b.confirm(a,pin),null);
    store.setQqSchedule(key,{...store.getQqSchedule(key),active:true,enabled:true,time:'00:00'});
  };
  t.after(()=>{manager.clear();f.provider.binding.clear();f.store.close();rmSync(dir,{recursive:true,force:true});});
  return f;
}

test('mock scan scoped to teacher and session, refresh, cancel, expiry and failed authorization',async t=>{
  const f=fixture(t), m=f.manager;
  const start=()=>m.begin(f.amy,'amy','default').id;
  const poll=id=>m.poll(f.amy,'amy','default',id);
  const id=start();
  assert.match(poll(id).image,/^data:image\/gif/);
  assert.ok(m.poll(f.bob,'bob','two',id).error);
  assert.ok(m.poll(f.amy,'wrong','default',id).error);
  f.cb.onQrExpired();
  assert.equal(poll(id).stage,'expired');
  f.cb.onQrDisplayed('https://q.qq.com/next');
  assert.equal(poll(id).stage,'waiting');
  m.poll(f.amy,'amy','default',id,true);
  await f.cb.onSuccess([{appId:'12345',appSecret:'unexpected'}]);
  assert.equal(m.inventory(f.amy).bots.length,0);
  const failed=start();
  f.cb.onFailure(Error('sensitive message'));
  assert.doesNotMatch(JSON.stringify(poll(failed)),/sensitive/);
  const old=start();
  f.now+=301000;
  assert.ok(poll(old).error);
  assert.equal((await f.authorize(f.amy,'12345')).stage,'authorized');
  assert.equal((await f.authorize(f.bob,'12345')).stage,'error');
  assert.equal(m.inventory(f.bob).bots.length,0);
  assert.doesNotMatch(JSON.stringify(m.inventory(f.amy)),/secret-|12345/);
});

test('school overview distinguishes unbound classes, paused plans, and previous test results',t=>{
  const {store,manager}=fixture(t);
  const view=()=>manager.overview().classes.find(c=>c.id==='two');
  assert.equal(view().bot,'');
  assert.equal(view().teacher,'bob');
  assert.equal(view().status,'未绑定');
  store.setQqSchedule('two',{...store.getQqSchedule('two'),active:false,groupOpenid:'GROUP_BBBB'});
  store.setPushState('two','qq_official',{last:{ok:true,kind:'test',createdAt:'2026-12-21T08:00:00Z'}});
  assert.equal(view().bot,'系统机器人');
  assert.equal(view().status,'已暂停');
  assert.equal(view().lastOk,true);
  assert.equal(view().lastKind,'test');
  assert.ok(manager.grant('two','amy','').ok);
  assert.ok(manager.grant('two','','').error);
  assert.equal(view().managerActive,true);
  store.setClassArchived('two',true);
  assert.equal(view(),undefined);
  assert.ok(manager.grant('two','amy').error);
});

test('two personal bots use separate targets, scoped grants, encrypted secrets and scheduled proactive sends after restart',async t=>{
  const f=fixture(t), m=f.manager;
  const a=(await f.authorize(f.amy,'1001')).bot.id;
  const b=(await f.authorize(f.bob,'1002')).bot.id;
  assert.equal(m.candidate(f.bob,'two',a),null);
  assert.equal(m.candidate(f.amy,'extra',a),null);
  assert.ok(m.grant('extra','amy').ok);
  await f.bind(f.amy,'default',a,'1001','GROUP_AAAA');
  await f.bind(f.amy,'extra',a,'1001','GROUP_MORE');
  await f.bind(f.bob,'two',b,'1002','GROUP_BBBB');
  assert.ok(m.remove(f.amy,a).error);
  assert.equal((await f.authorize(f.amy,'1002',a)).stage,'error');
  assert.equal((await f.authorize(f.amy,'1001',a)).stage,'authorized');
  assert.equal(f.store.getQqSchedule('default').groupOpenid,'GROUP_AAAA');
  assert.doesNotMatch(JSON.stringify(f.store.robotRows()),/secret-100/);
  const today=new Date().toISOString().slice(0,10);
  for(const key of ['default','two','extra']) {
    const content='任务 '+key;
    f.store.saveDay(key,today,{语文:content},[{subject:'语文',content,dueDate:key==='two'?'2099-12-22':null}]);
  }
  f.store.close();
  f.store=openStore(f.dir,['语文']);
  const sent=[];
  const app=createApp({store:f.store,env:{TZ:'UTC',ADMIN_PASSWORD:'testpassword',SCHEDULE_GRACE_MINUTES:'1440'},
    fetchRequest:async(url,opts)=>{
      const payload=JSON.parse(opts.body);
      if(url.includes('/app/')) return Response.json({access_token:'token-'+payload.appId});
      assert.equal(payload.msg_id,undefined);
      sent.push([url.split('/').at(-2),opts.headers.authorization,payload.content.split('任务 ')[1].split('\n')[0]]);
      return Response.json({id:'done'});
    }});
  await app.runScheduledSendTick();
  await app.runScheduledSendTick();
  assert.deepEqual(sent.sort(),[['GROUP_AAAA','QQBot token-1001','default'],['GROUP_BBBB','QQBot token-1002','two（12月22日上交）'],['GROUP_MORE','QQBot token-1001','extra']]);
  app.closeBindings();
});

test('migration encrypts legacy credentials, pauses retired targets without discarding history',async t=>{
  const f=fixture(t);
  f.store.close();
  const db=new Database(path.join(f.dir,'homework.db'));
  db.exec("UPDATE classes SET qq_app_id='111',qq_app_secret='legacy',qq_group_openid='GROUP_AAAA',qq_enabled=1");
  db.exec(`DELETE FROM schema_meta WHERE key='migration:official-qq-only';
    CREATE TABLE qmsg_accounts(id TEXT PRIMARY KEY, config TEXT NOT NULL);
    INSERT INTO qmsg_accounts VALUES ('legacy','{}');
    INSERT INTO audit_log(actor,action,class_id,target,details,created_at)
    VALUES ('system','qq.send_scheduled','two','2026-01-01','{"provider":"qmsg","pending":true}','2026-01-01');`);
  db.prepare('INSERT INTO schema_meta VALUES (?,?)').run('push:qmsg:two',JSON.stringify({group:'12345'}));
  db.close();
  f.store=openStore(f.dir,['语文']);
  assert.equal(f.store.getQqSchedule('default').appSecret,'legacy');
  assert.equal(f.store.getQqSchedule('default').enabled,true);
  assert.equal(f.store.getQqSchedule('two').active,false);
  assert.equal(f.store.getPushState('two','qmsg').group,'12345');
  const [history]=f.store.pushHistory('two');
  assert.equal(history.retired,true);
  assert.equal(history.pending,false);
  assert.equal(history.provider,undefined);
  const backups=backupService(f.dir,undefined,'test');
  const name=await backups.create();
  const copy=new Database(path.join(backups.folder,name),{readonly:true});
  assert.equal(copy.prepare("SELECT 1 FROM sqlite_master WHERE name='qmsg_accounts'").get(),undefined);
  copy.close();
  f.store.setQqSchedule('two',{...f.store.getQqSchedule('two'),active:true,enabled:true});
  f.store.close();
  f.store=openStore(f.dir,['语文']);
  assert.equal(f.store.getQqSchedule('two').enabled,true);
  const check=new Database(path.join(f.dir,'homework.db'),{readonly:true});
  assert.match(check.prepare('SELECT qq_app_secret FROM classes').get().qq_app_secret,/^vault1:/);
  check.close();
});

test('acknowledging robot alerts never hides a later failure or clears the binding',t=>{
  const {store,manager}=fixture(t);
  const id='two';
  const view=()=>manager.overview().classes.find(c=>c.id===id);
  store.setQqSchedule(id,{appId:'121212',appSecret:'test',enabled:true,groupOpenid:'GROUP_ABC',time:'18:00'});
  const notice={status:'error',reason:'网络异常',last:{createdAt:'2026-12-21T08:00:00Z',ok:false}};
  store.setPushState(id,'qq_official',notice);
  const key=view().alert;
  assert.ok(manager.dismiss(id,key).ok);
  assert.equal(view().alert,'');
  assert.equal(view().reason,'');
  assert.equal(store.getQqSchedule(id).groupOpenid,'GROUP_ABC');
  assert.equal(store.getQqSchedule(id).enabled,true);
  assert.equal(store.getPushState(id,'qq_official').last.ok,false);
  store.setPushState(id,'qq_official',{...store.getPushState(id,'qq_official'),last:{...notice.last,createdAt:'2026-12-21T08:05:00Z'}});
  assert.ok(manager.dismiss(id,key).error);
  assert.ok(view().alert);
  assert.equal(view().reason,notice.reason);
});

test('release removes only the chosen system reservation and permits verified personal re-enrollment',async t=>{
  const f=fixture(t), m=f.manager, db=f.store;
  const personal=(await f.authorize(f.bob,'222222')).bot;
  await f.bind(f.bob,'two',personal.id,'222222','GROUP_BBBB');
  Object.assign(f.env,{QQ_BOT_APP_ID:'123456',QQ_BOT_APP_SECRET:'system-secret'});
  db.setQqSchedule('two',{...db.getQqSchedule('two'),appId:'123456',appSecret:'stale'});
  db.setQqSchedule('default',{active:true,enabled:true,groupOpenid:'SYSTEM_A',time:'19:10',lastSentDate:'2026-12-21'});
  db.setQqSchedule('extra',{appId:'999999',appSecret:'other',groupOpenid:'OTHER_SYS',enabled:true,time:'18:00'});
  m.pinSystemTargets();
  const blocked=await f.authorize(f.amy,'123456');
  assert.match(blocked.reason,/系统机器人/);
  const chosen=()=>m.overview().systems.find(s=>s.suffix==='3456');
  assert.deepEqual(chosen().targets,[db.getClass('default').name]);
  assert.doesNotMatch(JSON.stringify(chosen()),/system-secret|stale|SYSTEM_A|123456/);
  const stale=chosen().key;
  db.setQqSchedule('default',{...db.getQqSchedule('default'),groupOpenid:'SYSTEM_B'});
  assert.ok(m.releaseSystem(stale).error);
  const key=chosen().key;
  assert.ok(m.releaseSystem(key).ok);
  assert.ok(m.releaseSystem(key).error);
  const reset=db.getQqSchedule('default');
  assert.equal(reset.groupOpenid,'');
  assert.equal(reset.enabled,false);
  assert.equal(reset.active,false);
  assert.equal(reset.time,'19:10');
  assert.equal(reset.lastSentDate,'2026-12-21');
  assert.equal(m.credentials(reset),null);
  assert.equal(db.getQqSchedule('two').appSecret,'');
  assert.equal(db.getQqSchedule('two').groupOpenid,'GROUP_BBBB');
  assert.equal(db.getQqSchedule('two').enabled,true);
  assert.equal(m.credentials(db.getQqSchedule('two')).appId,'222222');
  assert.equal(m.credentials(db.getQqSchedule('extra')).appId,'999999');
  const result=await f.authorize(f.amy,'123456');
  assert.equal(result.stage,'authorized');
  assert.match((await f.authorize(f.bob,'123456')).reason,/其他个人账号/);
  await f.bind(f.amy,'default',result.bot.id,'123456','NEW_GROUP');
  db.close();
  f.store=openStore(f.dir,['语文']);
  const restarted=createRobotManager({store:f.store,env:f.env});
  assert.equal(restarted.credentials({}),null);
  assert.equal(restarted.credentials(f.store.getQqSchedule('default')).appId,'123456');
  assert.equal(restarted.overview().systems.length,1);
});

test('a different system AppID cannot silently reuse a previously bound openid',t=>{
  const f=fixture(t);
  f.store.setQqSchedule('default',{enabled:true,groupOpenid:'SYSTEM_GROUP',time:'18:00'});
  const env={QQ_BOT_APP_ID:'111',QQ_BOT_APP_SECRET:'system'};
  const m=createRobotManager({store:f.store,env});
  assert.equal(m.credentials(f.store.getQqSchedule('default')).appId,'111');
  env.QQ_BOT_APP_ID='222';
  m.pinSystemTargets();
  assert.equal(m.credentials(f.store.getQqSchedule('default')),null);
  assert.equal(m.candidate(f.amy,'default','system'),null);
  assert.equal(m.candidate(f.amy,'default'),null);
});

test('restoring robot snapshots with the wrong key leaves the current school intact',async t=>{
  const original=fixture(t), other=fixture(t);
  for(const f of [original,other]) f.store.upsertUser({username:'admin',role:'admin',passwordHash:'fake'});
  await original.authorize(original.amy,'123');
  const backups=backupService(original.dir,null,'test');
  const snapshot=backups.read(await backups.create());
  assert.throws(()=>other.store.restore(snapshot));
  assert.equal(other.store.robotRows().length,0);
  assert.ok(other.store.getUser('amy'));
  original.store.restore(snapshot);
  assert.equal(original.manager.inventory(original.amy).bots.length,1);
});

test('explicit unauthorized response refreshes token once, network uncertainty does not replay',async()=>{
  let messages=0, tokens=0;
  const send=createTextSender(async url=>{
    if (url.includes('/app/')) return Response.json({access_token:'test'+ ++tokens});
    if(++messages===1) return Response.json({},{status:401});
    if(messages===2) return Response.json({id:'done'});
    throw Error('network');
  });
  const config={appId:'bot',appSecret:'test',groupOpenid:'GROUP_TEST'};
  assert.ok((await send('qq',config,'hello')).ok);
  assert.equal(tokens,2);
  assert.equal((await send('qq',config,'next')).ok,false);
  assert.equal(messages,3);
});
