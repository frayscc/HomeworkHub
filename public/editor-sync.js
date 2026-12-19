// The same merge rules and recovery controls apply to both editors.
(() => {
  const bySubject = (items, subject) => items.filter(item => item.subject === subject);
  const signature = items => JSON.stringify(items.map(i => [i.content, i.dueDate || null]));
  function changed(a, b, subjects) {
    return subjects.some(s => signature(bySubject(a,s)) !== signature(bySubject(b,s)));
  }
  function describe(items) {
    return items.map(i => i.content + (i.dueDate ? " （" + i.dueDate + " 交）" : "")).join("\n") || "（空）";
  }
  function choose(subject, local, remote) {
    return new Promise(resolve => {
      const dialog = document.createElement("dialog");
      dialog.className = "sync-dialog";
      dialog.innerHTML = '<h3></h3><p>两台设备都改过这一科。请选择要保存的版本，其他学科会分别合并。</p>' +
        '<strong>本机草稿</strong><pre></pre><strong>服务器</strong><pre></pre>' +
        '<form method="dialog"><button value="later" autofocus>稍后处理</button><button value="remote">采用服务器</button><button value="local">保留本机</button></form>';
      dialog.querySelector("h3").textContent = "核对" + subject + "作业";
      const blocks = dialog.querySelectorAll("pre");
      blocks[0].textContent = describe(local);
      blocks[1].textContent = describe(remote);
      dialog.onclose = () => {
        dialog.remove();
        resolve(dialog.returnValue === "local" ? local : dialog.returnValue === "remote" ? remote : null);
      };
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  async function reconcile(snapshot, current, subjects, ask = choose) {
    const result = [];
    for (const subject of subjects) {
      const base = signature(bySubject(snapshot.baseItems, subject));
      const local = bySubject(snapshot.items, subject);
      const remote = bySubject(current.items || [], subject);
      const mine = signature(local), theirs = signature(remote);
      const selected = mine === base || mine === theirs ? remote :
        theirs === base ? local : await ask(subject, local, remote);
      if (!selected) return null;
      result.push(...selected);
    }
    return result;
  }
  function notice(message, action, handler) {
    document.getElementById("sync-notice")?.remove();
    if (!message) return;
    const box = document.createElement("div");
    box.id = "sync-notice";
    box.setAttribute("role", "status");
    box.textContent = message;
    const button = document.createElement("button");
    button.textContent = action;
    button.onclick = () => { box.remove(); handler(); };
    box.append(button);
    document.body.append(box);
  }
  function exportDraft(snapshot) {
    const entries = Object.entries(snapshot.entries || {}).filter(([,v]) => v);
    const text = [snapshot.date, ...entries.map(([subject, value]) =>
      subject + "\n" + (snapshot.items ? describe(bySubject(snapshot.items, subject)) : value))].join("\n\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], {type:"text/plain;charset=utf-8"}));
    link.download = "作业草稿-" + snapshot.date + ".txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
  function retryDelay(state, ok) {
    state.retryDelay = ok ? 0 : Math.min((state.retryDelay || 1000) * 2, 30000);
    return state.retryDelay || 200;
  }
  window.EditorSync = { changed, reconcile, notice, exportDraft, retryDelay };
})();
