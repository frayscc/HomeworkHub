(() => {
  const dialog = document.createElement("dialog");
  dialog.className = "subject-pin-dialog panel";
  dialog.innerHTML = `
    <form class="stack">
      <h2 id="subject-pin-title"></h2>
      <label for="subject-pin-input">PIN（6–12 位数字）</label>
      <input class="text-input" id="subject-pin-input" type="password" inputmode="numeric"
        autocomplete="off" pattern="[0-9]{6,12}" minlength="6" maxlength="12" required>
      <p class="save-hint" role="status"></p>
      <div class="field-row">
        <button type="submit" class="btn primary">确认</button>
        <button type="button" class="btn" data-cancel>取消</button>
      </div>
    </form>`;
  dialog.setAttribute("aria-labelledby", "subject-pin-title");
  document.body.appendChild(dialog);
  const form = dialog.querySelector("form");
  const input = dialog.querySelector("input");
  const hint = dialog.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  let task;
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => { input.value = ""; task = null; });

  async function send(request, pin) {
    const res = await fetch("/api/subject-locks" + request.query, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: request.subject, action: request.action, date: request.date, pin })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "操作失败。");
    return data.subjectLocks;
  }

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled || !task) return;
    const request = task;
    const pin = input.value;
    input.value = "";
    submit.disabled = true;
    try {
      const locks = await send(request, pin);
      if (task !== request) return;
      dialog.close();
      request.done(locks);
    } catch (error) {
      if (task === request) {
        hint.textContent = error.message;
        input.focus();
      }
    } finally {
      submit.disabled = false;
    }
  });

  window.HomeworkSubjectLock = {
    button({ action, subject, label, ...options }) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn sm subject-pin-button";
      button.textContent = label;
      button.setAttribute("aria-label", subject + "：" + label);
      if (action !== "configure" && action !== "configureClass") subjectLockIndicator(subject, action === "unlock" ? "locked" : "open", button);
      const request = { action, subject, ...options };
      button.onclick = async () => {
        if (action === "lock") {
          if (button.disabled) return;
          button.disabled = true;
          button.lastElementChild.textContent = "正在锁定…";
          try {
            if (!await request.before()) throw new Error("作业尚未保存，请先处理保存提示。");
            if (!request.isCurrent()) return;
            const locks = await send(request);
            if (request.isCurrent()) request.done(locks);
          } catch (error) {
            if (request.isCurrent()) request.onError(error.message);
          } finally {
            button.disabled = false;
            button.lastElementChild.textContent = label;
          }
          return;
        }
        task = request;
        const actions = { configureClass: "设置 PIN", configure: "设置 PIN", unlock: "解锁今日作业" };
        dialog.querySelector("h2").textContent = subject + " · " + actions[action];
        hint.textContent = action === "unlock" ? "可使用该学科 PIN、本班通用 PIN 或超级管理员 PIN。" : "";
        input.value = "";
        dialog.showModal();
        input.focus();
      };
      return button;
    },
    replaceItems(items, locks, date) {
      return locks?.date === date && locks.locked.length
        ? items.filter(item => !locks.locked.includes(item.subject)).concat(locks.items) : items;
    }
  };
})();
