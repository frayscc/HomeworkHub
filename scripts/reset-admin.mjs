import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { hashPassword } from '../lib/password.mjs';

if (process.argv[2] !== '--confirm') throw new Error('请确认数据目录后使用 npm run admin:reset -- --confirm');
const dir = path.resolve(process.env.DATA_DIR || './data');
const passwordFile = path.join(dir, 'initial-admin-password.txt');
if (existsSync(passwordFile)) throw new Error('初始密码文件仍在，请先检查该文件。');
const db = new Database(path.join(dir, 'homework.db'), { fileMustExist: true });
let created = false;
try {
  db.transaction(() => {
    const password = randomBytes(18).toString('base64url');
    const updated = db.prepare("UPDATE users SET password_hash=?, must_change_password=1, updated_at=? WHERE username='admin' AND role='admin'")
      .run(hashPassword(password), new Date().toISOString());
    if (!updated.changes) throw new Error('未找到内置管理员');
    db.prepare("DELETE FROM sessions WHERE username='admin'").run();
    db.prepare("INSERT INTO audit_log(actor,action,created_at) VALUES('system','admin.reset',?)").run(new Date().toISOString());
    writeFileSync(passwordFile, password + '\n', { flag: 'wx', mode: 0o600 });
    created = true;
  }).immediate();
} catch (error) {
  if (created) unlinkSync(passwordFile);
  throw error;
} finally { db.close(); }
console.log('已撤销 admin 会话，请私下读取数据目录中的 initial-admin-password.txt 并立即修改密码。');
