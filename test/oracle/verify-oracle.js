#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Readable } = require('node:stream');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const XXHASH_DIR = path.join(REPO_ROOT, 'xxHash');
const ORACLE_SRC = path.join(__dirname, 'xxh_oracle.c');

const PRIME32 = 2654435761n;
const PRIME64 = 11400714785074694797n;
const U64_MASK = 0xffffffffffffffffn;

function parseArgs(argv) {
  const opts = {
    addonPath: path.join(REPO_ROOT, 'xxhash-addon.js'),
    skipXxhsum: false,
    oracleBin: null,
    xxhsumBin: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--addon') opts.addonPath = path.resolve(argv[++i]);
    else if (a === '--skip-xxhsum') opts.skipXxhsum = true;
    else if (a === '--oracle-bin') opts.oracleBin = path.resolve(argv[++i]);
    else if (a === '--xxhsum-bin') opts.xxhsumBin = path.resolve(argv[++i]);
    else throw new Error(`Unknown option: ${a}`);
  }
  return opts;
}

/** Deterministic byte generator identical to upstream XSUM_fillTestBuffer & xxh_oracle.c */
function fillGenerated(len, seedBigInt) {
  const buf = Buffer.allocUnsafe(len);
  let byteGen = BigInt(seedBigInt) & U64_MASK;
  for (let i = 0; i < len; i++) {
    buf[i] = Number((byteGen >> 56n) & 0xffn);
    byteGen = (byteGen * PRIME64) & U64_MASK;
  }
  return buf;
}

function hexU64(n) {
  return (BigInt(n) & U64_MASK).toString(16);
}

function u32BEBuf(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

function u64BEBuf(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n) & U64_MASK, 0);
  return b;
}

function isMsvcCompiler(cc) {
  return /(?:^|[\\/])(cl|clang-cl)(?:\.exe)?$/i.test(cc);
}

/**
 * Removes sanitizer preload/options env vars when spawning the C compiler or
 * uninstrumented upstream oracle binaries, so ASan/LSan only instrument the
 * Node.js process loading xxhash-addon and never break clang/ld.
 */
function cleanToolEnv() {
  const env = { ...process.env };
  for (const k of ['LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'ASAN_OPTIONS', 'LSAN_OPTIONS', 'UBSAN_OPTIONS', 'TSAN_OPTIONS']) {
    delete env[k];
  }
  return env;
}

function findCompiler() {
  const env = cleanToolEnv();
  const candidates = [];
  if (process.env.ORACLE_CC) candidates.push(process.env.ORACLE_CC);
  if (process.env.CC) candidates.push(process.env.CC);
  if (process.platform === 'win32') {
    candidates.push('cl', 'clang-cl', 'clang', 'gcc');
  } else {
    candidates.push('clang', 'gcc', 'cc');
  }
  for (const cc of candidates) {
    const msvc = isMsvcCompiler(cc);
    const res = spawnSync(cc, msvc ? [] : ['--version'], {
      encoding: 'utf8',
      stdio: 'pipe',
      env
    });
    if (!res.error && (res.status === 0 || msvc)) {
      return cc;
    }
  }
  throw new Error(`No C compiler found to build upstream xxHash oracle (tried: ${candidates.join(', ')})`);
}

function compileC(cc, sources, outPath, extraFlags = []) {
  const isMsvcStyle = isMsvcCompiler(cc);
  const args = isMsvcStyle
    ? ['/nologo', '/O2', `/I${XXHASH_DIR}`, ...extraFlags, ...sources, `/Fe:${outPath}`]
    : ['-O2', `-I${XXHASH_DIR}`, ...extraFlags, ...sources, '-o', outPath];

  const res = spawnSync(cc, args, {
    encoding: 'utf8',
    cwd: path.dirname(outPath),
    env: cleanToolEnv()
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `Failed to compile ${path.basename(outPath)} with ${cc}:\n` +
      `Command: ${cc} ${args.join(' ')}\n` +
      `stdout: ${res.stdout || ''}\nstderr: ${res.stderr || ''}\nerror: ${res.error || ''}`
    );
  }
}

function buildOracleBinaries(tmpDir, opts) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const needOracle = !opts.oracleBin;
  const needXxhsum = !opts.skipXxhsum && !opts.xxhsumBin;
  const cc = (needOracle || needXxhsum) ? findCompiler() : null;

  let oracleBin = opts.oracleBin;
  if (needOracle) {
    oracleBin = path.join(tmpDir, `xxh_oracle${ext}`);
    compileC(cc, [ORACLE_SRC, path.join(XXHASH_DIR, 'xxhash.c')], oracleBin, [
      /(?:^|[\\/])(cl|clang-cl)(?:\.exe)?$/i.test(cc) ? '/DXXH_VECTOR=0' : '-DXXH_VECTOR=0'
    ]);
  }

  let xxhsumBin = opts.xxhsumBin;
  if (needXxhsum) {
    xxhsumBin = path.join(tmpDir, `xxhsum${ext}`);
    const cliDir = path.join(XXHASH_DIR, 'cli');
    const cliSources = [
      path.join(XXHASH_DIR, 'xxhash.c'),
      path.join(cliDir, 'xxhsum.c'),
      path.join(cliDir, 'xsum_os_specific.c'),
      path.join(cliDir, 'xsum_arch.c'),
      path.join(cliDir, 'xsum_bench.c'),
      path.join(cliDir, 'xsum_output.c'),
      path.join(cliDir, 'xsum_sanity_check.c')
    ];
    compileC(cc, cliSources, xxhsumBin, [
      /(?:^|[\\/])(cl|clang-cl)(?:\.exe)?$/i.test(cc) ? `/I${cliDir}` : `-I${cliDir}`
    ]);
  }

  return { oracleBin, xxhsumBin };
}

function queryOracleBatch(oracleBin, commands) {
  if (commands.length === 0) return [];
  const input = commands.join('\n') + '\n';
  const res = spawnSync(oracleBin, [], {
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: cleanToolEnv()
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `Oracle failed (status=${res.status}):\nstderr: ${res.stderr}\nerror: ${res.error}`
    );
  }
  const lines = res.stdout.trim().split(/\r?\n/);
  assert.equal(
    lines.length,
    commands.length,
    `Oracle line count mismatch: expected ${commands.length}, got ${lines.length}`
  );
  return lines;
}

function checkAllOutputs(label, width, expectedHex, actualBuf, actualInt, actualHex) {
  assert.equal(actualHex, expectedHex, `${label}: hex mismatch`);
  assert.ok(Buffer.isBuffer(actualBuf), `${label}: hash/digest must return Buffer`);
  assert.equal(actualBuf.length, width, `${label}: Buffer byteLength`);
  assert.equal(actualBuf.toString('hex'), expectedHex, `${label}: Buffer mismatch`);
  const expectedIntType = width === 4 ? 'number' : 'bigint';
  assert.equal(typeof actualInt, expectedIntType, `${label}: int type`);
  assert.equal(
    actualInt.toString(16).padStart(width * 2, '0'),
    expectedHex,
    `${label}: int mismatch`
  );
}

function parseXxhsumDigest(stdout, flag) {
  // GNU coreutils / xxhsum prepends '\' when a filename contains backslashes (Windows)
  const rawToken = stdout.trim().split(/\s+/)[0];
  const unescaped = rawToken.replace(/^\\/, '');
  const hex = (flag === '-H3' ? unescaped.replace(/^XXH3_/i, '') : unescaped).toLowerCase();
  return { rawToken, hex };
}

async function runXxhsumCrossCheck(xxhsumBin, addon, tmpDir) {
  console.log('Upstream xxhsum CLI cross-check (files & stdin, unseeded & seeded)...');
  const toolEnv = cleanToolEnv();
  const { XXHash32, XXHash64, XXHash3, XXHash128 } = addon;
  const algos = [
    { name: 'XXHash32', flag: '-H0', Cls: XXHash32, width: 4, seeds: [0n, 42n, PRIME32, 0xffffffffn] },
    { name: 'XXHash64', flag: '-H1', Cls: XXHash64, width: 8, seeds: [0n, 42n, PRIME32, PRIME64] },
    { name: 'XXHash128', flag: '-H2', Cls: XXHash128, width: 16, seeds: [0n, 42n, PRIME32, PRIME64] },
    { name: 'XXHash3', flag: '-H3', Cls: XXHash3, width: 8, seeds: [0n, 42n, PRIME32, PRIME64] }
  ];
  const lengths = [0, 1, 14, 222, 240, 241, 512, 2048, 2240, 65536, 1048576];
  let checks = 0;

  for (const len of lengths) {
    const data = fillGenerated(len, PRIME32);
    const fileName = `sample-${len}.bin`;
    const filePath = path.join(tmpDir, fileName);
    fs.writeFileSync(filePath, data);

    for (const { name, flag, Cls, width, seeds } of algos) {
      // Unseeded via file
      const fileRes = spawnSync(xxhsumBin, [flag, fileName], { encoding: 'utf8', cwd: tmpDir, env: toolEnv });
      assert.equal(fileRes.status, 0, `xxhsum ${flag} failed: ${fileRes.stderr}`);
      const { rawToken, hex: expectedHex } = parseXxhsumDigest(fileRes.stdout, flag);
      assert.equal(expectedHex.length, width * 2, `xxhsum ${flag} digest width (raw=${rawToken})`);

      checkAllOutputs(
        `xxhsum ${name}[${len}]`,
        width,
        expectedHex,
        Cls.hash(data),
        Cls.hashInt(data),
        Cls.hashHex(data)
      );
      assert.equal(await Cls.hashStreamHex(fs.createReadStream(filePath)), expectedHex);
      checks += 2;

      // Seeded via stdin (subset of lengths to stay fast while hitting <=240, >240, and 1MB)
      if (len === 0 || len === 1 || len === 240 || len === 241 || len === 2240 || len === 1048576) {
        for (const seed of seeds) {
          const args = seed === 0n ? [flag] : [flag, '--seed', seed.toString()];
          const stdinRes = spawnSync(xxhsumBin, args, {
            input: data,
            encoding: 'utf8',
            maxBuffer: 4 * 1024 * 1024,
            env: toolEnv
          });
          assert.equal(stdinRes.status, 0, `xxhsum ${args.join(' ')} failed: ${stdinRes.stderr}`);
          const { hex: seededHex } = parseXxhsumDigest(stdinRes.stdout, flag);
          const bound = Cls.withSeed(width === 4 ? Number(seed) : seed);
          checkAllOutputs(
            `xxhsum ${name}[${len}] seed=${seed}`,
            width,
            seededHex,
            bound.hash(data),
            bound.hashInt(data),
            bound.hashHex(data)
          );
          assert.equal(await bound.hashStreamHex(fs.createReadStream(filePath)), seededHex);
          checks += 2;
        }
      }
    }
  }
  console.log(`  PASS: ${checks} xxhsum CLI checks matched bit-for-bit.`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const addon = require(opts.addonPath);
  const { XXHash32, XXHash64, XXHash3, XXHash128 } = addon;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-oracle-'));
  try {
    const { oracleBin, xxhsumBin } = buildOracleBinaries(tmpDir, opts);

    // ── 1. Exhaustive length sweep 0..512 + SIMD / block / large boundaries ──
    console.log('Oracle 1/6: Exhaustive length sweep (0..512 byte-by-byte + boundaries up to 1 MB)...');
    const sweepLengths = [];
    for (let i = 0; i <= 512; i++) sweepLengths.push(i);
    sweepLengths.push(
      513, 767, 768, 1023, 1024, 1025, 1920, 2047, 2048, 2049,
      2099, 2240, 2367, 4095, 4096, 4097, 8192, 16384,
      65535, 65536, 65537, 131072, 262144, 1048576
    );
    const maxLen = sweepLengths[sweepLengths.length - 1];
    const masterBuf = fillGenerated(maxLen, PRIME32);
    const defaultSecretSpec = `gen:${hexU64(0x123456789abcdef0n)}:192`;
    const defaultSecret = fillGenerated(192, 0x123456789abcdef0n);

    const sweepCases = [];
    const sweepCmds = [];
    for (const len of sweepLengths) {
      const dataSpec = `gen:${hexU64(PRIME32)}:${len}`;
      sweepCases.push({ algo: 'xxh32', mode: 'default', seed: 0n, len });
      sweepCmds.push(`xxh32 default 0 - ${dataSpec}`);
      sweepCases.push({ algo: 'xxh32', mode: 'seed', seed: PRIME32, len });
      sweepCmds.push(`xxh32 seed ${hexU64(PRIME32)} - ${dataSpec}`);

      sweepCases.push({ algo: 'xxh64', mode: 'default', seed: 0n, len });
      sweepCmds.push(`xxh64 default 0 - ${dataSpec}`);
      sweepCases.push({ algo: 'xxh64', mode: 'seed', seed: PRIME64, len });
      sweepCmds.push(`xxh64 seed ${hexU64(PRIME64)} - ${dataSpec}`);

      sweepCases.push({ algo: 'xxh3', mode: 'default', seed: 0n, len });
      sweepCmds.push(`xxh3 default 0 - ${dataSpec}`);
      sweepCases.push({ algo: 'xxh3', mode: 'seed', seed: PRIME64, len });
      sweepCmds.push(`xxh3 seed ${hexU64(PRIME64)} - ${dataSpec}`);
      sweepCases.push({ algo: 'xxh3', mode: 'secret', seed: 0n, len });
      sweepCmds.push(`xxh3 secret 0 ${defaultSecretSpec} ${dataSpec}`);
      sweepCases.push({ algo: 'xxh3', mode: 'secret_and_seed', seed: PRIME64, len });
      sweepCmds.push(`xxh3 secret_and_seed ${hexU64(PRIME64)} ${defaultSecretSpec} ${dataSpec}`);

      sweepCases.push({ algo: 'xxh128', mode: 'default', seed: 0n, len });
      sweepCmds.push(`xxh128 default 0 - ${dataSpec}`);
      sweepCases.push({ algo: 'xxh128', mode: 'seed', seed: PRIME64, len });
      sweepCmds.push(`xxh128 seed ${hexU64(PRIME64)} - ${dataSpec}`);
      sweepCases.push({ algo: 'xxh128', mode: 'secret', seed: 0n, len });
      sweepCmds.push(`xxh128 secret 0 ${defaultSecretSpec} ${dataSpec}`);
      sweepCases.push({ algo: 'xxh128', mode: 'secret_and_seed', seed: PRIME64, len });
      sweepCmds.push(`xxh128 secret_and_seed ${hexU64(PRIME64)} ${defaultSecretSpec} ${dataSpec}`);
    }

    const sweepExpected = queryOracleBatch(oracleBin, sweepCmds);

    const bound32Seed = XXHash32.withSeed(Number(PRIME32));
    const bound64Seed = XXHash64.withSeed(PRIME64);
    const bound3Seed = XXHash3.withSeed(PRIME64);
    const bound3Secret = XXHash3.withSecret(defaultSecret);
    const bound3SecSeed = XXHash3.withSecretAndSeed(defaultSecret, PRIME64);
    const bound128Seed = XXHash128.withSeed(PRIME64);
    const bound128Secret = XXHash128.withSecret(defaultSecret);
    const bound128SecSeed = XXHash128.withSecretAndSeed(defaultSecret, PRIME64);

    for (let i = 0; i < sweepCases.length; i++) {
      const c = sweepCases[i];
      const expected = sweepExpected[i];
      const slice = masterBuf.subarray(0, c.len);
      const label = `${c.algo}/${c.mode}[len=${c.len}]`;

      let api;
      let width;
      if (c.algo === 'xxh32') {
        width = 4;
        api = c.mode === 'default' ? XXHash32 : bound32Seed;
      } else if (c.algo === 'xxh64') {
        width = 8;
        api = c.mode === 'default' ? XXHash64 : bound64Seed;
      } else if (c.algo === 'xxh3') {
        width = 8;
        api = c.mode === 'default' ? XXHash3
          : c.mode === 'seed' ? bound3Seed
          : c.mode === 'secret' ? bound3Secret
          : bound3SecSeed;
      } else {
        width = 16;
        api = c.mode === 'default' ? XXHash128
          : c.mode === 'seed' ? bound128Seed
          : c.mode === 'secret' ? bound128Secret
          : bound128SecSeed;
      }

      // One-shot hash, hashInt, hashHex
      checkAllOutputs(label, width, expected, api.hash(slice), api.hashInt(slice), api.hashHex(slice));

      // Streaming single-update + digest / digestInt / digestHex
      const hasher = api.createHasher();
      hasher.update(slice);
      checkAllOutputs(`${label} stream`, width, expected, hasher.digest(), hasher.digestInt(), hasher.digestHex());
    }
    console.log(`  PASS: ${sweepCases.length} sweep combinations (one-shot + streaming × 3 formats = ${sweepCases.length * 6} assertions).`);

    // ── 2. Seed edge cases & all seed representations (number, bigint, 4B/8B BE binary) ──
    console.log('Oracle 2/6: Seed edge cases & all seed representations...');
    const seedTestLengths = [0, 1, 16, 128, 240, 241, 2048];
    const seeds32 = [0, 1, 42, 0x7fffffff, 2654435761, 0xffffffff];
    const seeds64 = [
      0n, 1n, 42n, 0x7fffffffn, 2654435761n, 0xffffffffn,
      BigInt(Number.MAX_SAFE_INTEGER), 0x8000000000000000n, PRIME64, 0xffffffffffffffffn
    ];

    const seedCmds = [];
    const seedCases = [];
    for (const len of seedTestLengths) {
      const dataSpec = `gen:${hexU64(PRIME32)}:${len}`;
      for (const s of seeds32) {
        seedCases.push({ algo: 'xxh32', seed: BigInt(s), len });
        seedCmds.push(`xxh32 seed ${hexU64(s)} - ${dataSpec}`);
      }
      for (const s of seeds64) {
        for (const algo of ['xxh64', 'xxh3', 'xxh128']) {
          seedCases.push({ algo, seed: s, len });
          seedCmds.push(`${algo} seed ${hexU64(s)} - ${dataSpec}`);
        }
      }
      // secret_and_seed with seed = 0n and edge seeds
      for (const s of [0n, 1n, 0xffffffffn, 0xffffffffffffffffn]) {
        for (const algo of ['xxh3', 'xxh128']) {
          seedCases.push({ algo, mode: 'secret_and_seed', seed: s, len });
          seedCmds.push(`${algo} secret_and_seed ${hexU64(s)} ${defaultSecretSpec} ${dataSpec}`);
        }
      }
    }
    const seedExpected = queryOracleBatch(oracleBin, seedCmds);

    for (let i = 0; i < seedCases.length; i++) {
      const c = seedCases[i];
      const expected = seedExpected[i];
      const slice = masterBuf.subarray(0, c.len);
      if (c.algo === 'xxh32') {
        const sNum = Number(c.seed);
        const sBuf = u32BEBuf(sNum);
        const sab = new SharedArrayBuffer(4);
        new Uint8Array(sab).set(sBuf);
        const forms = [
          sNum,
          c.seed,
          sBuf,
          new Uint8Array(sBuf),
          new DataView(sBuf.buffer, sBuf.byteOffset, 4),
          sBuf.buffer.slice(sBuf.byteOffset, sBuf.byteOffset + 4),
          sab
        ];
        for (const form of forms) {
          const b = XXHash32.withSeed(form);
          assert.equal(b.hashHex(slice), expected);
          assert.equal(new XXHash32(form).update(slice).digestHex(), expected);
        }
      } else if (c.mode === 'secret_and_seed') {
        const Cls = c.algo === 'xxh3' ? XXHash3 : XXHash128;
        const b = Cls.withSecretAndSeed(defaultSecret, c.seed);
        assert.equal(b.hashHex(slice), expected, `${c.algo} withSecretAndSeed(${c.seed})[len=${c.len}]`);
        assert.equal(b.createHasher().update(slice).digestHex(), expected);
      } else {
        const Cls = c.algo === 'xxh64' ? XXHash64 : c.algo === 'xxh3' ? XXHash3 : XXHash128;
        const sBuf8 = u64BEBuf(c.seed);
        const forms = [c.seed, sBuf8, new Uint8Array(sBuf8), new DataView(sBuf8.buffer, sBuf8.byteOffset, 8)];
        if (c.seed <= BigInt(Number.MAX_SAFE_INTEGER)) forms.push(Number(c.seed));
        if (c.seed <= 0xffffffffn) forms.push(u32BEBuf(Number(c.seed)));
        for (const form of forms) {
          const b = Cls.withSeed(form);
          assert.equal(b.hashHex(slice), expected, `${c.algo} withSeed(${typeof form})[len=${c.len}]`);
          assert.equal(new Cls(form).update(slice).digestHex(), expected);
        }
      }
    }
    console.log(`  PASS: ${seedCases.length} seed combinations verified across all seed representations.`);

    // ── 3. Secret length sweep (136..4096) across <= 240 and > 240 ──
    console.log('Oracle 3/6: Secret length sweep (136, 137, 147, 192, 240, 256, 512, 4096)...');
    const secretLens = [136, 137, 147, 192, 240, 256, 512, 4096];
    const secDataLens = [0, 1, 16, 128, 240, 241, 512, 2048, 4096];
    const secCmds = [];
    const secCases = [];
    for (const slen of secretLens) {
      const sSpec = `gen:${hexU64(0xfeedfacecafebeefn)}:${slen}`;
      for (const dlen of secDataLens) {
        const dSpec = `gen:${hexU64(PRIME32)}:${dlen}`;
        for (const algo of ['xxh3', 'xxh128']) {
          secCases.push({ algo, mode: 'secret', slen, dlen, seed: 0n });
          secCmds.push(`${algo} secret 0 ${sSpec} ${dSpec}`);
          secCases.push({ algo, mode: 'secret_and_seed', slen, dlen, seed: 42n });
          secCmds.push(`${algo} secret_and_seed ${hexU64(42n)} ${sSpec} ${dSpec}`);
        }
      }
    }
    const secExpected = queryOracleBatch(oracleBin, secCmds);
    const secCache = new Map(secretLens.map((n) => [n, fillGenerated(n, 0xfeedfacecafebeefn)]));
    for (let i = 0; i < secCases.length; i++) {
      const c = secCases[i];
      const expected = secExpected[i];
      const sec = secCache.get(c.slen);
      const data = masterBuf.subarray(0, c.dlen);
      const Cls = c.algo === 'xxh3' ? XXHash3 : XXHash128;
      const width = c.algo === 'xxh3' ? 8 : 16;
      const bound = c.mode === 'secret'
        ? Cls.withSecret(sec)
        : Cls.withSecretAndSeed(sec, c.seed);
      checkAllOutputs(
        `${c.algo}/${c.mode}[sec=${c.slen},len=${c.dlen}]`,
        width,
        expected,
        bound.hash(data),
        bound.hashInt(data),
        bound.hashHex(data)
      );
      const h = c.mode === 'secret' ? new Cls(sec) : bound.createHasher();
      h.update(data);
      checkAllOutputs(
        `${c.algo}/${c.mode} stream[sec=${c.slen},len=${c.dlen}]`,
        width,
        expected,
        h.digest(),
        h.digestInt(),
        h.digestHex()
      );
    }
    console.log(`  PASS: ${secCases.length} secret/secretAndSeed combinations verified.`);

    // ── 4. Adversarial streaming: 1-byte chunks, boundary splits, mid-stream digest, clone, reset ──
    console.log('Oracle 4/6: Adversarial streaming (byte-by-byte, strides, mid-stream digest, clone, reset)...');
    const streamModes = [
      { algo: 'xxh32', mode: 'default', width: 4, make: () => new XXHash32(), seed: 0n, sec: '-' },
      { algo: 'xxh32', mode: 'seed', width: 4, make: () => new XXHash32(Number(PRIME32)), seed: PRIME32, sec: '-' },
      { algo: 'xxh64', mode: 'default', width: 8, make: () => new XXHash64(), seed: 0n, sec: '-' },
      { algo: 'xxh64', mode: 'seed', width: 8, make: () => new XXHash64(PRIME64), seed: PRIME64, sec: '-' },
      { algo: 'xxh3', mode: 'default', width: 8, make: () => new XXHash3(), seed: 0n, sec: '-' },
      { algo: 'xxh3', mode: 'seed', width: 8, make: () => new XXHash3(PRIME64), seed: PRIME64, sec: '-' },
      { algo: 'xxh3', mode: 'secret', width: 8, make: () => new XXHash3(defaultSecret), seed: 0n, sec: defaultSecretSpec },
      { algo: 'xxh3', mode: 'secret_and_seed', width: 8, make: () => XXHash3.withSecretAndSeed(defaultSecret, PRIME64).createHasher(), seed: PRIME64, sec: defaultSecretSpec },
      { algo: 'xxh128', mode: 'default', width: 16, make: () => new XXHash128(), seed: 0n, sec: '-' },
      { algo: 'xxh128', mode: 'seed', width: 16, make: () => new XXHash128(PRIME64), seed: PRIME64, sec: '-' },
      { algo: 'xxh128', mode: 'secret', width: 16, make: () => new XXHash128(defaultSecret), seed: 0n, sec: defaultSecretSpec },
      { algo: 'xxh128', mode: 'secret_and_seed', width: 16, make: () => XXHash128.withSecretAndSeed(defaultSecret, PRIME64).createHasher(), seed: PRIME64, sec: defaultSecretSpec }
    ];

    // Pre-fetch upstream digests for key lengths used in streaming checks
    const streamCheckLens = [0, 1, 7, 17, 64, 128, 240, 241, 255, 256, 257, 300, 512, 1023, 1024, 1025, 2240, 4097];
    const streamCmds = [];
    const streamKeyIdx = new Map();
    for (const m of streamModes) {
      for (const len of streamCheckLens) {
        const key = `${m.algo}:${m.mode}:${len}`;
        streamKeyIdx.set(key, streamCmds.length);
        streamCmds.push(`${m.algo} ${m.mode} ${hexU64(m.seed)} ${m.sec} gen:${hexU64(PRIME32)}:${len}`);
      }
    }
    // Also fetch diverged clone suffix expectations
    const suffixA = Buffer.from('---branch-alpha-payload---');
    const suffixB = Buffer.from('+++branch-beta-different-payload+++');
    const prefix300 = masterBuf.subarray(0, 300);
    const fullA = Buffer.concat([prefix300, suffixA]);
    const fullB = Buffer.concat([prefix300, suffixB]);
    for (const m of streamModes) {
      streamKeyIdx.set(`${m.algo}:${m.mode}:cloneA`, streamCmds.length);
      streamCmds.push(`${m.algo} ${m.mode} ${hexU64(m.seed)} ${m.sec} hex:${fullA.toString('hex')}`);
      streamKeyIdx.set(`${m.algo}:${m.mode}:cloneB`, streamCmds.length);
      streamCmds.push(`${m.algo} ${m.mode} ${hexU64(m.seed)} ${m.sec} hex:${fullB.toString('hex')}`);
    }
    const streamExpected = queryOracleBatch(oracleBin, streamCmds);
    const getStreamExp = (m, tag) => streamExpected[streamKeyIdx.get(`${m.algo}:${m.mode}:${tag}`)];

    const strides = [1, 7, 13, 31, 63, 64, 65, 127, 128, 240, 241, 255, 256, 1023, 1024];
    for (const m of streamModes) {
      // Byte-by-byte up to 300 with mid-stream non-destructive digest checks at critical prefix lengths
      const h1 = m.make();
      for (let pos = 0; pos <= 300; pos++) {
        if (streamCheckLens.includes(pos)) {
          const exp = getStreamExp(m, pos);
          checkAllOutputs(`${m.algo}/${m.mode} byte-by-byte@${pos}`, m.width, exp, h1.digest(), h1.digestInt(), h1.digestHex());
        }
        if (pos < 300) {
          if (pos % 17 === 0) h1.update(Buffer.alloc(0)); // interspersed empty chunk
          h1.update(masterBuf.subarray(pos, pos + 1));
        }
      }

      // Clone at 300 bytes and diverge
      const hClone = h1.clone();
      h1.update(suffixA);
      hClone.update(suffixB);
      assert.equal(h1.digestHex(), getStreamExp(m, 'cloneA'), `${m.algo}/${m.mode} clone branch A`);
      assert.equal(hClone.digestHex(), getStreamExp(m, 'cloneB'), `${m.algo}/${m.mode} clone branch B`);

      // Strided chunks across 4097 bytes (hits 256-byte internal buffer + 1024-byte stripes + tail)
      for (const stride of strides) {
        const hs = m.make();
        for (let off = 0; off < 4097; off += stride) {
          hs.update(masterBuf.subarray(off, Math.min(off + stride, 4097)));
        }
        assert.equal(hs.digestHex(), getStreamExp(m, 4097), `${m.algo}/${m.mode} stride=${stride}`);
      }

      // Reset cycling: long (4097) -> short (17) -> empty (0) -> boundary (240) -> boundary (241) -> long (2240)
      const hr = m.make();
      for (const len of [4097, 17, 0, 240, 241, 2240]) {
        hr.reset();
        hr.update(masterBuf.subarray(0, len));
        assert.equal(hr.digestHex(), getStreamExp(m, len), `${m.algo}/${m.mode} reset->${len}`);
      }
    }
    console.log(`  PASS: All ${streamModes.length} streaming modes verified across byte-by-byte, ${strides.length} strides, clone, and reset.`);

    // ── 5. Async hashStream* across Readable, Web ReadableStream, AsyncIterable, sync Iterable ──
    console.log('Oracle 5/6: Async hashStream / hashStreamInt / hashStreamHex against upstream oracle...');
    const streamPayload = masterBuf.subarray(0, 4097);
    const chunked = [
      streamPayload.subarray(0, 1),
      Buffer.alloc(0),
      streamPayload.subarray(1, 240),
      streamPayload.subarray(240, 241),
      streamPayload.subarray(241, 1024),
      streamPayload.subarray(1024, 4097)
    ];
    const WebRS = typeof ReadableStream === 'function' ? ReadableStream : require('node:stream/web').ReadableStream;

    for (const [name, Cls, width, algo] of [
      ['XXHash32', XXHash32, 4, 'xxh32'],
      ['XXHash64', XXHash64, 8, 'xxh64'],
      ['XXHash3', XXHash3, 8, 'xxh3'],
      ['XXHash128', XXHash128, 16, 'xxh128']
    ]) {
      const expDefault = streamExpected[streamKeyIdx.get(`${algo}:default:4097`)];
      const expSeed = streamExpected[streamKeyIdx.get(`${algo}:seed:4097`)];
      const boundSeed = Cls.withSeed(width === 4 ? Number(PRIME32) : PRIME64);

      const sources = [
        ['Readable', () => Readable.from(chunked)],
        ['WebReadableStream', () => new WebRS({ start(c) { for (const x of chunked) c.enqueue(x); c.close(); } })],
        ['AsyncIterable', () => (async function* () { for (const x of chunked) { await Promise.resolve(); yield x; } })()],
        ['SyncIterable', () => chunked]
      ];
      for (const [srcName, makeSrc] of sources) {
        checkAllOutputs(
          `${name}.hashStream*(${srcName})`,
          width,
          expDefault,
          await Cls.hashStream(makeSrc()),
          await Cls.hashStreamInt(makeSrc()),
          await Cls.hashStreamHex(makeSrc())
        );
        checkAllOutputs(
          `${name}.withSeed.hashStream*(${srcName})`,
          width,
          expSeed,
          await boundSeed.hashStream(makeSrc()),
          await boundSeed.hashStreamInt(makeSrc()),
          await boundSeed.hashStreamHex(makeSrc())
        );
      }
    }
    console.log('  PASS: All 4 stream source kinds × static & bound facades matched upstream oracle.');

    // ── 6. UTF-8 strings (ASCII, multibyte, NUL bytes, unpaired surrogates, ConsString, >64KB) ──
    console.log('Oracle 6/6: UTF-8 string corpus against upstream oracle...');
    let consStr = 'prefix-';
    for (let i = 0; i < 64; i++) consStr += `part-${i}-日本語-🚀-`;
    const strings = [
      '',
      'a',
      'hello\0world\0!',
      'a'.repeat(240),
      'a'.repeat(241),
      'café résumé naïve über façade',
      '日本語のテスト文字列🔥🚀✨🎉',
      'hi\uD800there\uDFFFend',
      consStr,
      'x'.repeat(70000) + '🚀\0\uD800'
    ];
    const strCmds = [];
    const strCases = [];
    for (const s of strings) {
      const utf8Hex = Buffer.from(s, 'utf8').toString('hex');
      for (const algo of ['xxh32', 'xxh64', 'xxh3', 'xxh128']) {
        strCases.push({ algo, s });
        strCmds.push(`${algo} default 0 - hex:${utf8Hex}`);
      }
    }
    const strExpected = queryOracleBatch(oracleBin, strCmds);
    for (let i = 0; i < strCases.length; i++) {
      const { algo, s } = strCases[i];
      const expected = strExpected[i];
      const Cls = algo === 'xxh32' ? XXHash32 : algo === 'xxh64' ? XXHash64 : algo === 'xxh3' ? XXHash3 : XXHash128;
      const width = Cls.byteLength;
      checkAllOutputs(
        `${algo} string[len=${s.length}]`,
        width,
        expected,
        Cls.hash(s),
        Cls.hashInt(s),
        Cls.hashHex(s)
      );
      assert.equal(new Cls().update(s).digestHex(), expected);
    }
    console.log(`  PASS: ${strCases.length} UTF-8 string checks matched upstream oracle.`);

    // ── 7. Upstream xxhsum CLI cross-check ──
    if (xxhsumBin) {
      await runXxhsumCrossCheck(xxhsumBin, addon, tmpDir);
    }

    console.log('\nAll upstream xxHash oracle & xxhsum checks passed.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
