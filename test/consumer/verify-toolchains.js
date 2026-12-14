#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CONSUMER_DIR = __dirname;

function parseArgs(argv) {
  const opts = {
    tarball: null,
    only: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tarball') opts.tarball = path.resolve(argv[++i]);
    else if (a === '--only') opts.only = new Set(argv[++i].split(','));
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.tarball) {
    throw new Error('Usage: node test/consumer/verify-toolchains.js --tarball <tgz> [--only tool1,tool2]');
  }
  return opts;
}

function run(cmd, args, cwd, env) {
  const isWin = process.platform === 'win32';
  return spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    shell: isWin && (!path.isAbsolute(cmd) || /\.(cmd|bat)$/i.test(cmd)),
    stdio: 'pipe'
  });
}

function binPath(dir, name) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  return path.join(dir, 'node_modules', '.bin', name + ext);
}

function shouldRun(opts, name) {
  return !opts.only || opts.only.has(name);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-toolchains-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^npm_config_/i.test(key)) delete env[key];
  }

  const passes = [];
  const failures = [];
  function record(name, ok, detail = '') {
    if (ok) {
      passes.push(name);
      console.log(`  PASS: ${name}`);
    } else {
      failures.push({ name, detail });
      console.error(`  FAIL: ${name}\n${detail}`);
    }
  }

  try {
    // Shared base workspace with xxhash-addon installed once
    const ws = path.join(baseDir, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    const tgzCopy = path.join(ws, path.basename(opts.tarball));
    fs.copyFileSync(opts.tarball, tgzCopy);
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'toolchain-consumer', private: true }, null, 2));

    const devDeps = [];
    if (shouldRun(opts, 'tsx')) devDeps.push('tsx');
    if (shouldRun(opts, 'esbuild')) devDeps.push('esbuild');
    if (shouldRun(opts, 'webpack')) devDeps.push('webpack', 'webpack-cli');
    if (shouldRun(opts, 'vitest')) devDeps.push('vitest');
    if (shouldRun(opts, 'jest')) devDeps.push('jest');

    console.log(`Installing xxhash-addon + toolchains: ${devDeps.join(', ') || '(none)'}...`);
    const inst = run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', `./${path.basename(tgzCopy)}`, ...devDeps], ws, env);
    if (inst.status !== 0) {
      throw new Error(`Toolchain install failed:\n${inst.stdout}\n${inst.stderr}`);
    }

    // 1. Project with "type": "module" running plain .js ESM with ALL import styles
    if (shouldRun(opts, 'project-esm-mode')) {
      const dir = path.join(ws, 'proj-esm');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'proj-esm', private: true, type: 'module' }));
      fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-esm.mjs'), path.join(dir, 'index.js'));
      fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-cjs.cjs'), path.join(dir, 'index.cjs'));
      const r1 = run(process.execPath, [path.join(dir, 'index.js')], dir, env);
      const r2 = run(process.execPath, [path.join(dir, 'index.cjs')], dir, env);
      record('project-esm-mode', r1.status === 0 && r2.status === 0, `${r1.stdout}${r1.stderr}${r2.stdout}${r2.stderr}`);
    }

    // 2. Project with "type": "commonjs" running plain .js CJS + .mjs ESM
    if (shouldRun(opts, 'project-cjs-mode')) {
      const dir = path.join(ws, 'proj-cjs');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'proj-cjs', private: true, type: 'commonjs' }));
      fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-cjs.cjs'), path.join(dir, 'index.js'));
      fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-esm.mjs'), path.join(dir, 'index.mjs'));
      const r1 = run(process.execPath, [path.join(dir, 'index.js')], dir, env);
      const r2 = run(process.execPath, [path.join(dir, 'index.mjs')], dir, env);
      record('project-cjs-mode', r1.status === 0 && r2.status === 0, `${r1.stdout}${r1.stderr}${r2.stdout}${r2.stderr}`);
    }

    // 3. Node.js native TypeScript execution (type stripping on Node 22.6+ / 24 / 26)
    if (shouldRun(opts, 'node-native-ts')) {
      const nodeMajor = Number(process.versions.node.split('.')[0]);
      if (nodeMajor >= 22) {
        const dir = path.join(ws, 'proj-native-ts');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
        fs.writeFileSync(
          path.join(dir, 'app.mts'),
          `import assert from 'node:assert/strict';
import xxhashDefault from 'xxhash-addon';
import { XXHash32, XXHash64, XXHash3, XXHash128, type HashInput } from 'xxhash-addon';
import * as xxhashNS from 'xxhash-addon';

const msg: HashInput = 'native node ts 🚀';
assert.equal(XXHash3.hashHex(''), '2d06800538d394c2');
assert.equal(xxhashDefault.XXHash3.hashHex(msg), XXHash3.hashHex(msg));
assert.equal(xxhashNS.XXHash128.hashHex(msg), XXHash128.hashHex(msg));
assert.equal(XXHash32.hashInt(''), 0x02cc5d05);
assert.equal(XXHash64.hashInt(''), 0xef46db3751d8e999n);
`
        );
        const args = nodeMajor >= 24 ? [path.join(dir, 'app.mts')] : ['--experimental-strip-types', path.join(dir, 'app.mts')];
        const r = run(process.execPath, args, dir, env);
        record('node-native-ts', r.status === 0, `${r.stdout}\n${r.stderr}`);
      }
    }

    // 4. tsx (CJS .ts + ESM .mts)
    if (shouldRun(opts, 'tsx')) {
      const dir = path.join(ws, 'proj-tsx');
      fs.mkdirSync(dir, { recursive: true });
      const tsCode = `import assert from 'node:assert/strict';
import xxhashDefault from 'xxhash-addon';
import { XXHash32, XXHash64, XXHash3, XXHash128, type HashInput } from 'xxhash-addon';
import * as xxhashNS from 'xxhash-addon';

const input: HashInput = 'tsx test 🚀';
assert.equal(XXHash3.hashHex(''), '2d06800538d394c2');
assert.equal(xxhashDefault.XXHash3.hashHex(input), XXHash3.hashHex(input));
assert.equal(xxhashNS.XXHash128.hashHex(input), XXHash128.hashHex(input));
assert.equal(XXHash32.hashHex(''), '02cc5d05');
assert.equal(XXHash64.hashHex(''), 'ef46db3751d8e999');
`;
      fs.writeFileSync(path.join(dir, 'cjs.ts'), tsCode);
      fs.writeFileSync(path.join(dir, 'esm.mts'), tsCode);
      const tsx = binPath(ws, 'tsx');
      const r1 = run(tsx, [path.join(dir, 'cjs.ts')], dir, env);
      const r2 = run(tsx, [path.join(dir, 'esm.mts')], dir, env);
      record('tsx', r1.status === 0 && r2.status === 0, `${r1.stdout}${r1.stderr}${r2.stdout}${r2.stderr}`);
    }

    // 5. esbuild bundling (CJS + ESM outputs with --external:xxhash-addon)
    if (shouldRun(opts, 'esbuild')) {
      const dir = path.join(ws, 'proj-esbuild');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'entry.ts'),
        `import assert from 'node:assert/strict';
import xxhashDefault from 'xxhash-addon';
import { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';
import * as xxhashNS from 'xxhash-addon';

assert.equal(XXHash3.hashHex(''), '2d06800538d394c2');
assert.equal(xxhashDefault.XXHash3.hashHex('esbuild'), XXHash3.hashHex('esbuild'));
assert.equal(xxhashNS.XXHash128.hashHex('esbuild'), XXHash128.hashHex('esbuild'));
assert.equal(XXHash32.hashHex(''), '02cc5d05');
assert.equal(XXHash64.hashHex(''), 'ef46db3751d8e999');
`
      );
      const esbuild = binPath(ws, 'esbuild');
      const bCjs = run(esbuild, [
        path.join(dir, 'entry.ts'),
        '--bundle', '--platform=node', '--format=cjs', '--external:xxhash-addon',
        `--outfile=${path.join(dir, 'out.cjs')}`
      ], dir, env);
      const bEsm = run(esbuild, [
        path.join(dir, 'entry.ts'),
        '--bundle', '--platform=node', '--format=esm', '--external:xxhash-addon',
        `--outfile=${path.join(dir, 'out.mjs')}`
      ], dir, env);
      const rCjs = bCjs.status === 0 ? run(process.execPath, [path.join(dir, 'out.cjs')], dir, env) : bCjs;
      const rEsm = bEsm.status === 0 ? run(process.execPath, [path.join(dir, 'out.mjs')], dir, env) : bEsm;
      record(
        'esbuild (cjs + esm)',
        bCjs.status === 0 && bEsm.status === 0 && rCjs.status === 0 && rEsm.status === 0,
        `${bCjs.stdout}${bCjs.stderr}${rCjs.stdout}${rCjs.stderr}${bEsm.stdout}${bEsm.stderr}${rEsm.stdout}${rEsm.stderr}`
      );
    }

    // 6. webpack (target: 'node', externals: ['xxhash-addon'])
    if (shouldRun(opts, 'webpack')) {
      const dir = path.join(ws, 'proj-webpack');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'entry.mjs'),
        `import assert from 'node:assert/strict';
import xxhashDefault from 'xxhash-addon';
import { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';
import * as xxhashNS from 'xxhash-addon';

assert.equal(XXHash3.hashHex(''), '2d06800538d394c2');
assert.equal(xxhashDefault.XXHash3.hashHex('webpack'), XXHash3.hashHex('webpack'));
assert.equal(xxhashNS.XXHash128.hashHex('webpack'), XXHash128.hashHex('webpack'));
assert.equal(XXHash32.hashHex(''), '02cc5d05');
assert.equal(XXHash64.hashHex(''), 'ef46db3751d8e999');
`
      );
      fs.writeFileSync(
        path.join(dir, 'webpack.config.cjs'),
        `const path = require('node:path');
module.exports = {
  mode: 'production',
  target: 'node',
  entry: path.join(__dirname, 'entry.mjs'),
  externals: { 'xxhash-addon': 'commonjs xxhash-addon' },
  output: { path: path.join(__dirname, 'dist'), filename: 'bundle.cjs' }
};
`
      );
      const webpack = binPath(ws, 'webpack');
      const b = run(webpack, ['--config', path.join(dir, 'webpack.config.cjs')], dir, env);
      const r = b.status === 0 ? run(process.execPath, [path.join(dir, 'dist', 'bundle.cjs')], dir, env) : b;
      record('webpack (node target)', b.status === 0 && r.status === 0, `${b.stdout}${b.stderr}${r.stdout}${r.stderr}`);
    }

    // 7. Vite / Vitest (Vite Node module runner + CJS interop)
    if (shouldRun(opts, 'vitest')) {
      const dir = path.join(ws, 'proj-vitest');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
      fs.writeFileSync(
        path.join(dir, 'addon.test.ts'),
        `import { describe, it, expect } from 'vitest';
import xxhashDefault from 'xxhash-addon';
import { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';
import * as xxhashNS from 'xxhash-addon';

describe('xxhash-addon under vitest', () => {
  it('supports default, named, and namespace imports', () => {
    expect(XXHash3.hashHex('')).toBe('2d06800538d394c2');
    expect(xxhashDefault.XXHash3.hashHex('vitest')).toBe(XXHash3.hashHex('vitest'));
    expect(xxhashNS.XXHash128.hashHex('vitest')).toBe(XXHash128.hashHex('vitest'));
    expect(XXHash32.hashInt('')).toBe(0x02cc5d05);
    expect(XXHash64.hashInt('')).toBe(0xef46db3751d8e999n);
  });

  it('handles binary inputs and streaming', async () => {
    const seeded = XXHash3.withSeed(42n);
    expect(await seeded.hashStreamHex(['vi', Buffer.from('test')])).toBe(seeded.hashHex('vitest'));
  });
});
`
      );
      const vitest = binPath(ws, 'vitest');
      const r = run(vitest, ['run', '--root', dir], dir, env);
      record('vite / vitest', r.status === 0, `${r.stdout}\n${r.stderr}`);
    }

    // 8. Jest (tests inside Jest's node:vm sandbox realm!)
    if (shouldRun(opts, 'jest')) {
      const dir = path.join(ws, 'proj-jest');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'jest.config.cjs'),
        `module.exports = { testEnvironment: 'node', rootDir: __dirname };\n`
      );
      fs.writeFileSync(
        path.join(dir, 'addon.test.js'),
        `const addon = require('xxhash-addon');
const { XXHash32, XXHash64, XXHash3, XXHash128 } = require('xxhash-addon');

test('Jest VM-realm TypedArrays, ArrayBuffer, SharedArrayBuffer, DataView, and seeds', async () => {
  expect(addon.XXHash3).toBe(XXHash3);
  expect(XXHash3.hashHex('')).toBe('2d06800538d394c2');

  const u8 = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const i32 = new Int32Array(u8.buffer);
  const dv = new DataView(u8.buffer);
  const ab = u8.buffer.slice(0);
  const sab = new SharedArrayBuffer(8);
  new Uint8Array(sab).set(u8);
  const buf = Buffer.from(u8);

  for (const Cls of [XXHash32, XXHash64, XXHash3, XXHash128]) {
    const ref = Cls.hashHex(buf);
    expect(Cls.hashHex(u8)).toBe(ref);
    expect(Cls.hashHex(i32)).toBe(ref);
    expect(Cls.hashHex(dv)).toBe(ref);
    expect(Cls.hashHex(ab)).toBe(ref);
    expect(Cls.hashHex(sab)).toBe(ref);
    expect(new Cls().update(u8).digestHex()).toBe(ref);
    expect(new Cls().update(sab).digestHex()).toBe(ref);
  }

  // Jest-realm binary seed & secret
  const seed4 = new Uint8Array([0x00, 0x00, 0x00, 0x2a]);
  expect(XXHash32.withSeed(seed4).hashHex(u8)).toBe(XXHash32.withSeed(42).hashHex(u8));

  const sec = new Uint8Array(192).fill(0x33);
  expect(XXHash3.withSecret(sec).hashHex(u8)).toBe(new XXHash3(sec).update(u8).digestHex());
  expect(await XXHash3.hashStreamHex([u8.subarray(0, 4), u8.subarray(4)])).toBe(XXHash3.hashHex(buf));
});
`
      );
      const jest = binPath(ws, 'jest');
      const r = run(jest, ['--config', path.join(dir, 'jest.config.cjs'), '--ci'], dir, env);
      record('jest (vm realm)', r.status === 0, `${r.stdout}\n${r.stderr}`);
    }

    console.log(`\nToolchain matrix summary: ${passes.length} passed, ${failures.length} failed.`);
    if (failures.length > 0) {
      console.error('Failed toolchains:', failures.map((f) => f.name).join(', '));
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

main();
