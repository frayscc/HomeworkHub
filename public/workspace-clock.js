(() => {
  const clock = document.querySelector('.workspace-clock');
  if (!clock) return;

  let formatter;
  let serverStart;
  let browserStart;
  let minuteTimer;
  let syncing = false;

  const digits = [...'--:--'].map(value => {
    const slot = document.createElement('span');
    slot.className = value === ':' ? 'clock-colon' : 'clock-digit';
    slot.textContent = value;
    slot.setAttribute('aria-hidden','true');
    return slot;
  });
  clock.replaceChildren(...digits);

  function display(label) {
    if (clock.dateTime === label) return;
    const animate = clock.dateTime && !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    clock.dateTime = label;
    clock.setAttribute('aria-label','当前时间 ' + label);
    digits.forEach((slot,index) => {
      const previous = slot.textContent;
      if (previous === label[index]) return;
      slot.textContent = label[index];
      if (!animate) return;
      const flap = document.createElement('span');
      flap.className = 'clock-flap';
      flap.dataset.old = previous;
      flap.dataset.next = label[index];
      const lower = document.createElement('span');
      lower.dataset.old = previous;
      flap.append(lower);
      slot.append(flap);
      // The moving faces are decorative. The time element always holds one readable value.
      setTimeout(() => flap.remove(), 500);
    });
  }

  function update() {
    clearTimeout(minuteTimer);
    if (!formatter) return;
    const estimate = serverStart + performance.now() - browserStart;
    const label = formatter.format(estimate);
    display(label);
    minuteTimer = setTimeout(update, 60_000 - (estimate % 60_000) + 20);
  }

  async function sync() {
    if (syncing) return;
    syncing = true;
    try {
      const start = performance.now();
      const response = await fetch('/api/meta', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!response.ok) return;
      const { serverTime, timezone } = await response.json();
      if (!Number.isFinite(serverTime)) return;
      const end = performance.now();
      formatter = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      serverStart = serverTime + (end - start) / 2;
      browserStart = end;
      update();
    } catch {
      update();
    } finally {
      syncing = false;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { update(); sync(); }
  });
  window.addEventListener('online', sync);
  setInterval(sync, 5 * 60_000);
  sync();
})();
