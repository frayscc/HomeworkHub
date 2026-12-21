import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { createQqGateway } from '../lib/qq-gateway.mjs';
import { createQqBindings } from '../lib/qq-binding.mjs';

function fixture(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const sockets = [], saved = new Map(), requests = [];
  const subscribe = createQqGateway({
    async fetchRequest(url, options) {
      requests.push({url, options});
      return Response.json(url.endsWith('/gateway') ? {url:'wss://api.sgroup.qq.com/websocket'} : {access_token:'test-token'});
    },
    openSocket(url) {
      const socket = {
        url, sent: [], closed: 0,
        send(text) { this.sent.push(JSON.parse(text)); },
        close() { this.closed++; },
        emit(event) { this.onmessage({data:JSON.stringify(event)}); },
        ready() {
          this.emit({ op:10, d:{heartbeat_interval:45000} });
          this.emit({ op:0, t:'READY', s:1 });
        },
        mention(code, group_openid = 'GROUP_123456') {
          this.emit({ op:0, t:'GROUP_AT_MESSAGE_CREATE', s:2, d:{content:' /绑定 '+code, group_openid} });
        }
      };
      sockets.push(socket);
      return socket;
    }
  });
  const store = {
    getClass: () => ({archived:false}),
    getQqSchedule: id => saved.get(id) || {appId:'123456',appSecret:'test-secret',active:false,time:'17:30'},
    listClasses: () => [...saved].map(([id,qq])=>({id,qq})),
    saveQqBinding: (id,schedule) => saved.set(id,schedule)
  };
  const messages=[];
  const bindings = createQqBindings(store, classId => ({classId,role:'teacher'}), () => {}, subscribe,{
    checkPermission: async()=>({permission:'allowed',role:'owner'}),
    deliver:async(_settings,content)=>{messages.push(content);return {ok:true};}
  });
  async function confirm(id) {
    const attempt=bindings.get(id);
    assert.ok(await bindings.check(attempt));
    assert.ok(await bindings.test(attempt));
    const pin=messages.at(-1).match(/验证码：(\d{6})/)[1];
    assert.equal(bindings.confirm(attempt,pin),null);
  }
  const start = (classId = 'a', body = {}) => bindings.start({classId}, classId, body);
  t.after(() => bindings.clear());
  return { bindings, sockets, saved, requests, start, confirm };
}

test('WebSocket starts on demand, waits for READY, heartbeats and closes after the last class binds', async t => {
  const {bindings, sockets, saved, requests, start, confirm} = fixture(t);
  assert.equal(requests.length,0);
  const a = start(), b = start('b');
  assert.equal(a.mode,'websocket');
  await settle();
  assert.equal(sockets.length,1);
  assert.equal(requests[1].options.headers.Authorization,'QQBot test-token');
  const [ws] = sockets;
  ws.mention(a.code);
  assert.equal(saved.size,0);
  ws.ready();
  assert.equal(bindings.get('a').ready,true);
  assert.deepEqual(ws.sent[0],{op:2,d:{token:'QQBot test-token',intents:1<<25,shard:[0,1]}});
  ws.mention('wrong');
  assert.equal(saved.size,0);
  t.mock.timers.tick(45000);
  assert.deepEqual(ws.sent[1],{op:1,d:2});
  ws.emit({op:11});
  ws.mention(a.code);
  assert.equal(saved.size,0);
  await confirm('a');
  assert.equal(saved.get('a').groupOpenid,'GROUP_123456');
  assert.equal(saved.get('a').active,false);
  assert.equal(ws.closed,0);
  ws.mention(a.code,'OTHER_GROUP');
  assert.equal(saved.size,1);
  ws.mention(b.code,'OTHER_GROUP');
  await confirm('b');
  assert.equal(saved.get('b').groupOpenid,'OTHER_GROUP');
  assert.equal(ws.closed,1);
  t.mock.timers.tick(90000);
  assert.equal(ws.sent.length,2);
});

test('binding expires without browser polling and late events cannot save a group', async t => {
  const {bindings, sockets, start, saved} = fixture(t);
  const attempt = start();
  await settle();
  const [ws] = sockets;
  ws.ready();
  for (let i=0; i<13; i++) {
    t.mock.timers.tick(45000);
    ws.emit({op:11});
  }
  assert.equal(ws.closed,0);
  t.mock.timers.tick(15000);
  assert.equal(ws.closed,1);
  ws.mention(attempt.code);
  assert.equal(saved.size,0);
  assert.equal(bindings.get('a'),undefined);
});

test('cancellation, changing to webhook and shutdown release pending connections', async t => {
  const {bindings, sockets, start, requests} = fixture(t);
  start();
  bindings.cancel('a');
  await settle();
  assert.ok(requests[0].options.signal.aborted);
  assert.equal(sockets.length,0);
  start();
  await settle();
  const hook = start('a',{mode:'webhook'});
  assert.ok(hook.ready);
  assert.equal(sockets[0].closed,1);
  await settle();
  assert.equal(sockets.length,1);
  start('b');
  await settle();
  bindings.clear();
  assert.equal(sockets[1].closed,1);
});

test('a stalled handshake or missing ACK closes the old socket and retries with bounded backoff', async t => {
  const {bindings, sockets, start} = fixture(t);
  start();
  await settle();
  t.mock.timers.tick(25000);
  assert.equal(sockets[0].closed,1);
  assert.equal(bindings.get('a').reconnecting,1);
  t.mock.timers.tick(2000);
  await settle();
  sockets[1].ready();
  t.mock.timers.tick(45000);
  t.mock.timers.tick(45000);
  assert.equal(sockets[1].closed,1);
  assert.equal(bindings.get('a').reconnecting,2);
  for(const delay of [4000,8000]) {
    t.mock.timers.tick(delay);
    await settle();
    sockets.at(-1).onclose();
  }
  assert.match(bindings.get('a').error,/中断/);
});
