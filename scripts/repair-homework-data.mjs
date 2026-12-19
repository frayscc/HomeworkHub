import { readFile, writeFile } from 'node:fs/promises';

const file = new URL('../data/homework.json', import.meta.url);
const subjects = ['语文', '数学', '英语', '物理', '化学', '历史', '道法'];

const db = JSON.parse(await readFile(file, 'utf8'));
db.subjects = subjects;
db.days ||= {};

for (const day of Object.values(db.days)) {
  day.entries ||= {};
  if (day.entries['??'] && !day.entries['语文']) {
    day.entries['语文'] = day.entries['??'];
  }
  delete day.entries['??'];
}

db.updatedAt = new Date().toISOString();
await writeFile(file, `${JSON.stringify(db, null, 2)}\n`, 'utf8');
console.log('homework data repaired:', file.pathname);
