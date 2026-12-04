'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { PLATFORMS } = require('./platforms.js');
const { generatePlatformPackages } = require('./generate-platform-packages.js');

test('generates all 8 scoped platform packages with os/cpu/libc metadata, upstream xxHash license, and zero install scripts', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-platforms-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'xxhash-addon',
      version: '3.0.0',
      engines: { node: '>=18.0.0' },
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
    fs.writeFileSync(path.join(binDir, 'addon.node'), `binary:${p.target}`);
  }

  const generated = generatePlatformPackages({ rootDir: dir });
  assert.equal(generated.length, 8);

  for (const item of generated) {
    const pkg = JSON.parse(fs.readFileSync(path.join(item.dir, 'package.json'), 'utf8'));
    assert.equal(pkg.name, item.name);
    assert.equal(pkg.version, '3.0.0');
    assert.equal(pkg.main, 'addon.node');
    assert.deepEqual(pkg.files, ['addon.node', 'LICENSE', 'LICENSE-xxHash']);
    assert.equal(pkg.scripts, undefined);
    assert.deepEqual(pkg.os, item.os);
    assert.deepEqual(pkg.cpu, item.cpu);
    if (item.libc) assert.deepEqual(pkg.libc, item.libc);
    else assert.equal(pkg.libc, undefined);
    assert.equal(fs.readFileSync(path.join(item.dir, 'addon.node'), 'utf8'), `binary:${item.target}`);
    assert.equal(fs.readFileSync(path.join(item.dir, 'LICENSE'), 'utf8'), 'Addon BSD-2-Clause\n');
    assert.equal(fs.readFileSync(path.join(item.dir, 'LICENSE-xxHash'), 'utf8'), 'xxHash Library Copyright Yann Collet\n');
  }
});

test('fails when upstream xxHash LICENSE is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-nolicense-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'xxhash-addon', version: '3.0.0' }));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Addon BSD-2-Clause\n');
  assert.throws(() => generatePlatformPackages({ rootDir: dir }), /Missing upstream xxHash LICENSE/);
});

test('fails when a prebuilt binary is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-gen-missing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'xxhash-addon', version: '3.0.0' }));
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Addon BSD-2-Clause\n');
  fs.mkdirSync(path.join(dir, 'xxHash'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'xxHash', 'LICENSE'), 'xxHash LICENSE\n');
  assert.throws(() => generatePlatformPackages({ rootDir: dir }), /Missing prebuilt binary/);
});
