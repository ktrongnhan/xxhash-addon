#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REQUIRED_BASE_FILES = [
  'package/LICENSE',
  'package/README.md',
  'package/binding.gyp',
  'package/index.d.ts',
  'package/install.js',
  'package/package.json',
  'package/xxhash-addon.js',
  'package/src/addon.c',
  'package/src/algo_ops.c',
  'package/src/hex_lut.c',
  'package/src/input.c',
  'package/src/input.h',
  'package/src/xxh_core.h',
  'package/xxHash/LICENSE',
  'package/xxHash/xxhash.c',
  'package/xxHash/xxhash.h',
  'package/xxHash/xxh_x86dispatch.c',
  'package/xxHash/xxh_x86dispatch.h'
];

const EXPECTED_PREBUILDS = [
  'package/prebuilds/linux-x64/addon.napi.glibc.node',
  'package/prebuilds/linux-x64/addon.napi.musl.node',
  'package/prebuilds/linux-arm64/addon.napi.glibc.node',
  'package/prebuilds/linux-arm64/addon.napi.musl.node',
  'package/prebuilds/darwin-x64/addon.napi.node',
  'package/prebuilds/darwin-arm64/addon.napi.node',
  'package/prebuilds/win32-x64/addon.napi.node',
  'package/prebuilds/win32-arm64/addon.napi.node'
];

const FORBIDDEN_PATTERNS = [
  /^package\/build\//,
  /^package\/test\//,
  /^package\/scripts\//,
  /^package\/\.github\//,
  /^package\/assets\//,
  /^package\/node_modules\//,
  /^package\/\.git/,
  /\.test\.js$/,
  /^package\/benchmark/,
  /^package\/suppr\.lsan$/
];

function parseArgs(argv) {
  const opts = {
    tarball: null,
    expectPrebuilds: false,
    expectNoPrebuilds: false,
    makeCorruptOut: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tarball') opts.tarball = path.resolve(argv[++i]);
    else if (a === '--expect-prebuilds') opts.expectPrebuilds = true;
    else if (a === '--expect-no-prebuilds') opts.expectNoPrebuilds = true;
    else if (a === '--make-corrupt-tarball') opts.makeCorruptOut = path.resolve(argv[++i]);
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.tarball) {
    throw new Error('Usage: node test/consumer/tarball-audit.js --tarball <file.tgz> [--expect-prebuilds | --expect-no-prebuilds] [--make-corrupt-tarball <out.tgz>]');
  }
  return opts;
}

function listTarball(tarballPath) {
  const out = execFileSync('tar', ['-tzf', tarballPath], { encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^\.\//, ''))
    .filter(Boolean);
}

function makeCorruptTarball(srcTarball, outTarball) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-corrupt-tgz-'));
  try {
    execFileSync('tar', ['-xzf', srcTarball, '-C', tmpDir], { stdio: 'inherit' });
    const pkgDir = path.join(tmpDir, 'package');
    const prebuildsDir = path.join(pkgDir, 'prebuilds');
    fs.rmSync(prebuildsDir, { recursive: true, force: true });

    // Create corrupted (un-loadable) prebuild files for all 8 release targets so
    // node-gyp-build finds a matching prebuild path, dlopen fails, and install.js MUST
    // catch the load failure and compile from source.
    for (const rel of EXPECTED_PREBUILDS) {
      const target = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from('CORRUPT_NOT_A_VALID_NATIVE_BINARY_0123456789'));
    }

    fs.mkdirSync(path.dirname(outTarball), { recursive: true });
    execFileSync('tar', ['-czf', outTarball, '-C', tmpDir, 'package'], { stdio: 'inherit' });
    console.log(`Created corrupted-prebuild tarball: ${outTarball}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function auditTarball(opts) {
  const stat = fs.statSync(opts.tarball);
  assert.ok(stat.size > 0, 'Tarball must be non-empty');
  assert.ok(stat.size < 2 * 1024 * 1024, `Tarball unexpectedly large: ${stat.size} bytes`);

  const entries = listTarball(opts.tarball);
  const entrySet = new Set(entries);

  for (const required of REQUIRED_BASE_FILES) {
    assert.ok(entrySet.has(required), `Missing required file in tarball: ${required}`);
  }

  for (const entry of entries) {
    for (const re of FORBIDDEN_PATTERNS) {
      assert.ok(!re.test(entry), `Forbidden dev/build file leaked into tarball: ${entry}`);
    }
  }

  const prebuildEntries = entries.filter((e) => e.startsWith('package/prebuilds/') && e.endsWith('.node'));
  if (opts.expectPrebuilds) {
    for (const pb of EXPECTED_PREBUILDS) {
      assert.ok(entrySet.has(pb), `Missing expected release prebuild in tarball: ${pb}`);
    }
    assert.equal(
      prebuildEntries.length,
      EXPECTED_PREBUILDS.length,
      `Unexpected prebuild count (${prebuildEntries.length}): ${prebuildEntries.join(', ')}`
    );
  } else if (opts.expectNoPrebuilds) {
    assert.equal(
      prebuildEntries.length,
      0,
      `Expected source-only tarball without prebuilds, found: ${prebuildEntries.join(', ')}`
    );
  }

  console.log(
    `Tarball audit PASS: ${path.basename(opts.tarball)} ` +
    `(${(stat.size / 1024).toFixed(1)} KB, ${entries.length} entries, ${prebuildEntries.length} prebuilds)`
  );
}

const opts = parseArgs(process.argv.slice(2));
auditTarball(opts);
if (opts.makeCorruptOut) {
  makeCorruptTarball(opts.tarball, opts.makeCorruptOut);
}
