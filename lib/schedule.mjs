function minuteOfDay(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

export function shouldRunSchedule({ nowDate, nowTime, scheduleTime, lastSentDate, graceMinutes = 180 }) {
  if (!nowDate || lastSentDate === nowDate) return false;
  const now = minuteOfDay(nowTime);
  const scheduled = minuteOfDay(scheduleTime);
  if (now === null || scheduled === null) return false;
  const grace = Math.max(0, Math.min(1440, Number(graceMinutes) || 0));
  const delay = now - scheduled;
  return delay >= 0 && delay <= grace;
}
