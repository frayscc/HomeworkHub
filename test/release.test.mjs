import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { maintenanceKeyMatches } from '../lib/app.mjs';

async function projectFile(relativePath) {
  return readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

test('Docker release embeds the app version and publishes SHA and semantic-version tags', async () => {
  const [dockerfile, workflow, compose] = await Promise.all([
    projectFile('Dockerfile'),
    projectFile('.github/workflows/docker-publish.yml'),
    projectFile('docker-compose.yml')
  ]);
  assert.match(dockerfile, /ARG APP_VERSION=dev/);
  assert.match(dockerfile, /ENV APP_VERSION=\$\{APP_VERSION\}/);
  assert.match(dockerfile, /scripts\/backup-db\.mjs/);
  assert.match(workflow, /type=sha,format=short/);
  assert.match(workflow, /tags: \['v\*'\]/);
  assert.match(workflow, /type=semver,pattern=\{\{version\}\}/);
  assert.match(workflow, /type=semver,pattern=\{\{major\}\}\.\{\{minor\}\}/);
  assert.match(workflow, /APP_VERSION=\$\{\{ env.APP_VERSION/);
  assert.match(workflow, /ENABLE_DOCKER_PUBLISH/);
  assert.doesNotMatch(workflow, /branches:/);
  assert.match(workflow, /provenance: false/);
  assert.match(workflow, /DOCKER_BUILD_RECORD_UPLOAD: 'false'/);
  const { version } = JSON.parse(await projectFile('package.json'));
  assert.ok(compose.includes('HOMEWORKHUB_IMAGE:-frayscc/homeworkhub:' + version));
  assert.match(compose, /CLASSROOM_MAINTENANCE_KEY/);
  assert.match(compose, /QQ_BOT_APP_ID/);
  assert.match(compose, /QQ_BOT_APP_SECRET/);
  assert.doesNotMatch(compose, /APP_BASE_URL/);
  assert.match(compose, /\/healthz/);
});

test('local and proxy installations have separate network and cookie defaults', async () => {
  const standalone = await projectFile('docker-compose.yml');
  const proxy = await projectFile('docker-compose.proxy.yml');
  const example = await projectFile('.env.example');
  const { version } = JSON.parse(await projectFile('package.json'));
  assert.ok(example.includes('HOMEWORKHUB_IMAGE=frayscc/homeworkhub:' + version));
  assert.match(standalone, /127\.0\.0\.1:/);
  assert.doesNotMatch(standalone, /external:|dns:/);
  assert.match(standalone, /TRUST_PROXY: "0"/);
  assert.match(standalone, /COOKIE_SECURE: "0"/);
  assert.match(proxy, /TRUST_PROXY: "1"/);
  assert.match(proxy, /COOKIE_SECURE: "1"/);
  assert.match(proxy, /external: true/);
  assert.doesNotMatch(proxy, /ports:/);
  for (const source of [standalone, proxy]) {
    assert.ok(source.includes('frayscc/homeworkhub:' + version));
    assert.match(source, /ADMIN_PASSWORD: "\$\{ADMIN_PASSWORD:-\}"/);
    assert.match(source, /\.\/data:\/app\/data/);
  }
  for (const name of ['ADMIN_PASSWORD', 'CLASSROOM_MAINTENANCE_KEY', 'SUPER_ADMIN_PIN']) {
    assert.ok(example.split('\n').includes(name + '='));
  }
});

test('old sample maintenance keys cannot enable kiosk account changes', () => {
  for (const key of ['', 'short', '        ', 'replace-with-a-private-maintenance-key',
    'choose-a-private-string-of-at-least-8-characters', ' replace-with-a-private-maintenance-key ']) {
    assert.equal(maintenanceKeyMatches(key, key), false);
  }
  assert.equal(maintenanceKeyMatches('private-for-test', 'private-for-test'), true);
  assert.equal(maintenanceKeyMatches('private-for-test', 'private-for-TEST'), false);
});

test('font cache only preloads the shipped subset and retires old font caches', async () => {
  const sw = await projectFile('public/sw.js');
  assert.deepEqual(sw.match(/\/fonts\/[\w.-]+\.woff2/g), ['/fonts/LXGWWenKai-UI.woff2']);
  assert.doesNotMatch(sw, /hh-fonts-v2/);
  assert.match(await projectFile('fonts/LICENSE-LXGW.txt'), /SIL OPEN FONT LICENSE/);
});
