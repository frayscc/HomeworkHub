import test from 'node:test';
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../db.mjs';
import {createQmsg,qmsgPreview,splitQmsg} from '../lib/qmsg.mjs';
import {createApp} from '../lib/app.mjs';
import {backupService} from '../lib/backups.mjs';

const teacher={username:'head'};
const secret='mock-secret-key';
function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'hh-qmsg-'));
  const f={dir,now:Date.now(),posts:[],queries:[],receipt:1};
  const fetchRequest=async(url,opts)=>{
    if(opts.method==='POST') {
      f.posts.push({time:f.now,...JSON.parse(opts.body),url});
      if(f.offline) throw Error(url);
      return Response.json(f.response || {success:true,data:f.posts.length});
    }
    f.queries.push(url);
    return Response.json({success:true,data:f.receipt});
  };
  f.fetchRequest=fetchRequest;
  f.open=()=>{
    f.store?.close();
    f.store=openStore(dir,['语文','物理']);
    f.q=createQmsg({store:f.store,fetchRequest,clock:()=>f.now});
  };
  f.open();
  t.after(()=>{f.store.close();rmSync(dir,{recursive:true,force:true});});
  f.store.createClass({id:'other',name:'二班',slug:'other'});
  f.store.upsertUser({username:'head',passwordHash:'mock',role:'teacher',classId:'default'});
  f.manage=(action,body={},key='default')=>f.q.manage(action,key,teacher,body);
  f.manage('settings',{enabled:true,key:secret,link:'https://qun.qq.com/mock'},null);
  f.bind=(key='default',group='1234567')=>{
    const {version}=f.store.qmsg.account('school');
    f.store.setPushState(key,'qmsg',{group,version,binding:key});
    f.store.setQqSchedule(key,{...f.store.getQqSchedule(key),active:true,enabled:true,time:'00:00'});
  };
  f.send=(key='default',text='教材 P82-84，第12题，F=ma，E=mc²')=>f.q.send(key,{},text,teacher);
  f.tick=async(ms=0)=>{f.now+=ms;await f.q.tick();};
  f.request=async()=>{
    assert.ok(f.manage('apply',{group:'1234567',confirm:true}).ok);
    const {requestId}=f.q.describe('default').request;
    assert.ok(f.manage('verify',{requestId}).pending);
    await f.tick();
    return {requestId,pin:f.posts.at(-1).msg.match(/[A-Z]{8}/)[0]};
  };
  return f;
}

test('existing database upgrades without touching official QQ or historical rows',t=>{
  const f=fixture(t);
  const old={active:true,enabled:true,time:'16:45',appId:'1234',appSecret:'legacy',groupOpenid:'group',lastSentDate:'2026-01-01'};
  f.store.setQqSchedule('default',old);
  f.store.addAudit({actor:'head',action:'qq.send',classId:'default',details:{sent:1,ok:true}});
  const history=f.store.pushHistory('default');
  f.store.close();
  f.store=null;
  const db=new Database(path.join(f.dir,'homework.db'));
  db.exec('DROP TABLE qmsg_accounts; DROP TABLE qmsg_outbox');
  db.close();
  f.open();
  assert.deepEqual(f.store.getQqSchedule('default'),old);
  assert.deepEqual(f.store.pushHistory('default'),history);
  assert.equal(f.q.selected('default'),false);
  assert.equal(f.q.overview().configured,false);
});

test('a crash while posting never replays a job and the next class can proceed',async t=>{
  const f=fixture(t);
  f.bind(); f.bind('other','9876543');
  f.send(); f.send('other');
  const db=f.store.qmsg;
  const [job]=db.ready('queued',f.now);
  db.put({...job,stage:'posting',due:f.now+15000});
  db.configure('school',{...db.account('school'),next:f.now+11000});
  f.open();
  await f.tick(16000);
  assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].group,'9876543');
  assert.equal(f.store.pushHistory('default')[0].stage,'unknown');
});

test('mock Qmsg verification, conflict, replay and unlink preserve original settings',async t=>{
  const f=fixture(t);
  f.store.setQqSchedule('default',{enabled:true,time:'17:30',groupOpenid:'legacy',appSecret:'old'});
  const answer=await f.request();
  assert.equal(f.q.selected('default'),false);
  assert.equal(f.manage('apply',{group:'1234567',confirm:true},'other').ok,false);
  assert.equal(JSON.stringify(f.q.overview()).includes(answer.pin),false);
  assert.ok(f.manage('confirm',answer).ok);
  assert.equal(f.manage('confirm',answer).ok,false);
  f.open();
  assert.equal(f.q.describe('default').group,'1234567');
  assert.equal(f.store.getQqSchedule('default').time,'17:30');
  assert.ok(f.manage('unlink',{confirm:true,group:'1234567'}).ok);
  assert.equal(f.store.getQqSchedule('default').appSecret,'old');
  assert.equal(f.store.getQqSchedule('default').enabled,false);
});

test('expired, cancelled and exhausted challenges fail',async t=>{
  for(const scenario of ['expire','cancel','guess']){
    const f=fixture(t), answer=await f.request();
    if(scenario==='expire') f.now+=601000;
    if(scenario==='cancel') f.manage('cancel',answer);
    if(scenario==='guess') for(let i=0;i<5;i++) f.manage('confirm',{...answer,pin:'?'});
    assert.equal(f.manage('confirm',answer).ok,false);
  }
});

test('mock concurrent class queue, restart before receipt, success and policy rejection',async t=>{
  const f=fixture(t);
  f.bind(); f.bind('other','7654321');
  f.send(); f.send('other');
  await Promise.all([f.q.tick(),f.q.tick(),f.q.tick()]);
  assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].url,'https://qmsg.zendee.cn/v3/jsend/'+secret);
  assert.equal(f.posts[0].msg,'教材 P82-84，第12题，F=ma，E=mc²');
  assert.equal(f.store.pushHistory('default')[0].stage,'waiting');
  f.open();
  await f.tick(2999);
  assert.equal(f.posts.length,1);
  await f.tick(200);
  assert.equal(f.posts[1].group,'7654321');
  assert.ok(f.posts[1].time-f.posts[0].time>=3000);
  assert.equal(f.queries[0],'https://qmsg.zendee.cn/v3/msg/status/'+secret+'?msgId=1');
  assert.ok(f.store.pushHistory('default')[0].ok);
  f.receipt=2;
  await f.tick(4000);
  assert.equal(f.store.pushHistory('other')[0].stage,'rejected');
  assert.equal(f.q.overview().used,1);
});

test('mock network ambiguity never retries, invalid credential stays confidential, quota enforced',async t=>{
  const f=fixture(t);
  f.bind(); f.offline=true; f.send();
  await f.tick(); f.open(); await f.tick(30000);
  assert.equal(f.posts.length,1);
  assert.equal(f.store.pushHistory('default')[0].stage,'unknown');
  f.offline=false;
  f.response={success:false,message:'invalid key '+secret};
  f.send(); await f.tick();
  assert.match(f.store.pushHistory('default')[0].error,/凭证/);
  assert.ok(!JSON.stringify(f.q.overview()).includes(secret));
  const db=f.store.qmsg;
  db.configure('school',{...db.account('school'),used:500});
  f.send(); await f.tick(3500);
  assert.equal(f.posts.length,2);
  assert.match(f.store.pushHistory('default')[0].error,/限额/);
  const backups=backupService(f.dir,null,'test');
  const name=await backups.create();
  assert.ok(!readFileSync(path.join(backups.folder,name)).includes(secret));
});

test('subject splitting and warning preserve dates, formulas, unicode and page numbers',()=>{
  const text='12月3日作业\n\n语文：\n①'+'读'.repeat(1200)+'\n\n物理：\n①'+'测'.repeat(900)+' P82，第12题，v=s/t，x²+2x=15';
  const p=qmsgPreview(text);
  assert.match(p.warning,/数字/);
  assert.ok(p.parts[1].startsWith('物理：'));
  assert.equal(p.parts.join(''),text);
  for(const s of [text,'a'+'🌻'.repeat(1900)]) {
    assert.ok(splitQmsg(s).every(v=>v.length<=1800 && v.isWellFormed()));
    assert.equal(splitQmsg(s).join(''),s);
  }
  for(const s of ['https://example.org','127.0.0.1']) assert.ok(qmsgPreview(s).blocked);
});

test('scheduled empty class skipped, nonempty once across restart with no official target',async t=>{
  const f=fixture(t);
  f.bind(); f.bind('other','7654321');
  const day=new Date().toISOString().slice(0,10);
  f.store.saveDay('default',day,{'语文':'背诵课文'});
  for(let i=0;i<2;i++){
    f.open();
    const app=createApp({store:f.store,fetchRequest:f.fetchRequest,
      env:{ADMIN_PASSWORD:'test-password',TZ:'UTC',SCHEDULE_GRACE_MINUTES:'1440'}});
    await app.runScheduledSendTick();
    app.closeBindings();
  }
  assert.equal(f.posts.length,1);
  assert.match(f.posts[0].msg,/语文：\n①背诵课文/);
  assert.equal(f.store.pushHistory('default').length,1);
  assert.equal(f.store.pushHistory('other').length,0);
});

test('mock timeout, failed receipt, changed target and multipart confirmation',async t=>{
  const f=fixture(t);
  f.bind(); f.send(); f.receipt=0;
  await f.tick(); await f.tick(4000); await f.tick(601000);
  assert.equal(f.store.pushHistory('default')[0].stage,'unknown');
  f.send(); f.receipt=-1;
  await f.tick(); await f.tick(4000);
  assert.equal(f.store.pushHistory('default')[0].stage,'failed');
  f.send(); f.bind('default','2222222');
  await f.tick();
  assert.equal(f.posts.length,2);
  f.receipt=1; f.send('default','A'.repeat(1801));
  await f.tick(); await f.tick(4000); await f.tick(); await f.tick(4000);
  assert.deepEqual(f.store.pushHistory('default')[0].ids,[3,4]);
  assert.equal(f.store.pushHistory('default')[0].sent,2);
});
