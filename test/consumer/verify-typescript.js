#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function parseArgs(argv) {
  const opts = {
    tarball: null,
    tsVersion: '5',
    runLinters: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tarball') opts.tarball = path.resolve(argv[++i]);
    else if (a === '--ts-version') opts.tsVersion = argv[++i];
    else if (a === '--linters') opts.runLinters = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.tarball) {
    throw new Error('Usage: node test/consumer/verify-typescript.js --tarball <tgz> [--ts-version 5|latest] [--linters]');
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

// Named imports + full v2.2 API typing check
const TS_NAMED_BODY = `
import {
  XXHash32,
  XXHash64,
  XXHash3,
  XXHash128,
  type XXHash,
  type HashInput,
  type BinaryInput,
  type StreamInput,
  type Seed32,
  type Seed64,
  type BoundHashFunction
} from 'xxhash-addon';

const input: HashInput = 'hello world';
const bin: BinaryInput = new Uint8Array([1, 2, 3, 4]);
const seed32: Seed32 = 42;
const seed64: Seed64 = 42n;
const streamIn: StreamInput = ['hello ', 'world'];

const digest: Buffer = XXHash3.hash(Buffer.alloc(0));
if (digest.toString('hex') !== '2d06800538d394c2') {
  throw new Error('Unexpected XXHash3 digest');
}

const i32: number = XXHash32.hashInt(input);
const h32: string = XXHash32.hashHex(bin);
const i64: bigint = XXHash64.hashInt(input);
const i3: bigint = XXHash3.hashInt(input);
const i128: bigint = XXHash128.hashInt(input);

const b32: BoundHashFunction<XXHash32, number, 4> = XXHash32.withSeed(seed32);
const b3: BoundHashFunction<XXHash3, bigint, 8> = XXHash3.withSeed(seed64);
const b3Hex: string = b3.hashHex(input);

const secret = new Uint8Array(192);
const bSec: BoundHashFunction<XXHash3, bigint, 8> = XXHash3.withSecret(secret);
const bSecSeed: BoundHashFunction<XXHash128, bigint, 16> = XXHash128.withSecretAndSeed(secret, 7n);

const hasher: XXHash = b3.createHasher();
hasher.update('hello ').update('world');
if (hasher.digestHex() !== b3Hex) throw new Error('Streaming mismatch');
if (hasher.clone().digestHex() !== b3Hex) throw new Error('Clone mismatch');

function _checkStreamInputs(
  nodeStream: NodeJS.ReadableStream,
  webStream: ReadableStream<Uint8Array>,
  binIter: Iterable<Uint8Array>,
  strIter: Iterable<string>,
  asyncIter: AsyncIterable<HashInput>
): void {
  function* genStrings(): Generator<string> { yield 'a'; }
  const validStreams: StreamInput[] = [
    ['hello ', 'world'],
    new Set(['a', 'b']),
    genStrings(),
    binIter,
    strIter,
    asyncIter,
    nodeStream,
    webStream
  ];
  for (const s of validStreams) {
    void XXHash3.hashStream(s);
    void XXHash3.hashStreamInt(s);
    void XXHash3.hashStreamHex(s);
  }
}

void [i32, h32, i64, i3, i128, b32, bSec, bSecSeed, streamIn, _checkStreamInputs];
`;

// Default + combined + namespace + dynamic imports in TypeScript
const TS_ALL_IMPORT_STYLES_ESM = `
import xxhashDefault from 'xxhash-addon';
import xxhashCombined, { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';
import * as xxhashNS from 'xxhash-addon';

async function check(): Promise<void> {
  const expected = '2d06800538d394c2';
  if (xxhashDefault.XXHash3.hashHex('') !== expected) throw new Error('default import mismatch');
  if (xxhashCombined.XXHash3.hashHex('') !== expected) throw new Error('combined import mismatch');
  if (XXHash3.hashHex('') !== expected) throw new Error('named import mismatch');
  if (xxhashNS.XXHash3.hashHex('') !== expected) throw new Error('namespace import mismatch');
  const dyn = await import('xxhash-addon');
  if (dyn.XXHash3.hashHex('') !== expected) throw new Error('dynamic import mismatch');
  void [XXHash32, XXHash64, XXHash128];
}
check().catch((e) => { console.error(e); process.exitCode = 1; });
`;

// CJS import = require(...) style
const TS_CJS_EQUALS_REQUIRE = `
import xxhash = require('xxhash-addon');

const expected = '2d06800538d394c2';
if (xxhash.XXHash3.hashHex('') !== expected) {
  throw new Error('import = require() mismatch');
}
const h: xxhash.XXHash<bigint, 8> = new xxhash.XXHash3(42n);
if (h.update('hello').digestHex() !== xxhash.XXHash3.withSeed(42n).hashHex('hello')) {
  throw new Error('import = require() streaming mismatch');
}
`;

// Negative type tests: every @ts-expect-error MUST actually produce a TS error
const TS_NEGATIVE = `
import { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';

// @ts-expect-error numeric input is not a HashInput
XXHash3.hash(123);
// @ts-expect-error string seed is not a Seed32
XXHash32.withSeed('1234');
// @ts-expect-error string secret is not a BinaryInput
XXHash3.withSecret('not-binary');
// @ts-expect-error XXHash32 does not support withSecret
XXHash32.withSecret(new Uint8Array(192));
// @ts-expect-error XXHash64 does not support withSecretAndSeed
XXHash64.withSecretAndSeed(new Uint8Array(192), 1n);
// @ts-expect-error hashInto must not be exposed
XXHash3.hashInto;
// @ts-expect-error digestInto must not be exposed
new XXHash32().digestInto;
// @ts-expect-error XXHash32.hashInt returns number, not string
const bad32: string = XXHash32.hashInt('x');
// @ts-expect-error XXHash3.hashInt returns bigint, not number
const bad3: number = XXHash3.hashInt('x');
// @ts-expect-error XXHash128.byteLength is literal 16, not 8
const badLen: 8 = XXHash128.byteLength;
// @ts-expect-error hashStream rejects string literal
XXHash3.hashStream('not-a-stream');
declare const plainStr: string;
// @ts-expect-error hashStream rejects string variable
XXHash3.hashStream(plainStr);
declare const strOrArray: string | string[];
// @ts-expect-error hashStream rejects union containing string
XXHash3.hashStream(strOrArray);
// @ts-expect-error hashStream rejects Buffer
XXHash3.hashStream(Buffer.from('not-a-stream'));
void [bad32, bad3, badLen];
`;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), `xxhash-ts-${opts.tsVersion}-`));
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^npm_config_/i.test(key)) delete env[key];
  }

  const failures = [];
  const passes = [];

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
    // 1. Setup main TS workspace with xxhash-addon + typescript + @types/node
    const ws = path.join(baseDir, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    const tgzCopy = path.join(ws, path.basename(opts.tarball));
    fs.copyFileSync(opts.tarball, tgzCopy);
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'ts-consumer', private: true }, null, 2));

    const tsSpec = opts.tsVersion === '5' ? 'typescript@5' : `typescript@${opts.tsVersion}`;
    const installDeps = [`./${path.basename(tgzCopy)}`, tsSpec, '@types/node'];
    if (opts.runLinters) {
      installDeps.push('@arethetypeswrong/cli', 'publint');
    }
    console.log(`Installing ${installDeps.join(' ')}...`);
    const inst = run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...installDeps], ws, env);
    if (inst.status !== 0) {
      throw new Error(`Failed to install TS test deps:\n${inst.stdout}\n${inst.stderr}`);
    }

    const tsc = binPath(ws, 'tsc');
    const ver = run(tsc, ['--version'], ws, env);
    const verText = (ver.stdout || '').trim();
    console.log(`TypeScript version: ${verText}`);
    const majorMatch = verText.match(/Version\s+(\d+)/i);
    const tsMajor = majorMatch ? Number(majorMatch[1]) : 5;

    // Helper to create a subproject inside ws/cases/<id> sharing ws/node_modules
    function runCase(name, { pkgJson, tsconfig, files, runCompiled = [] }) {
      const dir = path.join(ws, 'cases', name.replace(/[^a-zA-Z0-9_-]/g, '_'));
      fs.mkdirSync(dir, { recursive: true });
      if (pkgJson) {
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkgJson, null, 2));
      }
      for (const [rel, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, rel), content);
      }
      fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2));

      const res = run(tsc, ['-p', dir], dir, env);
      if (res.status !== 0) {
        record(name, false, `tsc failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);
        return;
      }
      for (const emitted of runCompiled) {
        const execRes = run(process.execPath, [path.join(dir, emitted)], dir, env);
        if (execRes.status !== 0) {
          record(name, false, `node ${emitted} failed (exit ${execRes.status}):\n${execRes.stdout}\n${execRes.stderr}`);
          return;
        }
      }
      record(name, true);
    }

    // Case 1a: nodenext ESM named imports + strict + verbatimModuleSyntax + exactOptionalPropertyTypes + types: ['node']
    runCase('nodenext-esm-named-strict', {
      pkgJson: { type: 'module' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          strict: true,
          verbatimModuleSyntax: true,
          exactOptionalPropertyTypes: true,
          types: ['node'],
          skipLibCheck: false
        },
        files: ['named.ts']
      },
      files: { 'named.ts': TS_NAMED_BODY },
      runCompiled: ['named.js']
    });

    // Case 1b: types: [] with consumer-side /// <reference types="node" /> resolves DigestBuffer to Buffer
    runCase('nodenext-esm-types-empty-with-node-ref', {
      pkgJson: { type: 'module' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          strict: true,
          verbatimModuleSyntax: true,
          exactOptionalPropertyTypes: true,
          types: [],
          skipLibCheck: false
        },
        files: ['with-buffer.ts']
      },
      files: {
        'with-buffer.ts': [
          '/// <reference types="node" />',
          "import { Buffer } from 'node:buffer';",
          "import { XXHash3, type DigestBuffer } from 'xxhash-addon';",
          'const d: Buffer = XXHash3.hash(Buffer.alloc(0));',
          'const d2: DigestBuffer = d;',
          "if (d2.toString('hex') !== '2d06800538d394c2') throw new Error('Digest mismatch');"
        ].join('\n')
      },
      runCompiled: ['with-buffer.js']
    });

    // Case 1c: types: [] without importing node:buffer falls back cleanly to Uint8Array without leaking Node globals
    runCase('nodenext-esm-types-empty-no-node-globals', {
      pkgJson: { type: 'module' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          lib: ['ES2022'],
          module: 'nodenext',
          moduleResolution: 'nodenext',
          strict: true,
          verbatimModuleSyntax: true,
          exactOptionalPropertyTypes: true,
          types: [],
          skipLibCheck: false
        },
        files: ['no-globals.ts']
      },
      files: {
        'no-globals.ts': [
          "import { XXHash3, type DigestBuffer } from 'xxhash-addon';",
          'const d: Uint8Array = XXHash3.hash(new Uint8Array(0));',
          'const d2: DigestBuffer = d;',
          'if (d2.byteLength !== 8) throw new Error("Digest length mismatch");',
          "if (XXHash3.hashHex('') !== '2d06800538d394c2') throw new Error('Hex mismatch');"
        ].join('\n')
      },
      runCompiled: ['no-globals.js']
    });

    // Case 2: nodenext ESM all import styles (default + combined + named + namespace + dynamic)
    runCase('nodenext-esm-all-import-styles', {
      pkgJson: { type: 'module' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          types: ['node'],
          strict: true,
          skipLibCheck: false
        },
        files: ['all-styles.ts']
      },
      files: { 'all-styles.ts': TS_ALL_IMPORT_STYLES_ESM },
      runCompiled: ['all-styles.js']
    });

    // Case 3: nodenext CJS named + default + import = require() with esModuleInterop: true
    runCase('nodenext-cjs-interop-true', {
      pkgJson: { type: 'commonjs' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          types: ['node'],
          esModuleInterop: true,
          strict: true,
          skipLibCheck: false
        },
        files: ['named.cts', 'all-styles.cts', 'equals-req.cts']
      },
      files: {
        'named.cts': TS_NAMED_BODY,
        'all-styles.cts': TS_ALL_IMPORT_STYLES_ESM,
        'equals-req.cts': TS_CJS_EQUALS_REQUIRE
      },
      runCompiled: ['named.cjs', 'all-styles.cjs', 'equals-req.cjs']
    });

    // Case 4: nodenext CJS with esModuleInterop: false (TS 5.x; removed in TS 7+)
    if (tsMajor < 7) {
      runCase('nodenext-cjs-interop-false', {
        pkgJson: { type: 'commonjs' },
        tsconfig: {
          compilerOptions: {
            target: 'es2022',
            module: 'nodenext',
            moduleResolution: 'nodenext',
            types: ['node'],
            esModuleInterop: false,
            strict: true,
            skipLibCheck: false
          },
          files: ['named.cts', 'equals-req.cts']
        },
        files: {
          'named.cts': TS_NAMED_BODY,
          'equals-req.cts': TS_CJS_EQUALS_REQUIRE
        },
        runCompiled: ['named.cjs', 'equals-req.cjs']
      });
    }

    // Case 5: node16 (.mts + .cts)
    runCase('node16-mts-cts', {
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'node16',
          moduleResolution: 'node16',
          types: ['node'],
          strict: true,
          skipLibCheck: false
        },
        files: ['named.mts', 'named.cts', 'all-styles.mts']
      },
      files: {
        'named.mts': TS_NAMED_BODY,
        'named.cts': TS_NAMED_BODY,
        'all-styles.mts': TS_ALL_IMPORT_STYLES_ESM
      },
      runCompiled: ['named.mjs', 'named.cjs', 'all-styles.mjs']
    });

    // Case 6: bundler resolution with esModuleInterop: true (Vite / Next.js / Bun / esbuild default)
    runCase('bundler-interop-true', {
      pkgJson: { type: 'module' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'esnext',
          moduleResolution: 'bundler',
          types: ['node'],
          esModuleInterop: true,
          verbatimModuleSyntax: true,
          strict: true,
          noEmit: true,
          skipLibCheck: false
        },
        files: ['named.ts', 'all-styles.ts']
      },
      files: {
        'named.ts': TS_NAMED_BODY,
        'all-styles.ts': TS_ALL_IMPORT_STYLES_ESM
      }
    });

    // Case 7: bundler resolution with esModuleInterop: false (TS 5.x; removed in TS 7+)
    if (tsMajor < 7) {
      runCase('bundler-interop-false', {
        pkgJson: { type: 'module' },
        tsconfig: {
          compilerOptions: {
            target: 'es2022',
            module: 'esnext',
            moduleResolution: 'bundler',
            types: ['node'],
            esModuleInterop: false,
            strict: true,
            noEmit: true,
            skipLibCheck: false
          },
          files: ['named.ts', 'all-styles.ts']
        },
        files: {
          'named.ts': TS_NAMED_BODY,
          'all-styles.ts': TS_ALL_IMPORT_STYLES_ESM
        }
      });
    }

    // Case 8 & 9: legacy commonjs + node10 resolution (TS 5.x; node10 removed in TS 7+)
    if (tsMajor < 7) {
      runCase('commonjs-node10-interop-true', {
        pkgJson: { type: 'commonjs' },
        tsconfig: {
          compilerOptions: {
            target: 'es2022',
            module: 'commonjs',
            moduleResolution: 'node',
            types: ['node'],
            esModuleInterop: true,
            strict: true,
            skipLibCheck: false
          },
          files: ['named.ts', 'all-styles.ts', 'equals-req.ts']
        },
        files: {
          'named.ts': TS_NAMED_BODY,
          'all-styles.ts': TS_ALL_IMPORT_STYLES_ESM,
          'equals-req.ts': TS_CJS_EQUALS_REQUIRE
        },
        runCompiled: ['named.js', 'all-styles.js', 'equals-req.js']
      });

      runCase('commonjs-node10-interop-false', {
        pkgJson: { type: 'commonjs' },
        tsconfig: {
          compilerOptions: {
            target: 'es2022',
            module: 'commonjs',
            moduleResolution: 'node',
            types: ['node'],
            esModuleInterop: false,
            strict: true,
            skipLibCheck: false
          },
          files: ['named.ts', 'equals-req.ts']
        },
        files: {
          'named.ts': TS_NAMED_BODY,
          'equals-req.ts': TS_CJS_EQUALS_REQUIRE
        },
        runCompiled: ['named.js', 'equals-req.js']
      });
    }

    // Case 10: Negative type tests (@ts-expect-error)
    runCase('negative-type-tests', {
      pkgJson: { type: 'module' },
      tsconfig: {
        compilerOptions: {
          target: 'es2022',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          types: ['node'],
          strict: true,
          noEmit: true,
          skipLibCheck: false
        },
        files: ['negative.ts']
      },
      files: { 'negative.ts': TS_NEGATIVE }
    });

    // Case 11: Consumer WITHOUT @types/node and WITHOUT DOM libs (since @types/node is an optional peerDep)
    {
      const noNodeTypesDir = path.join(baseDir, 'no-types-node');
      fs.mkdirSync(noNodeTypesDir, { recursive: true });
      const tgz2 = path.join(noNodeTypesDir, path.basename(opts.tarball));
      fs.copyFileSync(opts.tarball, tgz2);
      fs.writeFileSync(path.join(noNodeTypesDir, 'package.json'), JSON.stringify({ name: 'no-types-node', private: true, type: 'module' }));
      const inst2 = run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', `./${path.basename(tgz2)}`, tsSpec], noNodeTypesDir, env);
      if (inst2.status !== 0) {
        record('without-types-node', false, `install failed:\n${inst2.stdout}\n${inst2.stderr}`);
      } else {
        fs.writeFileSync(
          path.join(noNodeTypesDir, 'use.ts'),
          [
            "import { XXHash32, XXHash64, XXHash3, XXHash128, type DigestBuffer, type NodeReadableLike, type WebReadableStreamLike, type StreamInput } from 'xxhash-addon';",
            'const bytes = new Uint8Array([1, 2, 3]);',
            'const d: Uint8Array = XXHash3.hash(bytes);',
            'const d2: DigestBuffer = XXHash128.withSeed(7n).hash(bytes);',
            'const i32: number = XXHash32.hashInt(bytes);',
            'const i64: bigint = XXHash64.hashInt(bytes);',
            'const hex: string = XXHash3.hashHex(bytes);',
            'const h = XXHash3.createHasher(42n).update(bytes);',
            'const dh: Uint8Array = h.digest();',
            'const p1: Promise<Uint8Array> = XXHash3.hashStream([bytes, "abc"]);',
            'const p2: Promise<string> = XXHash3.hashStreamHex(new Set(["a", "b"]));',
            'function checkStreams(nr: NodeReadableLike, wr: WebReadableStreamLike<Uint8Array>, ai: AsyncIterable<Uint8Array>): void {',
            '  const xs: StreamInput[] = [nr, wr, ai];',
            '  void xs;',
            '}',
            'void [d, d2, i32, i64, hex, dh, p1, p2, checkStreams];'
          ].join('\n') + '\n'
        );
        fs.writeFileSync(
          path.join(noNodeTypesDir, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              target: 'es2022',
              lib: ['ES2022'],
              module: 'nodenext',
              moduleResolution: 'nodenext',
              strict: true,
              exactOptionalPropertyTypes: true,
              noEmit: true,
              skipLibCheck: false
            },
            files: ['use.ts']
          }, null, 2)
        );
        const res = run(binPath(noNodeTypesDir, 'tsc'), ['-p', noNodeTypesDir], noNodeTypesDir, env);
        record('without-types-node', res.status === 0, `${res.stdout}\n${res.stderr}`);
      }
    }

    // Optional package & type linters: publint --strict and @arethetypeswrong/cli (attw)
    if (opts.runLinters) {
      const publintRes = run(binPath(ws, 'publint'), ['--strict', tgzCopy], ws, env);
      record('publint --strict', publintRes.status === 0, `${publintRes.stdout}\n${publintRes.stderr}`);

      const attwRes = run(binPath(ws, 'attw'), [tgzCopy], ws, env);
      record('attw (@arethetypeswrong/cli)', attwRes.status === 0, `${attwRes.stdout}\n${attwRes.stderr}`);
    }

    console.log(`\nTypeScript matrix summary (${tsSpec}): ${passes.length} passed, ${failures.length} failed.`);
    if (failures.length > 0) {
      console.error('Failed cases:', failures.map((f) => f.name).join(', '));
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

main();
