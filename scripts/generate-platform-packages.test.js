'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { PLATFORMS } = require('./platforms.js');
const { generatePlatformPackages } = require('./generate-platform-packages.js');

test('generates all 8 scoped platform packages with dual V8 + N-API binaries, os/cpu/libc metadata, licenses, and zero install scripts', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-platforms-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'xxhash-addon',
      version: '3.0.0',
      engines: { node: '>=20.0.0' },
      license: 'BSD-2-Clause',
      repository: { type: 'git', url: 'git+https://github.com/ktrongnhan/xxhash-addon.git' },
    })
  );
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Addon BSD-2-Clause\n');
  fs.mkdirSync(path.join(dir, 'xxHash'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'xxHash', 'LICENSE'), 'xxHash Library Copyright Yann Collet\n');

  for (const p of PLATFORMS) {
    const binDir = path.join(dir, 'prebuilds', p.target);
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'addon-napi.node'), `napi:${p.target}`);
    fs.writeFileSync(path.join(binDir, 'addon-v8-115.node'), `v8-115:${p.target}`);
    fs.writeFileSync(path.join(binDir, 'addon-v8-127.node'), `v8-127:${p.target}`);
    fs.writeFileSync(path.join(binDir, 'addon-v8-137.node'), `v8-137:${p.target}`);
    fs.writeFileSync(path.join(binDir, 'addon-v8-145.node'), `v8-145:${p.target}`);
  }

  const generated = generatePlatformPackages({ rootDir: dir });
  assert.equal(generated.length, 8);

  for (const item of generated) {
    const pkg = JSON.parse(fs.readFileSync(path.join(item.dir, 'package.json'), 'utf8'));
    assert.equal(pkg.name, item.name);
    assert.equal(pkg.version, '3.0.0');
    assert.equal(pkg.main, 'index.cjs');
    assert.equal(pkg.preferUnplugged, true);
    assert.deepEqual(pkg.files, [
      'index.cjs',
      'addon-napi.node',
      'addon-v8-115.node',
      'addon-v8-127.node',
      'addon-v8-137.node',
      'addon-v8-145.node',
      'LICENSE',
      'LICENSE-xxHash',
    ]);
    assert.equal(pkg.scripts, undefined);
    assert.deepEqual(pkg.os, item.os);
    assert.deepEqual(pkg.cpu, item.cpu);
    if (item.libc) assert.deepEqual(pkg.libc, item.libc);
    else assert.equal(pkg.libc, undefined);
    assert.ok(fs.existsSync(path.join(item.dir, 'index.cjs')));
    assert.equal(fs.readFileSync(path.join(item.dir, 'addon-napi.node'), 'utf8'), `napi:${item.target}`);
    assert.equal(fs.readFileSync(path.join(item.dir, 'addon-v8-137.node'), 'utf8'), `v8-137:${item.target}`);
    assert.equal(fs.readFileSync(path.join(item.dir, 'LICENSE'), 'utf8'), 'Addon BSD-2-Clause\n');
    assert.equal(fs.readFileSync(path.join(item.dir, 'LICENSE-xxHash'), 'utf8'), 'xxHash Library Copyright Yann Collet\n');
  }
});

test('supports N-API-only prebuild directory when no V8 binaries are present', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-napi-only-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'xxhash-addon', version: '3.0.0' }));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Addon BSD-2-Clause\n');
  fs.mkdirSync(path.join(dir, 'xxHash'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'xxHash', 'LICENSE'), 'xxHash LICENSE\n');
  const binDir = path.join(dir, 'prebuilds', 'darwin-arm64');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'addon-napi.node'), 'napi:darwin-arm64');

  const generated = generatePlatformPackages({ rootDir: dir, targets: ['darwin-arm64'] });
  assert.equal(generated.length, 1);
  const pkg = JSON.parse(fs.readFileSync(path.join(generated[0].dir, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.files, ['index.cjs', 'addon-napi.node', 'LICENSE', 'LICENSE-xxHash']);
});

test('fails when upstream xxHash LICENSE is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-nolicense-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'xxhash-addon', version: '3.0.0' }));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Addon BSD-2-Clause\n');
  assert.throws(() => generatePlatformPackages({ rootDir: dir }), /Missing upstream xxHash LICENSE/);
});

test('fails when prebuilt N-API binary is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-missing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'xxhash-addon', version: '3.0.0' }));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Addon BSD-2-Clause\n');
  fs.mkdirSync(path.join(dir, 'xxHash'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'xxHash', 'LICENSE'), 'xxHash LICENSE\n');
  assert.throws(() => generatePlatformPackages({ rootDir: dir }), /Missing prebuilt N-API binary/);
});
