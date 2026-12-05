'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { startMockRegistry, buildYarnBerryConfig } = require('./verify-packed-install.js');

test('mock registry serves packuments and tarballs for scoped and unscoped packages', async (t) => {
  const mainBuf = Buffer.from('main-tarball-bytes');
  const platBuf = Buffer.from('platform-tarball-bytes');
  const registry = await startMockRegistry([
    {
      pkgJson: { name: 'xxhash-addon', version: '3.0.0' },
      tgzName: 'xxhash-addon-3.0.0.tgz',
      tgzBuf: mainBuf,
      shasum: 'aaaa',
      integrity: 'sha512-main',
    },
    {
      pkgJson: { name: '@xxhash-addon/linux-x64-gnu', version: '3.0.0', os: ['linux'], cpu: ['x64'] },
      tgzName: 'xxhash-addon-linux-x64-gnu-3.0.0.tgz',
      tgzBuf: platBuf,
      shasum: 'bbbb',
      integrity: 'sha512-plat',
    },
  ]);
  t.after(() => registry.close());

  const mainRes = await fetch(`${registry.url}/xxhash-addon`);
  assert.equal(mainRes.status, 200);
  const mainMeta = await mainRes.json();
  assert.equal(mainMeta.versions['3.0.0'].dist.integrity, 'sha512-main');

  const platRes = await fetch(`${registry.url}/${encodeURIComponent('@xxhash-addon/linux-x64-gnu')}`);
  assert.equal(platRes.status, 200);
  const platMeta = await platRes.json();
  assert.deepEqual(platMeta.versions['3.0.0'].os, ['linux']);

  const tgzRes = await fetch(platMeta.versions['3.0.0'].dist.tarball);
  assert.equal(tgzRes.status, 200);
  assert.deepEqual(Buffer.from(await tgzRes.arrayBuffer()), platBuf);
  assert.ok(registry.downloadedTarballs.has('xxhash-addon-linux-x64-gnu-3.0.0.tgz'));

  const missingRes = await fetch(`${registry.url}/nonexistent`);
  assert.equal(missingRes.status, 404);
});

test('buildYarnBerryConfig emits valid nodeLinker, registry, and cache settings', () => {
  const cfg = buildYarnBerryConfig({
    registryUrl: 'http://127.0.0.1:43210',
    nodeLinker: 'pnp',
    cacheDir: 'C:\\tmp\\yarn-cache',
  });
  assert.match(cfg, /^nodeLinker: pnp$/m);
  assert.match(cfg, /npmRegistryServer: "http:\/\/127\.0\.0\.1:43210"/);
  assert.match(cfg, /enableScripts: false/);
  assert.match(cfg, /cacheFolder: "C:\/tmp\/yarn-cache"/);
});
