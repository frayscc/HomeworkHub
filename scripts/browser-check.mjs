/* global document, innerWidth, innerHeight */
// Exercise the real UI against a disposable loopback server and fake accounts.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

const dir = await mkdtemp(path.join(tmpdir(), 'hh-browser-'));
const pass = randomBytes(16).toString('hex');
const port = 20000 + Math.floor(Math.random()*20000);
const baseURL = 'http://127.0.0.1:' + port;
const qqSecret = randomBytes(16).toString('hex');
const proc = spawn(process.execPath, ['--import','./scripts/mock-qq.mjs','server.mjs'], {
  env: { QQ_BOT_APP_ID:'123456', QQ_BOT_APP_SECRET:qqSecret, HOST:'127.0.0.1', PORT:String(port), DATA_DIR:dir, COOKIE_SECURE:'0', ADMIN_PASSWORD:pass, TZ:'Asia/Shanghai' },
  stdio:['ignore','ignore','inherit']
});
let browser;
const errors = [];
async function session(username, password, width, height) {
  const context = await browser.newContext({ baseURL, serviceWorkers:'block', viewport:{ width,height } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  page.on('dialog', d => d.accept());
  await page.goto('/login.html');
  await page.fill('#username', username);
  await page.fill('#password', password);
  await page.click('#login-btn');
  await page.waitForURL('**/' + (username === 'entry' ? 'classroom' : 'admin') + '.html');
  return page;
}
async function fits(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
}
try {
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) throw Error('Test server exited early');
    if (await fetch(baseURL+'/healthz').then(r => r.ok).catch(() => false)) break;
    await wait(50);
  }
  browser = await chromium.launch();
  const admin = await session('admin',pass,390,844);
  const entryPass = randomBytes(14).toString('hex');
  await admin.waitForSelector('#setup-card');
  await fits(admin);
  for (const [key,value] of Object.entries({ school:'测试学校', className:'七年级三班', username:'entry', password:entryPass })) {
    await admin.fill('#setup-form [name='+key+']',value);
  }
  await admin.click('#setup-form button');
  await admin.waitForSelector('#overview [data-work]');
  await admin.waitForSelector('#setup-card',{state:'hidden'});
  await fits(admin);
  console.log('Mobile setup passed');
  await admin.setViewportSize({width:1440,height:900});
  await admin.click('#demo-toggle');
  await admin.waitForSelector('#demo-toggle:text("清理演示班")');
  await admin.click('#demo-toggle');
  await admin.waitForSelector('#demo-toggle:text("创建演示班")');
  const state = async () => (await admin.request.get('/api/state')).json();
  const { today, subjects } = await state();
  const put = async (route, data) => {
    const res = await admin.request.put('/api/'+route,{data:{date:today,...data}});
    assert.equal(res.status(),200,route);
  };
  const yesterday = new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
  await put('day',{ date:yesterday, items:[{subject:'数学',content:'口算练习',dueDate:today}] });
  const teacherPass = randomBytes(14).toString('hex');
  const createTeacher = await admin.request.post('/api/users',{data:{
    username:'headteacher', role:'teacher', classId:'default', password:teacherPass, mustChangePassword:false
  }});
  assert.equal(createTeacher.status(),200);
  const teacher = await session('headteacher',teacherPass,1366,768);
  await teacher.click('#nav [data-p=subjects]');
  await teacher.click('[aria-label="数学：设置 PIN"]');
  await teacher.fill('#subject-pin-input','638152');
  await teacher.click('.subject-pin-dialog [type=submit]');
  await teacher.waitForSelector('[aria-label="数学：重设 PIN"]');
  await teacher.click('#nav [data-p=push]');
  await teacher.waitForSelector('#qq-invite');
  assert.equal(await teacher.inputValue('#qq-mode'),'websocket');
  assert.equal(await teacher.locator('#qq-bot').innerText(),'模拟机器人');
  await teacher.setViewportSize({width:390,height:844});
  await fits(teacher);
  await teacher.click('#qq-mode-label summary');
  await teacher.selectOption('#qq-mode','webhook');
  await teacher.click('#qq-bind');
  await teacher.waitForSelector('#qq-command');
  const content = await teacher.inputValue('#qq-command');
  const url = baseURL+'/api/qq/webhook';
  const raw = JSON.stringify({ op:0,t:'GROUP_AT_MESSAGE_CREATE',d:{ content,group_openid:'QQ_TEST_GROUP' } });
  const ts = String(Math.floor(Date.now()/1000));
  const signingKey = createPrivateKey({format:'der',type:'pkcs8',key:Buffer.concat([
    Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from(qqSecret)
  ])});
  const hook = await fetch(url,{method:'POST',body:raw,headers:{'content-type':'application/json',
    'x-bot-appid':'123456','x-signature-timestamp':ts,
    'x-signature-ed25519':sign(null,Buffer.from(ts+raw),signingKey).toString('hex')}});
  assert.equal(hook.status,200);
  await teacher.waitForSelector('#qq-bind:text("发送测试消息")');
  assert.equal((await (await teacher.request.get('/api/qq/schedule')).json()).schedule.bound,false);
  await teacher.click('#qq-bind');
  await teacher.waitForSelector('#qq-pin');
  await teacher.fill('#qq-pin',await readFile(path.join(dir,'test-receipt'),'utf8'));
  await teacher.click('#qq-bind');
  await teacher.waitForSelector('#qq-bound:text("已绑定")');
  assert.equal(await teacher.innerText('#qq-group'),'模拟班级群');
  await fits(teacher);
  await teacher.click('#qq-test');
  await teacher.waitForSelector('#qq-result:has-text("QQ 已返回")');
  await teacher.click('#qq-unlink');
  await teacher.waitForSelector('#qq-bound:text("等待入群")');
  console.log('Head teacher QQ binding, test and unlink passed with simulated QQ');
  await admin.click('#nav [data-p=classes]');
  await admin.click('#qm-admin summary');
  await admin.waitForSelector('#qm-enabled');
  await admin.check('#qm-enabled');
  await admin.fill('#qm-key','mock-qmsg-key');
  await admin.fill('#qm-link','https://qun.qq.com/mock');
  await admin.click('#qm-save');
  await admin.waitForSelector('#qm-feedback:has-text("已保存")');
  await teacher.selectOption('#qm-provider','qmsg');
  await teacher.click('#qm-reload');
  await teacher.fill('#qm-group','7654321');
  await teacher.click('#qm-apply');
  await teacher.waitForSelector('#qm-request:has-text("7654321")');
  await fits(teacher);
  await admin.click('#qm-refresh');
  await admin.click('#qm-rows button:has-text("发送口令")');
  await admin.waitForSelector('#qm-feedback:has-text("排队")');
  await admin.setViewportSize({width:390,height:844});
  await fits(admin);
  await teacher.waitForSelector('#qm-pin',{timeout:14000});
  await teacher.fill('#qm-pin',await readFile(path.join(dir,'qmsg-receipt'),'utf8'));
  await teacher.click('#qm-confirm');
  await teacher.waitForSelector('#qm-status:text("已绑定")');
  await fits(teacher);
  const qqPanel=teacher.locator('[data-channel="qq"]');
  await qqPanel.locator('[data-push-content]').fill('练习 P82，第12题，F=ma');
  await qqPanel.locator('[data-push-action="notice"]').click();
  await teacher.waitForSelector('#preview-meta:has-text("连续数字")');
  await teacher.click('#preview-confirm');
  await teacher.waitForSelector('#preview-result:has-text("排队")');
  await teacher.click('#preview-dialog [data-dismiss]');
  await teacher.waitForSelector('#qm-last:has-text("发送成功")',{timeout:16000});
  await teacher.click('#qm-unlink');
  await teacher.waitForSelector('#qq-bound:text("等待入群")');
  await admin.setViewportSize({width:1440,height:900});
  console.log('Qmsg mock approval and group verification passed');
  await teacher.context().close();
  console.log('Head teacher PIN settings passed');
  const page = await session('entry',entryPass,1366,768);
  const chinese = page.locator('[data-subject="语文"] textarea').first();
  await chinese.waitFor();
  assert.ok(await page.isHidden('#logout-btn'));
  await page.waitForSelector('button.subject-pin-button');
  // Keep an actual Chromium IME session open beyond the autosave debounce.
  const ime = await page.context().newCDPSession(page);
  await chinese.focus();
  await ime.send('Input.imeSetComposition',{text:"zuo'ye",selectionStart:6,selectionEnd:6});
  await put('day',{entries:{数学:'口算练习'}});
  await wait(3000);
  assert.ok(!(await state()).days[today]?.entries?.语文);
  assert.ok(!await page.evaluate(()=>Object.values(localStorage).some(v=>v.includes("zuo'ye"))));
  await put('subject-locks',{action:'lock',subject:'数学'});
  await wait(1000);
  assert.ok(await chinese.evaluate(el=>el===document.activeElement));
  await ime.send('Input.insertText',{text:'作业'});
  await page.waitForSelector('#status:text("已同步")');
  assert.equal((await state()).days[today].entries.语文,'作业');
  assert.equal(await chinese.inputValue(),'作业');
  assert.equal((await state()).days[today].entries.数学,'口算练习');
  await ime.detach();
  await put('subject-locks',{action:'unlock',subject:'数学',pin:'638152'});
  await put('day',{items:[]});
  await page.waitForFunction(()=>document.querySelector('[data-subject="语文"] textarea')?.value==='');
  console.log('IME composition, remote subject lock and committed Chinese text passed');
  await page.click('#fullscreen-toggle');
  await page.waitForFunction(() => !!document.fullscreenElement);
  await page.click('#fullscreen-toggle');
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.click('#due-summary-btn');
  await page.waitForSelector('.due-summary-item:has-text("口算练习")');
  await page.keyboard.press('Escape');
  await page.context().setOffline(true);
  await chinese.fill('本机作业');
  await page.waitForSelector('#status:text("离线暂存")');
  await put('day',{ entries:{语文:'远端作业', 数学:'异地更新'} });
  await page.context().setOffline(false);
  await page.click('.sync-dialog [value=later]');
  await page.click('#sync-notice button');
  await page.click('.sync-dialog [value=local]');
  await page.waitForSelector('#status:text("已同步")');
  const { entries } = (await state()).days[today];
  assert.equal(entries.语文,'本机作业');
  assert.equal(entries.数学,'异地更新');
  assert.equal(await page.locator('[data-subject="数学"] textarea').first().inputValue(),'异地更新');
  console.log('Demo, kiosk, fullscreen, due list, offline conflict and retry passed');
  // Block the write even if Chromium restores connectivity while closing this context.
  await page.route('**/api/day*',route=>route.abort('internetdisconnected'));
  await page.context().setOffline(true);
  await chinese.fill('离线编辑后重开');
  await page.waitForSelector('#status:text("离线暂存")');
  const storageState = {
    cookies:await page.context().cookies(),
    origins:[{origin:baseURL,localStorage:await page.evaluate(()=>Object.entries(localStorage).map(([name,value])=>({name,value})))}]
  };
  assert.ok(storageState.origins[0].localStorage.some(i=>i.name.startsWith('homework-draft:v3:entry:')));
  await page.context().close();
  assert.equal((await state()).days[today].entries.语文,'本机作业');
  // Restore one browser profile under another login before reopening as the original user.
  const entryContext = await browser.newContext({baseURL,storageState:{
    ...storageState,cookies:await admin.context().cookies()
  }});
  const board = await entryContext.newPage();
  await board.goto('/classroom.html');
  await board.waitForSelector('textarea');
  assert.equal(await board.locator('[data-subject="语文"] textarea').first().inputValue(),'本机作业');
  await board.close();
  await entryContext.clearCookies();
  await entryContext.addCookies(storageState.cookies);
  const reopened = await entryContext.newPage();
  await reopened.goto('/classroom.html');
  await reopened.waitForFunction(() => !Object.keys(localStorage).some(k=>k.startsWith('homework-draft:')));
  assert.equal((await state()).days[today].entries.语文,'离线编辑后重开');
  await reopened.close();
  const items = subjects.map((subject,i) => ({subject,content:i===0?'阅读课文，摘抄好词好句。'.repeat(8):'完成本课练习'}));
  await put('day',{items});
  const viewer = await admin.context().newPage();
  viewer.setDefaultTimeout(5000);
  viewer.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
  await viewer.setViewportSize({width:1280,height:720});
  await viewer.goto("/c/default");
  await viewer.waitForSelector('.board-column .li');
  for (const [width,height] of [[1280,720],[1366,768],[1920,1080],[2560,1440]]) {
    await viewer.setViewportSize({width,height});
    await fits(viewer);
    await viewer.waitForFunction(() => document.querySelectorAll('.board-column').length===3 &&
      document.querySelectorAll('.li').length===7 && document.documentElement.scrollHeight <= innerHeight+1);
  }
  await put('day',{items:Array.from({length:200},(_,i)=>({subject:subjects[Math.floor(i/30)],content:'练习第'+i+'题'}))});
  await viewer.waitForFunction(() => document.querySelectorAll('.li').length === 200);
  await viewer.locator('.li').last().scrollIntoViewIfNeeded();
  assert.match(await viewer.locator('.li').last().innerText(),/199/);
  // Simulate the next server day without changing the system clock.
  const nextDay = new Date(Date.parse(today)+86400000).toISOString().slice(0,10);
  await viewer.route('**/api/meta', async route => {
    const response = await route.fetch();
    await route.fulfill({response,json:{...await response.json(),today:nextDay}});
  });
  await viewer.route('**/api/state*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.today = nextDay;
    data.days[nextDay] = {entries:{语文:'跨日检查'},items:[{subject:'语文',content:'跨日检查',sortOrder:0}]};
    await route.fulfill({response,json:data});
  });
  await viewer.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await viewer.waitForSelector('.li:has-text("跨日检查")');
  console.log('Simulated server midnight passed');
  await viewer.close();
  console.log('Isolated drafts, reload, 4 screen sizes and 200 visible items passed');
  await admin.click('#nav [data-p=backups]');
  await admin.click('#backup-now');
  await admin.waitForSelector('[data-restore]');
  await put('day',{items:[]});
  await admin.click('[data-restore]');
  await admin.fill('#restore-password',pass);
  await admin.check('#restore-form input[type=checkbox]');
  await admin.click('#restore-form .primary');
  await admin.waitForURL('**/login.html');
  assert.deepEqual(errors,[]);
  console.log('Graphical backup and restore passed');
} finally {
  await browser?.close();
  if (proc.exitCode === null) {
    const done = new Promise(resolve=>proc.once('exit',resolve));
    proc.kill();
    await done;
  }
  await rm(dir,{recursive:true,force:true});
}
