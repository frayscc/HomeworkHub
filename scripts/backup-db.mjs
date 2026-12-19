import path from 'node:path';
import { backupService } from '../lib/backups.mjs';

const backups = backupService(path.resolve(process.env.DATA_DIR || './data'), process.env.BACKUP_DIR, process.env.APP_VERSION);
console.log(path.join(backups.folder, await backups.create()));
