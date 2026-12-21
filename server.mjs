import http from 'node:http';
import { existsSync, createReadStream, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './db.mjs';
import { createApp, defaultSubjects } from './lib/app.mjs';
import { backupService } from './lib/backups.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const version = process.env.APP_VERSION && process.env.APP_VERSION !== 'dev'
  ? process.env.APP_VERSION : JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;
const HOST = process.env.HOST || undefined;
const PORT = Number(process.env.PORT || 4174);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const FONT_DIR = path.join(__dirname, 'fonts');

function staticFilePath(urlPath) {
  if (urlPath.startsWith('/fonts/')) {
    const filename = decodeURIComponent(urlPath.slice('/fonts/'.length));
    const resolved = path.normalize(path.join(FONT_DIR, filename));
    if (!/^[\w.-]+\.(?:woff2|txt)$/.test(filename)) return null;
    return resolved;
  }

  const isClassRoute = urlPath === '/' || urlPath.startsWith('/c/');
  const clean = isClassRoute ? '/view.html' : decodeURIComponent(urlPath);
  const resolved = path.normalize(path.join(PUBLIC_DIR, clean));
  if (!/^\/[\w-]+\.(?:html|css|js|png|svg)$/.test(clean)) return null;
  return resolved;
}

function contentType(file) {
  const ext = path.extname(file).toLowerCase();
  return {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml; charset=utf-8',
    '.png': 'image/png',
    '.txt': 'text/plain; charset=utf-8',
    '.woff2': 'font/woff2'
  }[ext] || 'application/octet-stream';
}

function cacheControlFor(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.woff2') {
    return 'public, max-age=31536000, immutable';
  }
  if (['.html', '.css', '.js'].includes(ext)) {
    return 'no-cache';
  }
  return 'public, max-age=3600';
}

function serveAsset(pathname, res, APP_VERSION) {
  const file = staticFilePath(pathname);
  if (file && existsSync(file)) {
    const headers = {
      'content-type': contentType(file),
      'cache-control': cacheControlFor(file),
      'x-homeworkhub-version': APP_VERSION
    };
    if (path.extname(file).toLowerCase() === '.html') {
      const body = readFileSync(file, 'utf8').replaceAll('__APP_VERSION__', encodeURIComponent(APP_VERSION));
      headers['content-length'] = Buffer.byteLength(body);
      res.writeHead(200, headers);
      res.end(body);
      return true;
    }
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
    return true;
  }
  return false;
}

// Keep the initial credential out of logs, build contexts and database exports.
const passwordPath = path.join(DATA_DIR, 'initial-admin-password.txt');
const initialPasswordFile = {
  write(password) {
    writeFileSync(passwordPath, password + '\n', { flag: 'wx', mode: 0o600 });
  },
  remove() {
    try { unlinkSync(passwordPath); }
    catch (error) {
      if (error.code !== 'ENOENT') console.warn('[auth] Remove the obsolete initial-admin-password.txt manually.');
    }
  }
};

const store = openStore(DATA_DIR, defaultSubjects);
const backups = backupService(DATA_DIR, process.env.BACKUP_DIR, version);
const { handle, runQmsgTick, runScheduledSendTick, runDailyBackup, gcSessions, clients, closeBindings } = createApp({
  store, backups, initialPasswordFile, env: { ...process.env, APP_VERSION: version }, serveAsset, uptime: () => process.uptime()
});
const SESSION_GC_INTERVAL_MS = 60 * 60 * 1000;
const server = http.createServer(handle);

server.listen(PORT, HOST, () => {
  console.log(`HomeworkHub running on port ${PORT}`);
  console.log(`Login page: http://127.0.0.1:${PORT}/login.html`);
});

const qmsgTimer = setInterval(runQmsgTick,1000);
const scheduleTimer = setInterval(runScheduledSendTick, 30_000);
const backupTimer = setInterval(runDailyBackup, 60_000);
runDailyBackup();
const gcTimer = setInterval(gcSessions, SESSION_GC_INTERVAL_MS);
runScheduledSendTick();
gcSessions();

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] received ${signal}, closing gracefully`);
  clearInterval(qmsgTimer);
  clearInterval(scheduleTimer);
  clearInterval(backupTimer);
  clearInterval(gcTimer);
  closeBindings();
  for (const client of clients) {
    try { client.res.end(); } catch {}
  }
  clients.clear();
  const forceExit = setTimeout(() => {
    console.warn('[shutdown] forced exit after timeout');
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close(() => {
    try { store.close(); } catch {}
    console.log('[shutdown] done');
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
