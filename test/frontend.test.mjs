import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const pages = ["admin.html", "classroom.html", "view.html"];
const scriptPages = [...pages, "login.html", "change-password.html"];

async function pageSource(name) {
  return readFile(new URL(`../public/${name}`, import.meta.url), "utf8");
}

test("inline browser scripts remain syntactically valid", async () => {
  for (const page of scriptPages) {
    const source = await pageSource(page);
    const scripts = [...source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length, `${page} should contain an inline script`);
    scripts.forEach((match, index) => assert.doesNotThrow(
      () => new vm.Script(match[1], { filename: `${page}:inline-${index + 1}` }),
      `${page} inline script ${index + 1} should parse`
    ));
  }
});

test("board balances ordered subjects by height and splits only between items", async () => {
  const [script, styles, viewer, classroom] = await Promise.all([
    pageSource("screen-fit.js"), pageSource("styles.css"), pageSource("view.html"), pageSource("classroom.html")
  ]);
  new vm.Script(script, { filename: "screen-fit.js" });
  const sandbox = { window: { addEventListener() {} } };
  vm.runInNewContext(script, sandbox);
  const { planColumns } = sandbox.window.HomeworkScreenFit;
  const card = (...rows) => ({ rows, base: 20, spacing: 4, size: 20 + rows.reduce((a, b) => a + b) + 4 * (rows.length - 1) });
  const seven = Array.from({ length: 7 }, () => card(40));
  const order = cards => Array.from(planColumns(cards, 220, 10), col => Array.from(col, p => p.index));
  assert.deepEqual(order(seven), [[0, 1, 2], [3, 4], [5, 6]]);
  assert.deepEqual(order([card(190), ...seven.slice(1)]), [[0], [1, 2, 3], [4, 5, 6]]);
  assert.deepEqual(order([...seven.slice(1), card(190)]), [[0, 1, 2], [3, 4, 5], [6]]);
  assert.deepEqual(order([card(20), card(20)]), [[0], [1], []]);
  assert.deepEqual(order([card(20)]), [[0], [], []]);
  const long = [card(50, 50, 50, 50, 50), card(40)];
  const parts = planColumns(long, 140, 5);
  assert.deepEqual(Array.from(parts.flat(), p => [p.index, p.start, p.end]),
    [[0, 0, 2], [0, 2, 4], [0, 4, 5], [1, 0, 1]]);
  assert.equal(planColumns([card(300)], 125, 5), null);
  const last = [...seven.slice(0, 6).map(() => card(10)), card(70, 70, 70)];
  assert.deepEqual(Array.from(planColumns(last, 200, 5).flat(), p => [p.index, p.start, p.end]).slice(-2),
    [[6, 0, 1], [6, 1, 3]]);
  const empty = { size: 50, base: 50, rows: [], spacing: 0 };
  assert.deepEqual(order([empty, card(20), empty]), [[0], [1], [2]]);
  const sample = [432, 107, 376, 107, 107, 107, 107].map(size => card(size - 20));
  const withSummary = planColumns(sample, 600, 7, true, 132);
  assert.deepEqual(Array.from(withSummary, col => Array.from(col, p => p.index)), [[0, 1], [2, 3], [4, 5, 6]]);
  const noRoom = planColumns([card(50, 50), card(100), card(50, 50)], 130, 5, true, 80);
  assert.equal(noRoom.flat().length, 3, "summary must never force an extra split");
  assert.doesNotMatch(styles, /grid-auto-flow: dense/);
  for (const source of [viewer, classroom]) {
    assert.match(source, /screen-fit\.js\?v=__APP_VERSION__/);
    assert.match(source, /HomeworkScreenFit\.create/);
    assert.doesNotMatch(source, /font-seg|hh-scale|applyScale/);
    assert.match(source, /subjectLockIndicator/);
  }
});

test("numbers follow each subject across column breaks and preserve typed prefixes", async () => {
  const sandbox = { window: {}, document: { addEventListener() {} } };
  vm.runInNewContext(await pageSource("board-tools.js"), sandbox);
  const { marker, numberRows, icon } = sandbox.window.HomeworkDisplay;
  const row = subject => {
    const input = { value: "完成练习册", getAttribute() {}, setAttribute() {} };
    return { dataset: { subject }, querySelector: () => input };
  };
  const rows = [row("语文"), row("语文"), row("语文"), row("数学")];
  const root = { querySelectorAll: () => rows };
  numberRows(root);
  assert.deepEqual(rows.map(r => r.dataset.number), ["1.", "2.", "3.", "1."]);
  rows.splice(1, 1);
  numberRows(root);
  assert.deepEqual(rows.map(r => r.dataset.number), ["1.", "2.", "1."]);
  assert.equal(rows[1].querySelector().value, "完成练习册");
  for (const prefix of ["1、", "2. ", "③", "4）"]) assert.equal(marker(prefix + "朗读", 0), "");
  assert.equal(marker("3.14 的近似值", 0), "1.");
  const subjects = ["语文", "数学", "英语", "物理", "化学", "历史", "道法", "生物", "地理"];
  assert.equal(new Set(subjects.map(icon)).size, 9);
  assert.equal(icon("<unknown>"), icon("其他"));
});

test("daily rotation follows the server calendar and fixed themes stay put", async () => {
  const sandbox = { window: {}, document: { addEventListener() {}, documentElement: { dataset: {} } } };
  vm.runInNewContext(await pageSource("board-tools.js"), sandbox);
  const { apply, colors } = sandbox.window.BoardColors;
  const theme = (mode, date) => {
    apply(mode, date);
    return sandbox.document.documentElement.dataset.palette;
  };
  assert.equal(theme("ocean", "2026-01-01"), "ocean");
  const days = Array.from({ length: 7 }, (_, i) => theme("daily", "2026-01-0" + (i + 1)));
  assert.ok(Object.keys(colors).length >= 5);
  assert.equal(new Set(days).size, Object.keys(colors).length);
  assert.equal(days[0], days[6]);
  for (const page of pages) assert.match(await pageSource(page), /board-tools\.js\?v=__APP_VERSION__/);
});

test("first-login and self-service password forms enforce the new policy", async () => {
  const [login, change, admin] = await Promise.all([
    pageSource("login.html"), pageSource("change-password.html"), pageSource("admin.html")
  ]);
  assert.match(login, /mustChangePassword/);
  assert.match(change, /current-password/);
  assert.match(change, /minlength="8"/);
  assert.match(admin, /data-p="password"/);
  assert.match(admin, /currentPassword, password/);
  assert.match(await pageSource("classroom.html"), /id="password-link"/);
});

test("classroom workspace uses one compact header and a protected maintenance entry", async () => {
  const classroom = await pageSource("classroom.html");
  assert.match(classroom, /class="topbar classroom-header"/);
  assert.match(classroom, /id="brand-name"/);
  assert.match(classroom, /id="workspace-title">作业登记/);
  assert.doesNotMatch(classroom, /登记今日各科作业/);
  assert.doesNotMatch(classroom, /class="brand-mark"/);
  assert.doesNotMatch(classroom, /<section class="hero">/);
  const view = await pageSource("view.html");
  for (const source of [classroom, view]) {
    assert.match(source, /class="topbar classroom-header"/);
    assert.match(source, /workspace-clock\.js/);
    assert.doesNotMatch(source, /id="chip-day"/);
  }
  assert.match(classroom, /#maintenance=/);
  assert.match(classroom, /history\.replaceState/);
});

test("admin account and class lifecycle controls are explicit and password-safe", async () => {
  const admin = await pageSource("admin.html");
  assert.match(admin, /data-archive=/);
  assert.match(admin, /永久删除/);
  assert.match(admin, /data-edit=/);
  assert.match(admin, /data-reset=/);
  assert.match(admin, /id="reset-pwd"[^>]*type="password"/);
  assert.match(admin, /data-p="class-detail"/);
  assert.doesNotMatch(admin, /data-p="account"/);
  assert.match(admin, /data-p="push" data-teacher-only/);
  assert.doesNotMatch(await pageSource("login.html"), /生成精美海报/);
  assert.doesNotMatch(admin, /创建 \/ 更新账号/);
});

test("entry workspaces expose structured rows and due-date controls", async () => {
  for (const page of ["admin.html", "classroom.html"]) {
    const source = await pageSource(page);
    assert.match(source, /className = "homework-item-row"/);
    assert.match(source, /data-offset="1">明天/);
    assert.match(source, /data-offset="2">后天/);
    assert.match(source, /baseItems/);
    assert.match(source, /items: snapshot\.items/);
  }
});

test("due labels compare board dates using Monday weeks including year and leap-day boundaries", async () => {
  const sandbox = { window:{}, document:{ addEventListener() {} } };
  vm.runInNewContext(await pageSource("board-tools.js"), sandbox);
  const { dueLabel } = sandbox.window.HomeworkDisplay;
  for (const [from,to,expected] of [
    ["2026-12-21",null,""], ["2026-12-21","2026-12-21","今"],
    ["2026-12-21","2026-12-22","明"], ["2026-12-21","2026-12-23","后"],
    ["2026-12-21","2026-12-27","周日"], ["2026-12-27","2026-12-28","下周一"],
    ["2026-12-26","2026-12-28","下周一"], ["2026-12-21","2027-01-03","下周日"],
    ["2026-12-21","2027-01-04","01.04交"], ["2026-12-01","2026-12-24","12.24交"],
    ["2028-02-27","2028-02-29","下周二"], ["2028-02-28","2028-03-01","后"]
  ]) assert.equal(dueLabel(from,to),expected,from+" to "+to);
});

test("read-only homework boards render compact due-date tags", async () => {
  for (const page of ["classroom.html", "view.html"]) {
    const source = await pageSource(page);
    assert.match(source, /dueLabel/);
    assert.match(source, /due-tag/);
  }
});

test("classroom and viewer expose the live today-due summary", async () => {
  const styles = await pageSource("styles.css");
  for (const page of ["classroom.html", "view.html"]) {
    const source = await pageSource(page);
    assert.match(source, /id="due-summary-btn"/);
    assert.match(source, /id="due-modal"/);
    assert.match(source, /\/api\/due-items/);
    assert.match(source, /昨日布置/);
    assert.match(source, /state\.dueOpen\) loadDueSummary\(\)/);
    assert.match(source, /setDueSummaryLayout/);
    assert.match(source, /--due-columns/);
  }
  assert.match(styles, /width: min\(1680px, 94vw\)/);
  assert.match(styles, /--due-copy-size: 28px/);
  assert.match(styles, /data-density="dense"/);
});

test("web pages preload only the small UI font and admin exposes QQ push settings", async () => {
  for (const page of scriptPages) {
    const source = await pageSource(page);
    assert.match(source, /LXGWWenKai-UI\.woff2/);
    assert.doesNotMatch(source, /preload[^>]+NotoSansSC-Regular\.woff2/);
    assert.doesNotMatch(source, /preload[^>]+LXGWWenKai-Regular\.woff2/);
  }
  const [styles, admin] = await Promise.all([pageSource("styles.css"), pageSource("admin.html")]);
  assert.match(styles, /font-family: "LXGW WenKai UI"/);
  assert.doesNotMatch(styles, /src: url\("\/fonts\/NotoSansSC-Regular\.woff2"\)/);
  assert.doesNotMatch(admin, /id="qq-(group-openid|app-secret|app-id)"/);
  const awaitedGroupScript = await pageSource("group-binding.js");
  assert.doesNotThrow(()=>new vm.Script(awaitedGroupScript));

  const workspace = await pageSource("admin-workspace.js");
  assert.doesNotThrow(() => new vm.Script(workspace));
  assert.match(admin, /admin-workspace\.js\?v=__APP_VERSION__/);
  assert.match(admin, /admin\.css\?v=__APP_VERSION__/);
  assert.match(workspace, /send-text/);
  assert.match(admin, /id="qq-assist"/);
  assert.match(admin, /id="qq-steps"/);
  assert.match(admin, /data-push-active/);
});

test("client upgrades use versioned assets and protect pending editor saves", async () => {
  for (const page of pages) {
    const source = await pageSource(page);
    assert.match(source, /styles\.css\?v=__APP_VERSION__/);
    assert.match(source, /sw\.js\?v=__APP_VERSION__/);
    assert.match(source, /observeAppVersion/);
  }
  for (const page of ["admin.html", "classroom.html"]) {
    const source = await pageSource(page);
    assert.match(source, /await flushPendingSave\(\)/);
    assert.match(source, /state\.dirty \|\| state\.saveInFlight/);
    assert.match(source, /persistDraft/);
  }
});

test("conflict review keeps independent subjects, handles deletion and lets users defer", async () => {
  const sandbox = { window:{} };
  vm.runInNewContext(await pageSource("editor-sync.js"), sandbox);
  const { reconcile } = sandbox.window.EditorSync;
  const row = (subject, content, dueDate) => ({ subject, content, dueDate });
  const baseItems = [row("语文","预习"),row("数学","练习")];
  const items = [row("语文","预习","2026-09-18"),row("数学","订正")];
  const current = { items:[row("数学","练习"),row("英语","跟读")] };
  const subjects = ["语文","数学","英语"];
  const merged = await reconcile({baseItems,items},current,subjects,(subject,_mine,remote)=>{
    assert.equal(subject,"语文");
    return remote;
  });
  assert.deepEqual(Array.from(merged,r=>r.content),["订正","跟读"]);
  assert.equal(await reconcile({baseItems,items},current,subjects,()=>null),null);
});
