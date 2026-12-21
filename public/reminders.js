// Reminders have their own write path. Updating one never replaces a textarea or its draft.
window.createReminders = function ({state, root, editable = false, createItemRow, dueLabel, schedule = () => {}}) {
  const scope = () => state.classId || state.class?.id;
  const current = () => scope() + ':' + state.selected;
  const md = date => date.slice(5).split('-').map(Number).join('月') + '日';
  const dates = item => md(item.assignedDate) + '布置' + (item.dueDate ? ' · ' + md(item.dueDate) + '上交' : '');
  let key, items = [], sequence = 0, dialog, subject, context, loading = false;
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  async function request(query, body) {
    const params = new URLSearchParams({class:scope(), date:state.selected, ...query});
    const options = body ? {
      method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
    } : {cache:'no-store'};
    try {
      const res = await fetch('/api/reminders?' + params, {...options, signal:AbortSignal.timeout(12000)});
      const data = await res.json();
      if (!res.ok) throw Error(data.error || '读取失败，请重试');
      return data;
    } catch (e) {
      if (e.name === 'Error') throw e;
      throw Error('暂时无法连接服务器，请刷新后核对引用情况。');
    }
  }
  const has = name => items.some(item => item.subject === name);
  async function change(item, visible) {
    const at = current();
    const result = await request({}, {
      subject:item.subject, id:item.id, date:state.selected, epoch:state.epoch, visible
    });
    if (current() !== at) return;
    ++sequence;
    key = at;
    items = result.items;
    draw();
  }
  function quote(item, editor, canRemove, index) {
    // Never put a reference in the editable rows collected by autosave.
    const line = make('div', editor ? 'li quoted-row' : 'li quoted-line', '');
    line.dataset.subject = item.subject;
    line.dataset.number = HomeworkDisplay.marker(item.content,index);
    const text = make('span',editor ? 'homework-item-input quote-content' : 'quote-content',item.content);
    text.title = '引用自' + dates(item);
    const content = editor ? line : make('span','','');
    if (!editor) line.append(content);
    content.append(text);
    if (item.dueDate) {
      const label = dueLabel(state.selected,item.dueDate);
      const due = make('span',editor ? 'due-btn has-due' : 'due-tag',label);
      due.title = item.dueDate + '上交';
      content.append(due);
    }
    if (canRemove) {
      const remove = make('button','item-icon-btn','×');
      remove.type = 'button';
      remove.title = '取消今天的引用，保留原作业';
      remove.setAttribute('aria-label','取消引用：' + item.content);
      remove.onclick = async () => {
        remove.disabled = true;
        try { await change(item,false); }
        catch (e) { remove.disabled = false; window.alert(e.message); }
      };
      line.append(remove);
    }
    return line;
  }
  function draw() {
    root.querySelectorAll('.quoted-row,.quoted-line').forEach(row => row.remove());
    const cards = [...root.querySelectorAll('[data-reminders]')];
    for (const card of cards) {
      if (card.dataset.continuation) continue;
      const name = card.dataset.reminders;
      const lists = cards.filter(c => c.dataset.reminders === name)
        .map(c => c.querySelector('.homework-items, .c-content'));
      const rows = items.filter(item => item.subject === name);
      const empty = lists[0].querySelector('.empty-note');
      if (empty) empty.hidden = !!rows.length;
      const editor = lists[0].classList.contains('homework-items');
      const canRemove = !!card.querySelector('.history-button');
      const existing = lists.flatMap(list => [...list.querySelectorAll('.homework-item-row, .li')]);
      if (editor && canRemove) {
        const input = existing[0]?.querySelector('textarea');
        if (rows.length && existing.length === 1 && input && !input.value &&
            !existing[0].dataset.dueDate && input !== document.activeElement) existing[0].remove();
        if (!rows.length && !existing.length) lists[0].append(createItemRow(name));
      }
      rows.forEach((item,i) => lists.at(-1).append(quote(item,editor,canRemove,existing.length+i)));
    }
    HomeworkDisplay.numberRows(root);
    schedule();
  }
  async function refresh() {
    const at = current(), n = ++sequence;
    if (!scope() || !state.selected) return;
    try {
      const data = await request({});
      if (n !== sequence || current() !== at) return;
      key = at;
      items = data.items;
      draw();
    } catch {
      if (current() === at && n === sequence) {
        key = null;
        root.querySelectorAll('.history-button').forEach(b => { b.title = '读取引用失败，点击重试'; });
      }
    }
  }
  function mount() {
    if (key !== current()) {
      items = [];
      key = current();
      refresh();
    }
    if (editable && state.selected === state.today) {
      for (const card of root.querySelectorAll('[data-reminders]')) {
        const name = card.dataset.reminders;
        if (state.subjectLocks?.locked.includes(name) || card.classList.contains('readonly-card')) continue;
        const add = card.querySelector('.add-homework-item');
        if (!add || add.disabled || card.dataset.continuation) continue;
        const actions = make('div','item-actions','');
        const open = make('button','history-button','”');
        open.type = 'button';
        open.title = '引用近期作业';
        open.setAttribute('aria-label',name + '：引用近期作业');
        open.onclick = () => show(name);
        add.setAttribute('aria-label','添加一项' + name + '作业');
        add.title = '添加一项' + name + '作业';
        add.textContent = '+';
        actions.append(add,open);
        card.querySelector('.c-top,.lab').append(actions);
      }
    }
    draw();
  }
  function show(name) {
    subject = name;
    context = current();
    dialog = document.createElement('dialog');
    dialog.className = 'panel history-dialog';
    dialog.setAttribute('aria-labelledby','history-title');
    dialog.innerHTML = `<header><h2 id="history-title"></h2><button type="button" class="btn sm">取消</button></header>
      <p class="hint">选一项加入今天的作业。上交日期不变，只收一次。</p>
      <div class="history-filter"><label>布置日期<input type="date"></label><button class="btn sm" type="button">最近</button></div>
      <p class="hint" role="status"></p><div class="history-list"></div>`;
    dialog.querySelector('h2').textContent = name + ' · 引用近期作业';
    dialog.querySelector('header button').onclick = () => dialog.close();
    dialog.oncancel = e => { if (loading) e.preventDefault(); };
    dialog.onclose = e => e.target.remove();
    const date = dialog.querySelector('input');
    date.max = new Date(Date.parse(state.today)-86400000).toISOString().slice(0,10);
    date.onchange = choices;
    dialog.querySelector('.history-filter button').onclick = () => { date.value = ''; choices(); };
    document.body.append(dialog);
    dialog.showModal();
    choices();
  }
  function busy(value) {
    loading = value;
    dialog.querySelectorAll('input,button').forEach(node => {node.disabled = value || !!node.dataset.selected;});
  }
  async function choices() {
    const status = dialog.querySelector('[role=status]');
    const list = dialog.querySelector('.history-list');
    const assigned = dialog.querySelector('input').value;
    list.replaceChildren();
    status.textContent = '正在读取…';
    busy(true);
    try {
      const data = await request({subject,assigned});
      if (context !== current()) return dialog.close();
      ++sequence;
      items = data.items;
      key = context;
      draw();
      const selected = new Set(items.map(item => item.id));
      const visible = data.choices;
      status.textContent = !visible.length ? '没有可引用的作业。已过上交日期的作业不再列出。' :
        visible.length === 200 ? '仅显示最近 200 项，可按布置日期查找。' : '';
      for (const item of visible) {
        const row = make('button','history-choice','');
        row.type = 'button';
        const text = make('span','','');
        text.append(make('small','',dates(item)),make('span','',item.content));
        const active = selected.has(item.id);
        if (active) row.dataset.selected = 'true';
        row.append(text,make('span','choice-action',active ? '已引用' : '引用'));
        row.onclick = async () => {
          if (context !== current()) return dialog.close();
          busy(true);
          try {
            await change(item,true);
            dialog.close();
          } catch (e) { status.textContent = e.message; }
          finally { busy(false); }
        };
        list.append(row);
      }
    } catch (e) { status.textContent = e.message; }
    finally { busy(false); }
  }
  function receive(payload) {
    if (payload.type==='state' || payload.type==='subjects' ||
        (payload.type==='reminders' && payload.date===state.selected) ||
        (payload.type==='day' && payload.date<state.selected)) refresh();
  }
  return {mount, receive, has};
};
