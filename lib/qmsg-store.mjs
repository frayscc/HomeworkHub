// Instance-local credentials and transport state stay out of portable snapshots.
export function createQmsgStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS qmsg_accounts (id TEXT PRIMARY KEY, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS qmsg_outbox (
      audit_id INTEGER PRIMARY KEY, stage TEXT NOT NULL, due INTEGER NOT NULL, job TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS qmsg_due ON qmsg_outbox(stage,due,audit_id);
  `);
  return {
    atomic(fn) { return db.transaction(fn).immediate(); },
    account(id) {
      return JSON.parse(db.prepare('SELECT config FROM qmsg_accounts WHERE id=?').get(id)?.config || '{}');
    },
    configure(id,config) {
      db.prepare('INSERT OR REPLACE INTO qmsg_accounts VALUES (?,?)').run(id,JSON.stringify(config));
    },
    put(job) {
      db.prepare('INSERT OR REPLACE INTO qmsg_outbox VALUES (?,?,?,?)')
        .run(job.id,job.stage,job.due,JSON.stringify(job));
    },
    ready(stage,time,limit=1) {
      return db.prepare('SELECT job FROM qmsg_outbox WHERE stage=? AND due<=? ORDER BY due,audit_id LIMIT ?')
        .all(stage,time,limit).map(r=>JSON.parse(r.job));
    },
    resolve(job,details) {
      db.prepare('UPDATE audit_log SET details=? WHERE id=?').run(JSON.stringify(details),job.id);
      if (!details.pending) db.prepare('DELETE FROM qmsg_outbox WHERE audit_id=?').run(job.id);
    },
    recent() {
      return db.prepare(`SELECT class_id,created_at,details FROM audit_log
        WHERE json_extract(details,'$.provider')='qmsg' ORDER BY id DESC LIMIT 60`)
        .all().map(r=>({classId:r.class_id,createdAt:r.created_at,...JSON.parse(r.details)}));
    },
    reset() {
      // A restored snapshot cannot establish whether an in-flight request reached QQ.
      db.exec(`DELETE FROM qmsg_outbox;
        UPDATE qmsg_accounts SET config=json_set(config,'$.enabled',json('false'));
        UPDATE audit_log SET details=json_set(details,'$.pending',json('false'),'$.stage','unknown',
          '$.error','恢复前的消息结果未知，请核对群记录。')
          WHERE json_extract(details,'$.provider')='qmsg' AND json_extract(details,'$.pending')=1;
        UPDATE schema_meta SET value=json_remove(value,'$.request') WHERE key LIKE 'push:qmsg:%';
        UPDATE schema_meta SET value=json_remove(value,'$.last') WHERE key LIKE 'push:qmsg:%'
          AND json_extract(value,'$.last.pending')=1;`);
    }
  };
}
