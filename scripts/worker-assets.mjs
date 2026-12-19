import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const out = path.resolve('.worker-assets');
await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, 'fonts'), { recursive: true });
for (const file of await readdir('public', { withFileTypes: true })) {
  if (file.isFile() && /\.(html|js|css|svg|png)$/.test(file.name)) {
    await copyFile(path.join('public', file.name), path.join(out, file.name));
  }
}
for (const file of ['LXGWWenKai-UI.woff2', 'LICENSE-LXGW.txt']) {
  await copyFile(path.join('fonts', file), path.join(out, 'fonts', file));
}
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  await copyFile(file, path.join(out, 'fonts', file));
}
