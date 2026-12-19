(function () {
  "use strict";
  // Enumerate two column breaks in reading order. A break within a subject
  // adds another header, while a break between subjects removes one card gap.
  function planColumns(cards, height, gap, allowSplit = true, summaryHeight = 0) {
    if (!cards.length) return [[], [], []];
    const breaks = [{ index: 0, row: 0, bottom: 0, next: 0 }];
    let top = 0;
    for (const [index, card] of cards.entries()) {
      if (allowSplit) {
        let bottom = top + card.base;
        for (let row = 1; row < card.rows.length; row++) {
          bottom += card.rows[row - 1];
          breaks.push({ index, row, bottom, next: bottom + card.spacing - card.base });
          bottom += card.spacing;
        }
      }
      top += card.size;
      breaks.push({ index: index + 1, row: 0, bottom: top, next: top + gap });
      top += gap;
    }

    // Prefer whole subjects, then minimize the tallest column and the
    // difference between columns. On ties, fill earlier columns first.
    const end = breaks.at(-1);
    let best;
    for (let i = breaks.length - 1; i >= 1; i--) {
      const a = breaks[i];
      if (a.bottom > height) continue;
      for (let j = breaks.length - 1; j >= i; j--) {
        const b = breaks[j];
        const left = a.bottom;
        const middle = i === j ? 0 : b.bottom - a.next;
        const homework = b === end ? 0 : end.bottom - b.next;
        if (homework > height) break;
        if (middle > height || (i === j && b !== end)) continue;
        const splits = Number(a.row > 0) + Number(b.row > 0);
        const withSummary = homework + (homework ? gap : 0) + summaryHeight;
        const hidden = summaryHeight > 0 && withSummary > height;
        const right = !summaryHeight || hidden ? homework : withSummary;
        // The optional summary can move a column break, never cause a split.
        const priority = splits * 2 + Number(hidden);
        const tallest = Math.max(left, middle, right);
        const score = left * left + middle * middle + right * right;
        if (!best || priority < best.priority || (priority === best.priority &&
            (tallest < best.tallest || (tallest === best.tallest && score < best.score)))) {
          best = { a, b, priority, tallest, score };
        }
      }
    }
    if (!best) return null;
    function column(from, to) {
      const parts = [];
      for (let index = from.index; index < to.index + Number(to.row > 0); index++) {
        const start = index === from.index ? from.row : 0;
        const end = index === to.index ? to.row : cards[index].rows.length;
        parts.push({ index, start, end });
      }
      return parts;
    }
    return [column(breaks[0], best.a), column(best.a, best.b), column(best.b, end)];
  }

  function create({ grid, board, autosize, state }) {
    let frame = 0;
    let pending = false;
    const note = document.createElement("aside");
    note.className = "tomorrow-note";
    function contentBottom() {
      return window.innerHeight - Math.ceil(parseFloat(getComputedStyle(board).paddingBottom));
    }
    function prepareSummary() {
      note.remove();
      if (state.selected !== state.today || state.tomorrow?.today !== state.today) return false;
      const list = document.createElement("div");
      let total = 0;
      for (const name of state.subjects) {
        const count = state.tomorrow.counts[name];
        if (!Number.isInteger(count) || !count) continue;
        const tag = document.createElement("span");
        tag.textContent = name + " " + count + " 项";
        list.append(tag);
        total += count;
      }
      if (!total) return false;
      const title = document.createElement("strong");
      title.textContent = "明日要交 · " + total + " 项";
      note.replaceChildren(title, list);
      return true;
    }
    function showSummary() {
      const last = grid.querySelector(".board-column:last-child");
      if (!last || !prepareSummary()) return;
      last.append(note);
      if (note.getBoundingClientRect().bottom + window.scrollY > contentBottom()) note.remove();
    }

    function measure(card) {
      const list = card.querySelector(".homework-items, .c-content");
      const nodes = [...list.querySelectorAll(":scope > .homework-item-row, :scope > .li")];
      const rows = nodes.map(row => row.getBoundingClientRect().height);
      const spacing = nodes.length > 1 ? nodes[1].getBoundingClientRect().top - nodes[0].getBoundingClientRect().bottom : 0;
      const size = card.getBoundingClientRect().height;
      const base = size - rows.reduce((sum, value) => sum + value, 0) - spacing * Math.max(0, rows.length - 1);
      return { card, list, nodes, rows, spacing, size, base };
    }

    function continuation({ card, list }) {
      const fragment = card.cloneNode(false);
      fragment.dataset.continuation = "true";
      const top = document.createElement("div");
      top.className = "c-top";
      const label = card.querySelector(".c-pill").cloneNode(true);
      label.append("（续）");
      top.append(label);
      const lock = card.querySelector(".c-top .subject-pin-button");
      if (lock) {
        const copy = lock.cloneNode(true);
        if (lock.tagName === "BUTTON") copy.onclick = () => lock.click();
        top.append(copy);
      }
      fragment.append(top, list.cloneNode(false));
      return fragment;
    }

    function fit() {
      frame = 0;
      if ((grid.contains(document.activeElement) && document.activeElement.matches("textarea")) ||
          grid.querySelector("button:active") || document.querySelector(".due-popover:not(.hidden)")) {
        pending = true;
        return;
      }
      pending = false;
      note.remove();
      const wide = window.innerWidth >= 900;
      document.body.classList.toggle("screen-fit", wide);

      // Restore canonical cards before measuring. Move real nodes, keeping all
      // keyboard handlers, item IDs, lock controls and due dates intact.
      const cards = [];
      for (const card of grid.querySelectorAll(".card")) {
        if (!card.dataset.continuation) cards.push(card);
        else {
          const target = cards.at(-1).querySelector(".homework-items, .c-content");
          target.append(...card.lastElementChild.children);
        }
      }
      grid.replaceChildren(...cards);
      if (!cards.length) return;
      let measured, plan, gap, height;
      for (let density = 0; density <= 2; density++) {
        document.body.dataset.fitDensity = String(density);
        if (autosize) grid.querySelectorAll("textarea.homework-item-input").forEach(autosize);
        if (!wide) return;
        gap = parseFloat(getComputedStyle(grid).rowGap);
        height = Math.max(0, contentBottom() - board.getBoundingClientRect().top - window.scrollY);
        measured = cards.map(measure);
        plan = planColumns(measured, height, gap, density === 2);
        if (plan) break;
      }
      if (plan && prepareSummary()) {
        // Before creating column wrappers each grid child has one column's width.
        grid.append(note);
        const summaryHeight = note.getBoundingClientRect().height;
        note.remove();
        plan = planColumns(measured, height, gap, document.body.dataset.fitDensity === "2", summaryHeight);
      }
      if (!plan) {
        // Keep all three columns in use even when the page needs to scroll.
        let low = Math.floor(height);
        let high = Math.ceil(measured.reduce((sum, card) => sum + card.size + gap, 0));
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (planColumns(measured, middle, gap)) high = middle;
          else low = middle;
        }
        plan = planColumns(measured, high, gap);
      }
      const columns = plan.map(parts => {
        const column = document.createElement("div");
        column.className = "board-column";
        for (const { index, start, end } of parts) {
          const item = measured[index];
          const card = start ? continuation(item) : item.card;
          if (start) card.lastElementChild.append(...item.nodes.slice(start, end));
          column.append(card);
        }
        return column;
      });
      grid.replaceChildren(...columns);
      showSummary();
    }

    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    }
    grid.addEventListener("focusout", () => { if (pending) schedule(); });
    window.addEventListener("click", () => { if (pending) schedule(); });
    window.addEventListener("resize", schedule);
    document.addEventListener("fullscreenchange", schedule);
    if (document.fonts?.ready) document.fonts.ready.then(schedule);
    return { schedule };
  }

  window.HomeworkScreenFit = Object.freeze({ create, planColumns });
})();
