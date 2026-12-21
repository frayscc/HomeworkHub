import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

export function createVault(encoded) {
  if (!encoded) return null;
  const key=Buffer.from(encoded,'base64');
  if (key.length!==32) throw Error('QQ_VAULT_KEY must encode 32 bytes');
  return {
    seal(label,text) {
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from(label));
      const encrypted=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
      return 'vault1:'+Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');
    },
    open(label,value) {
      if (!value.startsWith('vault1:')) throw Error('Invalid robot credential');
      const data=Buffer.from(value.slice(7),'base64');
      const cipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
      cipher.setAAD(Buffer.from(label));
      cipher.setAuthTag(data.subarray(12,28));
      return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8');
    }
  };
}

// Keep legacy columns and preserve any dormant third-party records for rollback.
export function migrateRobots(db,vault) {
  db.transaction(()=>{
    for (const row of db.prepare('SELECT id,qq_app_secret FROM classes').all()) {
      const secret=row.qq_app_secret;
      if (secret && vault && !secret.startsWith('vault1:'))
        db.prepare('UPDATE classes SET qq_app_secret=? WHERE id=?').run(vault.seal('class:'+row.id,secret),row.id);
    }
    retireLegacyPush(db);
  }).immediate();
}

// Upgrade 1.x only. Never retarget a scheduled job or change a migrated class on restart.
function retireLegacyPush(db) {
  const version='migration:official-qq-only';
  if (db.prepare('SELECT 1 FROM schema_meta WHERE key=?').get(version)) return;
  const legacy=db.prepare(`SELECT c.id FROM classes c
    JOIN schema_meta m ON m.key='push:qmsg:'||c.id
    WHERE NOT EXISTS (SELECT 1 FROM schema_meta WHERE key='retired:qq:'||c.id)
    AND json_extract(m.value,'$.group')<>''`).all();
  for (const row of legacy) {
    db.prepare('UPDATE classes SET qq_enabled=0,qq_active=0 WHERE id=?').run(row.id);
    db.prepare('INSERT INTO schema_meta VALUES (?,?)').run('retired:qq:'+row.id,'1');
  }
  db.exec(`UPDATE audit_log SET details=json_set(details,'$.pending',json('false'),'$.error','原渠道已停用，请核对群记录')
    WHERE json_extract(details,'$.provider')='qmsg' AND json_extract(details,'$.pending')=1`);
  db.prepare('INSERT INTO schema_meta VALUES (?,?)').run(version,'1');
}
