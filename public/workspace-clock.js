(() => {
  const clock = document.querySelector('.workspace-clock');
  if (!clock) return;

  let formatter;
  let serverStart;
  let browserStart;
  let minuteTimer;
  let syncing = false;

  function update() {
    clearTimeout(minuteTimer);
    if (!formatter) return;
    const estimate = serverStart + performance.now() - browserStart;
    const label = formatter.format(estimate);
    if (clock.textContent !== label) clock.textContent = label;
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
