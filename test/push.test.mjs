import assert from 'node:assert/strict';
import test from 'node:test';
import { createTextSender, formatHomeworkText, splitText } from '../lib/push.mjs';

test('QQ shows individual deadlines without changing other channels',()=>{
  const rows=[{subject:'数学',content:'练习',dueDate:'2027-01-02'},{subject:'数学',content:'复习'}];
  const args=['2026-12-22',['数学'],rows];
  assert.match(formatHomeworkText(...args,true),/①练习（1月2日上交）\n②复习\n/);
  assert.doesNotMatch(formatHomeworkText(...args),/上交/);
});

test('text notices follow configured subject order and saved item order', () => {
  const items = [
    { subject: '语文', content: '预习课文', sortOrder: 1 },
    { subject: '数学', content: '完成练习', sortOrder: 0 },
    { subject: '语文', content: '背诵课文', sortOrder: 0 }
  ];
  const message = formatHomeworkText('2026-12-03', ['数学', '英语', '语文'], items);
  assert.equal(message, '12月3日作业\n\n数学：\n①完成练习\n\n语文：\n①背诵课文\n②预习课文\n\n今日事今日毕');
});

test('a day without visible nonblank homework has no push text', () => {
  assert.equal(formatHomeworkText('2026-12-03', ['数学'], [
    { subject: '数学', content: '  \t' },
    { subject: '已停用学科', content: '旧作业' }
  ]), '');
});

test('UTF-8 splitting preserves the full text and whole characters', () => {
  const text = '🙂作业'.repeat(700);
  const parts = splitText(text, 2000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every(part => Buffer.byteLength(part) <= 2000));
  assert.equal(parts.join(''), text);
});

test('QQ uses text messages and keeps the authorization token scoped to the bot credentials', async () => {
  const requests = [];
  const send = createTextSender(async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body, headers: options.headers });
    return Response.json(url.includes('/app/') ? { access_token: 'token-' + body.clientSecret } : { id: 'message' });
  });
  const base = { appId: '12345', appSecret: 'one', groupOpenid: 'group_12345' };
  await send('qq', base, '今日作业');
  await send('qq', base, '临时通知');
  await send('qq', { ...base, appSecret: 'two' }, '另一条通知');
  assert.equal(requests.length, 5);
  assert.equal(requests[1].url, 'https://api.bot.qq.com/v2/groups/group_12345/messages');
  assert.deepEqual(requests[1].body, { msg_type: 0, content: '今日作业' });
  assert.equal(requests[2].headers.authorization, 'QQBot token-one');
  assert.equal(requests[4].headers.authorization, 'QQBot token-two');
});

test('WeCom sends plain text and reports delivery when a later segment fails', async () => {
  let requests = 0;
  const send = createTextSender(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.msgtype, 'text');
    assert.ok(Buffer.byteLength(payload.text.content) <= 2048);
    return Response.json({ errcode: requests++ === 0 ? 0 : 45009 });
  });
  const result = await send('wecom', { webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test' }, '语'.repeat(1000));
  assert.equal(result.ok, false);
  assert.equal(result.sent, 1);
  assert.equal(result.total, 2);
  assert.match(result.error, /45009/);
});
