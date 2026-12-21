/* global window, document, innerWidth, innerHeight */
// Exercise the real UI against a disposable loopback server and fake accounts.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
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
  await page.waitForURL('**/' + (username === '202415' ? 'classroom' : 'admin') + '.html');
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
  browser = await chromium.launch({executablePath:process.env.HH_BROWSER_PATH});
  const admin = await session('admin',pass,390,844);
  const entryPass = randomBytes(14).toString('hex');
  await admin.waitForSelector('#setup-card');
  await fits(admin);
  for (const [key,value] of Object.entries({ school:'测试学校', className:'202415班' })) {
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
  await teacher.click('#nav [data-p=classes]');
  await teacher.click('[data-reset="202415"]:has-text("设置密码")');
  await teacher.fill('#reset-pwd',entryPass);
  await teacher.fill('#reset-confirm',entryPass);
  await teacher.click('#confirm-reset');
  await teacher.waitForSelector('[data-reset="202415"]:has-text("重置密码")');
  await teacher.click('#nav [data-p=subjects]');
  await teacher.click('[aria-label="数学：设置 PIN"]');
  await teacher.fill('#subject-pin-input','638152');
  await teacher.click('.subject-pin-dialog [type=submit]');
  await teacher.waitForSelector('[aria-label="数学：重设 PIN"]');
  await teacher.click('#class-pin button');
  await teacher.fill('#subject-pin-input','638153');
  await teacher.click('.subject-pin-dialog [type=submit]');
  await teacher.waitForSelector('#class-pin button:has-text("重设")');
  await teacher.click('#nav [data-p=push]');
  await teacher.waitForSelector('#robot-info:has-text("扫码创建")');
  assert.equal(await teacher.locator('#robot-picker option').count(),0);
  await teacher.click('#robot-add');
  await teacher.waitForSelector('#robot-qr');
  await teacher.click('#robot-cancel');
  await teacher.click('#robot-add');
  await teacher.waitForSelector('#robot-qr');
  await teacher.waitForSelector('#robot-info:has-text("已授权")');
  await teacher.waitForSelector('#qq-invite');
  assert.doesNotMatch(await (await teacher.request.get('/api/qq/robots')).text(),/mock-scan-secret|890001/);
  const personalBot=await teacher.inputValue('#robot-picker');
  assert.ok(personalBot && personalBot!=='system');
  assert.equal(await teacher.inputValue('#qq-mode'),'websocket');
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
    Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from('mock-scan-secret'.repeat(2))
  ])});
  const hook = await fetch(url,{method:'POST',body:raw,headers:{'content-type':'application/json',
    'x-bot-appid':'890001','x-signature-timestamp':ts,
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
  await teacher.click('#qq-bind');
  await teacher.waitForSelector('#qq-command');
  await writeFile(path.join(dir,'mock-mention'),await teacher.inputValue('#qq-command'));
  await teacher.waitForSelector('#qq-bind:text("发送测试消息")');
  await teacher.click('#qq-bind');
  await teacher.waitForSelector('#qq-pin');
  await teacher.fill('#qq-pin',await readFile(path.join(dir,'test-receipt'),'utf8'));
  await teacher.click('#qq-bind');
  await teacher.waitForSelector('#qq-bound:text("已绑定")');
  assert.equal((await (await teacher.request.get('/api/qq/schedule')).json()).schedule.botId,personalBot);
  const other=await admin.request.post('/api/classes',{data:{name:'202416班'}});
  assert.equal(other.status(),200);
  await admin.click('#nav [data-p=classes]');
  await admin.click('#robot-admin summary');
  await admin.waitForSelector('#robot-feedback:has-text("个人机器人 1")');
  const otherRow=admin.locator('#robot-list tr').filter({hasText:'202416班'});
  assert.match(await otherRow.innerText(),/未绑定/);
  assert.doesNotMatch(await otherRow.innerText(),/系统机器人/);
  for (const width of [1440,1024,768,390,320]) {
    await admin.setViewportSize({width,height:900});
    await fits(admin);
    if (process.env.HH_CAPTURE) await admin.locator('#robot-admin').screenshot({path:path.join(process.env.HH_CAPTURE,'robot-'+width+'.png')});
  }
  await admin.click('#robot-systems button');
  await admin.waitForSelector('#robot-systems',{state:'hidden'});
  assert.equal((await (await teacher.request.get('/api/qq/schedule')).json()).schedule.botId,personalBot);
  await otherRow.locator('[data-grant]').click();
  await admin.selectOption('#robot-manager','headteacher');
  await admin.click('#robot-save');
  await otherRow.getByText('headteacher').waitFor();
  await otherRow.locator('[data-grant]').click();
  await admin.click('#robot-revoke');
  await otherRow.getByText('设置代管').waitFor();
  await admin.setViewportSize({width:1440,height:900});
  const otherId=(await other.json()).class.id;
  await put('day?class='+otherId,{items:[{subject:'数学',content:'示例作业'}]});
  const failed=await admin.request.post('/api/wecom/send-text?class='+otherId,{data:{}});
  assert.equal(failed.status(),400);
  await admin.click('#nav [data-p=home]');
  await admin.click('#clear-alerts');
  await admin.waitForSelector('#failure-note',{state:'hidden'});
  await admin.waitForSelector('#overview:has-text("异常已处理")');
  console.log('Mock connector QR, cancellation, personal bot and school inventory passed');
  await teacher.context().close();
  console.log('Head teacher PIN settings passed');
  const page = await session('202415',entryPass,1366,768);
  const chinese = page.locator('[data-subject="语文"] textarea').first();
  await chinese.waitFor();
  await page.waitForSelector('.workspace-clock[datetime]');
  const math = page.locator('[data-reminders="数学"]').first();
  for (const width of [1920,1366,1024,900,390,320]) {
    await page.setViewportSize({width,height:768});
    await page.evaluate(()=>new Promise(resolve=>globalThis.requestAnimationFrame(()=>globalThis.requestAnimationFrame(()=>resolve()))));
    const centers=await math.locator('.c-pill,.subject-pin-button,.add-homework-item,.history-button').evaluateAll(nodes=>nodes.map(node=>{
      const box=node.getBoundingClientRect();
      return box.top+box.height/2;
    }));
    assert.equal(centers.length,4);
    assert.ok(Math.max(...centers)-Math.min(...centers)<=1, width+'px '+centers);
  }
  await page.setViewportSize({width:1366,height:768});
  await page.click('[aria-label="数学：引用近期作业"]');
  await page.waitForSelector('.history-choice');
  if (process.env.HH_CAPTURE) await page.locator('.history-dialog').screenshot({path:path.join(process.env.HH_CAPTURE,'history.png')});
  await page.click('.history-choice:has-text("口算练习")');
  await page.waitForSelector('.quoted-row[data-number="1."]:has-text("口算练习")');
  assert.equal(await math.locator('textarea').count(),0);
  if (process.env.HH_CAPTURE) await page.locator('[data-reminders="数学"]').first().screenshot({path:path.join(process.env.HH_CAPTURE,'history-card.png')});
  // Mixing a new item with a reference must never copy the reference into the saved day.
  await math.locator('.add-homework-item').click();
  await math.locator('textarea').fill('完成练习册');
  await page.waitForSelector('#status:text("已同步")');
  assert.deepEqual((await state()).days[today].items.map(item=>item.content),['完成练习册']);
  await math.locator('.quoted-row[data-number="2."]').waitFor();
  if (process.env.HH_CAPTURE) await math.screenshot({path:path.join(process.env.HH_CAPTURE,'mixed.png')});
  const nextMonday = 7 - (new Date(today).getUTCDay()+6)%7;
  const after = days => new Date(Date.parse(today)+days*86400000).toISOString().slice(0,10);
  const later = after(nextMonday+7);
  const labels = ['下周一',later.slice(5).replace('-','.')+'交','今'];
  await put('day',{items:[
    {subject:'数学',content:'完成练习册',dueDate:after(nextMonday)},
    {subject:'数学',content:'订正错题',dueDate:later}
  ]});
  const checkLabels = async card => {
    await card.locator('.due-btn.has-due').nth(2).waitFor();
    assert.deepEqual(await card.locator('.due-btn.has-due').allTextContents(),labels);
    const offsets = await card.locator('.due-btn.has-due').evaluateAll(nodes=>nodes.map(node=>{
      const text = node.parentElement.querySelector('.homework-item-input');
      const style = window.getComputedStyle(text);
      const firstLine = text.getBoundingClientRect().top + parseFloat(style.borderTopWidth)
        + parseFloat(style.paddingTop) + parseFloat(style.lineHeight)/2;
      const rect = node.getBoundingClientRect();
      return Math.abs(rect.top+rect.height/2-firstLine);
    }));
    assert.ok(offsets.every(offset=>offset<=1),JSON.stringify(offsets));
  };
  await checkLabels(math);
  if (process.env.HH_CAPTURE) await math.screenshot({path:path.join(process.env.HH_CAPTURE,'due-labels.png')});
  const reminderBoard=await admin.context().newPage();
  await reminderBoard.goto('/c/default');
  await reminderBoard.waitForSelector('.quoted-line:has-text("口算练习")',{timeout:5000});
  const mathBoard = reminderBoard.locator('[data-reminders="数学"]').first();
  assert.deepEqual(await mathBoard.locator('.due-tag').allTextContents(),labels);
  if (process.env.HH_CAPTURE) await mathBoard.screenshot({path:path.join(process.env.HH_CAPTURE,'due-board.png')});
  assert.equal((await (await page.request.get('/api/due-items')).json()).items.length,1);
  await admin.click('#nav [data-p=entry]');
  await admin.waitForSelector('.quoted-row:has-text("口算练习")');
  const mathAdmin = admin.locator('[data-reminders="数学"]').first();
  await checkLabels(mathAdmin);
  await admin.click('[aria-label="数学：引用近期作业"]');
  await admin.setViewportSize({width:375,height:760});
  const dialog=admin.locator('.history-dialog');
  assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  if (process.env.HH_CAPTURE) await dialog.screenshot({path:path.join(process.env.HH_CAPTURE,'history-mobile.png')});
  await admin.setViewportSize({width:1440,height:900});
  assert.equal(await admin.locator('.history-choice:disabled:has-text("已引用")').count(),1);
  await admin.click('.history-dialog header button');
  await admin.click('[aria-label="取消引用：口算练习"]');
  await reminderBoard.waitForSelector('.quoted-line',{state:'detached',timeout:5000});
  await reminderBoard.close();
  await put('day',{items:[]});
  await page.waitForFunction(()=>document.querySelector('[data-subject="数学"] textarea')?.value==='');
  assert.equal((await (await page.request.get('/api/due-items')).json()).items.length,1);
  console.log('Classroom reminders, live board, removal and single due item passed');
  // Drive the actual sync path with a simulated server minute boundary.
  let minute=34;
  await page.route('**/api/meta',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,json:{...await response.json(),timezone:'UTC',serverTime:Date.UTC(2026,11,21,7,minute,10)}});
  });
  const syncClock=async label=>{
    await page.evaluate(()=>window.dispatchEvent(new window.Event('online')));
    await page.waitForFunction(expected=>document.querySelector('.workspace-clock').dateTime===expected,label);
  };
  await page.emulateMedia({reducedMotion:'no-preference'});
  await syncClock('07:34');
  await page.waitForSelector('.clock-flap',{state:'detached'});
  const before=await page.locator('.workspace-clock').boundingBox();
  minute++;
  await syncClock('07:35');
  assert.equal(await page.locator('.clock-flap').count(),1);
  assert.deepEqual(await page.locator('.workspace-clock').boundingBox(),before);
  await page.waitForSelector('.clock-flap',{state:'detached'});
  await page.emulateMedia({reducedMotion:'reduce'});
  minute++;
  await syncClock('07:36');
  assert.equal(await page.locator('.clock-flap').count(),0);
  await page.unroute('**/api/meta');
  await page.emulateMedia({reducedMotion:'no-preference'});
  for (const width of [1920,1366,1280,1024,768,390,320]) {
    await page.setViewportSize({width,height:768});
    await fits(page);
    const heading=await page.evaluate(()=>{
      const title=document.querySelector('.classroom-heading h1');
      const clock=document.querySelector('.workspace-clock');
      return {same:window.getComputedStyle(clock).fontSize===window.getComputedStyle(title).fontSize,
        text:clock.textContent,clipped:title.scrollWidth>title.clientWidth+1};
    });
    assert.match(heading.text,/^\d{2}:\d{2}$/);
    assert.ok(heading.same);
    if (process.env.HH_CAPTURE) await page.locator('.classroom-header').screenshot({path:path.join(process.env.HH_CAPTURE,'clock-'+width+'.png')});
    assert.ok(!heading.clipped,'heading clipped at '+width);
  }
  await page.setViewportSize({width:1366,height:768});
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
  await page.waitForFunction(()=>window.navigator.onLine===false);
  await chinese.fill('离线编辑后重开');
  await page.waitForSelector('#status:text("离线暂存")');
  const storageState = {
    cookies:await page.context().cookies(),
    origins:[{origin:baseURL,localStorage:await page.evaluate(()=>Object.entries(localStorage).map(([name,value])=>({name,value})))}]
  };
  assert.ok(storageState.origins[0].localStorage.some(i=>i.name.startsWith('homework-draft:v3:202415:')));
  // Unload while still offline. Closing Chromium's context directly can restore
  // connectivity before pagehide and legitimately trigger a final online sync.
  assert.equal((await state()).days[today].entries.语文,'本机作业');
  await page.goto('about:blank');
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
