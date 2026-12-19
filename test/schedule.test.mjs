import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldRunSchedule } from '../lib/schedule.mjs';

test('scheduled sends run on time or inside the catch-up window', () => {
  const base = { nowDate: '2026-09-15', scheduleTime: '18:00', graceMinutes: 180 };
  assert.equal(shouldRunSchedule({ ...base, nowTime: '18:00' }), true);
  assert.equal(shouldRunSchedule({ ...base, nowTime: '20:59' }), true);
  assert.equal(shouldRunSchedule({ ...base, nowTime: '21:01' }), false);
});

test('scheduled sends never run early, twice, or with invalid times', () => {
  const base = { nowDate: '2026-09-15', scheduleTime: '18:00', graceMinutes: 180 };
  assert.equal(shouldRunSchedule({ ...base, nowTime: '17:59' }), false);
  assert.equal(shouldRunSchedule({ ...base, nowTime: '18:30', lastSentDate: '2026-09-15' }), false);
  assert.equal(shouldRunSchedule({ ...base, nowTime: 'invalid' }), false);
  assert.equal(shouldRunSchedule({ ...base, nowTime: '18:01', graceMinutes: 0 }), false);
});
