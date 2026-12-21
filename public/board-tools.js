(() => {
  const colors = { sage: "竹青", ocean: "湖蓝", iris: "藤紫", rose: "蔷薇", amber: "琥珀", teal: "松石" };
  function apply(mode, today) {
    const names = Object.keys(colors);
    const day = Date.parse(today + "T00:00:00Z") / 86400000;
    const color = mode === "daily" ? names[day % names.length] : mode;
    document.documentElement.dataset.palette = Object.hasOwn(colors, color) ? color : "sage";
  }
  window.BoardColors = { colors, apply };

  window.homeworkSaveError = (status, error = "") => {
    if (error === "account cannot edit this date") return "已过零点，请导出昨日草稿并刷新";
    if (error === "snapshot restored") return "数据已恢复，请导出草稿后重新登录";
    if (status === 413) return "提交内容过大，请减少作业内容";
    if (status === 401) return "登录已过期，请重新登录";
    if (status === 403) return "服务器拒绝保存，请检查账号权限或反向代理设置";
    if (status === 404) return "班级不存在，请刷新页面";
    if (error === "class is archived") return "班级已归档，无法修改";
    if (error === "too many homework items") return "每天最多 200 项作业，请减少条目";
    if (error.startsWith("homework item too long: ")) return error.split(": ")[1]+"每项最多 1000 字，请分行录入";
    if (error.startsWith("unknown subject: ")) return "学科设置已变化，请复制作业后刷新页面";
    if (error === "due date must be after assigned date") return "上交日期必须晚于布置日期";
    if (status === 400 || status === 409) return "作业格式或状态有误，请检查后再保存";
    return "";
  };

  const subjectPaths = new Map(Object.entries({
    "语文": "M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15",
    "数学": "M3 6h7M6.5 2.5v7M14 6h7M4 15l5 5m-5 0 5-5M14 16h7m-7 4h7",
    "英语": "M3 4h18v13H10l-5 4v-4H3zM9 14l3-7 3 7m-5-2h4",
    "物理": "M12 11a1 1 0 1 0 .01 0M3 3c-6 6 12 24 18 18S9-3 3 3Zm18 0c6 6-12 24-18 18S15-3 21 3Z",
    "化学": "M8 2h8m-6 0v8L4 19q-1 3 2 3h12q3 0 2-3l-6-9V2M7 15h10",
    "历史": "M2 9l10-6 10 6H2Zm4 3v6m6-6v6m6-6v6M3 21h18",
    "道法": "M12 3v17M5 6h14M8 21h8M5 6l-4 9h8L5 6Zm14 0-4 9h8l-4-9ZM2 15q3 5 6 0m8 0q3 5 6 0",
    "生物": "M4 20 15 9M6 18C-2 6 14 6 21 3c0 13-4 20-15 15Z",
    "地理": "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2q-9 10 0 20 9-10 0-20Z"
  }));
  function icon(name) {
    const path = subjectPaths.get(name) || "M5 3h14v19l-7-5-7 5Z";
    return '<svg class="subject-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
  }

  // Compare calendar dates against the day on the board. Weeks start on Monday.
  function dueLabel(displayDate, dueDate) {
    if (!dueDate) return "";
    const start = new Date(displayDate + "T00:00:00Z");
    const due = new Date(dueDate + "T00:00:00Z");
    const days = (due - start) / 86400000;
    const weekDay = (start.getUTCDay() + 6) % 7;
    const week = Math.floor((weekDay + days) / 7);
    if (days < 0 || week > 1) return dueDate.slice(5).replace("-", ".") + "交";
    const weekday = "周" + "日一二三四五六"[due.getUTCDay()];
    if (week === 1) return "下" + weekday;
    return ["今", "明", "后"][days] || weekday;
  }

  // Keep typed list prefixes visible without adding a second marker. Never
  // strip digits from the saved text (e.g. page numbers or decimal exercises).
  function marker(content, index) {
    return /^\s*(?:[①-⑳]|\d{1,3}(?:、|[.．](?!\d)|[)）]))/.test(content) ? "" : (index + 1) + ".";
  }
  function numberRows(root) {
    const counts = new Map();
    for (const row of root.querySelectorAll(".homework-item-row, .quoted-row")) {
      const name = row.dataset.subject;
      const index = counts.get(name) || 0;
      const input = row.querySelector("textarea");
      const number = marker(input ? input.value : row.querySelector(".quote-content").textContent, index);
      if (row.dataset.number !== number) row.dataset.number = number;
      const label = name + "作业第 " + (index + 1) + " 项";
      if (input && input.getAttribute("aria-label") !== label) input.setAttribute("aria-label", label);
      counts.set(name, index + 1);
    }
  }
  window.HomeworkDisplay = { icon, marker, numberRows, dueLabel };

  // Read-only boards and editors share the same lock indicators.
  window.subjectLockIndicator = (subject, status, button) => {
    const el = button || document.createElement("span");
    el.classList.add("subject-pin-button");
    el.dataset.lockState = status;
    const locked = status === "locked";
    const shackle = locked ? "M7 10V7a5 5 0 0 1 10 0v3" : "M7 10V7a5 5 0 0 1 10 0";
    const label = button ? button.textContent : status === "unset" ? "未设 PIN" : locked ? "已锁定" : "未锁定";
    el.innerHTML = '<svg width="18" height="18" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2"><rect x="4" y="10" width="16" height="12" rx="3"/><path d="' + shackle + 'M12 15v2"/></svg><span></span>';
    el.lastElementChild.textContent = label;
    el.title = subject + " · " + (status === "unset" ? "请管理员在学科设置中配置 PIN" : label);
    if (!button) el.setAttribute("aria-label", el.title);
    return el;
  };

  function setupFullscreen() {
    const root = document.documentElement;
    const toggle = document.getElementById("theme-toggle");
    if (!toggle) return;
    const button = document.createElement("button");
    button.className = "theme-toggle";
    button.type = "button";
    button.id = "fullscreen-toggle";
    const current = () => document.fullscreenElement || document.webkitFullscreenElement;
    function sync() {
      const active = Boolean(current());
      button.title = active ? "退出全屏" : "进入全屏";
      button.setAttribute("aria-label", button.title);
      const path = active ? "M9 3v6H3m18 0h-6V3M3 15h6v6m6 0v-6h6" : "M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6";
      button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
    }
    button.onclick = async () => {
      try {
        if (current()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        else await (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
      } catch {
        alert("此浏览器暂时无法切换全屏，请使用浏览器菜单中的全屏功能。");
      }
      sync();
    };
    document.addEventListener("fullscreenchange", sync);
    document.addEventListener("webkitfullscreenchange", sync);
    sync();
    toggle.before(button);
  }
  document.addEventListener("DOMContentLoaded", setupFullscreen);
})();
