'use strict';
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { xxh32, xxh64, xxh3, xxh128 } = require('../index.cjs');
const loadBinding = require('../lib/load-binding.cjs');

const SIZES = [0, 16, 32, 64, 240, 256, 1024, 4096, 16384, 65536, 262144, 1048576];

function compileAndRunRawC() {
  const bin = path.join(os.tmpdir(), `xxhash-raw-c-${process.pid}`);
  const root = path.join(__dirname, '..');
  const args = ['-O3', '-std=c99', '-I', path.join(root, 'xxHash'), path.join(__dirname, 'bench-raw-c.c')];
  if (process.arch === 'x64' || process.arch === 'ia32') {
    args.push('-DXXHASH_DISPATCH=1', path.join(root, 'xxHash', 'xxh_x86dispatch.c'));
  }
  args.push('-o', bin);
  execFileSync(process.env.CC || 'cc', args, { stdio: 'inherit' });
  try {
    const csv = execFileSync(bin, { encoding: 'utf8' });
    const rows = new Map();
    for (const line of csv.trim().split('\n').slice(1)) {
      const [size, t32, t64, t3, t3sNaive, t3sOpt, t128] = line.split(',').map(Number);
      rows.set(size, { xxh32: t32, xxh64: t64, xxh3: t3, xxh3SeedNaive: t3sNaive, xxh3SeedOpt: t3sOpt, xxh128: t128 });
    }
    return rows;
  } finally {
    fs.rmSync(bin, { force: true });
  }
}

function measureNs(fn) {
  let n = 16;
  for (;;) {
    const t0 = performance.now();
    fn(n);
    const ms = performance.now() - t0;
    if (ms >= 5) {
      n = Math.max(16, Math.round((n * 30) / ms));
      break;
    }
    n *= 4;
  }
  for (let i = 0; i < 2; i++) fn(n);
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    fn(n);
    samples.push(((performance.now() - t0) * 1e6) / n);
  }
  samples.sort((a, b) => a - b);
  return samples[3];
}

function fmtSize(s) {
  if (s >= 1048576) return `${s / 1048576}MB`;
  if (s >= 1024) return `${s / 1024}KB`;
  return `${s}B`;
}

function main() {
  const engine = loadBinding().engine || 'unknown';
  console.log(`Node ${process.version} | ${process.platform} ${process.arch} | engine=${engine}`);
  const rawC = compileAndRunRawC();

  const secret = Buffer.alloc(192, 0x5a);
  const xxh3Seeded = xxh3.withSeed(42n);
  const xxh3Secret = xxh3.withSecret(secret);
  const xxh3SecSeed = xxh3.withSecretAndSeed(secret, 42n);
  const out8 = Buffer.alloc(8);
  const out16 = Buffer.alloc(16);

  console.log('\n=== XXH3 One-Shot vs Raw C & zlib.crc32 (ns/op, lower is better) ===');
  console.log(
    'Size'.padEnd(7) +
    'rawC'.padStart(9) +
    'hash'.padStart(9) +
    'delta'.padStart(8) +
    'crc32'.padStart(9) +
    'vsCRC'.padStart(8) +
    'hashHex'.padStart(9) +
    'hashInto'.padStart(9) +
    'hashBytes'.padStart(10) +
    'withSeed'.padStart(10) +
    'rawSeedO'.padStart(10) +
    'withSec'.padStart(9) +
    'md5'.padStart(9)
  );
  console.log('-'.repeat(116));

  const hInt = xxh3.hash;
  const hHex = xxh3.hashHex;
  const hInto = xxh3.hashInto;
  const hBytes = xxh3.hashBytes;
  const hSeed = xxh3Seeded.hash;
  const hSec = xxh3Secret.hash;
  const hSecSeed = xxh3SecSeed.hash;

  let allBeatCrc = true;
  for (const size of SIZES) {
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (i * 31 + 17) & 0xff;
    const c = rawC.get(size);

    const tInt = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(buf); return x; });
    const tHex = measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = hHex(buf); return x; });
    const tInto = measureNs((n) => { for (let i = 0; i < n; i++) hInto(buf, out8); });
    const tBytes = measureNs((n) => { let x; for (let i = 0; i < n; i++) x = hBytes(buf); return x; });
    const tSeed = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSeed(buf); return x; });
    const tSec = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSec(buf); return x; });
    const tMd5 = measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = crypto.hash('md5', buf); return x; });
    const tCrc = measureNs((n) => { let x = 0; for (let i = 0; i < n; i++) x = zlib.crc32(buf); return x; });

    const vsCrc = tCrc / tInt;
    if (tInt >= tCrc) allBeatCrc = false;

    console.log(
      fmtSize(size).padEnd(7) +
      c.xxh3.toFixed(1).padStart(9) +
      tInt.toFixed(1).padStart(9) +
      `+${(tInt - c.xxh3).toFixed(1)}`.padStart(8) +
      tCrc.toFixed(1).padStart(9) +
      `${vsCrc.toFixed(2)}x`.padStart(8) +
      tHex.toFixed(1).padStart(9) +
      tInto.toFixed(1).padStart(9) +
      tBytes.toFixed(1).padStart(10) +
      tSeed.toFixed(1).padStart(10) +
      c.xxh3SeedOpt.toFixed(1).padStart(10) +
      tSec.toFixed(1).padStart(9) +
      tMd5.toFixed(1).padStart(9)
    );
  }
  console.log(`zlib.crc32 target (${engine}): ${allBeatCrc ? 'PASS (xxh3 beats crc32 at all sizes)' : 'NOTE (some sizes >= crc32)'}`);

  console.log('\n=== All 4 Algorithms @ 32B / 1KB / 64KB / 1MB (addon hash() vs raw C, ns/op) ===');
  for (const size of [32, 1024, 65536, 1048576]) {
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (i * 31 + 17) & 0xff;
    const c = rawC.get(size);
    const t32 = measureNs((n) => { let x = 0; for (let i = 0; i < n; i++) x = xxh32.hash(buf); return x; });
    const t64 = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh64.hash(buf); return x; });
    const t3 = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh3.hash(buf); return x; });
    const t128 = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh128.hash(buf); return x; });
    const t128Into = measureNs((n) => { for (let i = 0; i < n; i++) xxh128.hashInto(buf, out16); });
    console.log(
      `${fmtSize(size).padEnd(6)} | ` +
      `xxh32: ${t32.toFixed(1)}ns (C: ${c.xxh32.toFixed(1)}) | ` +
      `xxh64: ${t64.toFixed(1)}ns (C: ${c.xxh64.toFixed(1)}) | ` +
      `xxh3: ${t3.toFixed(1)}ns (C: ${c.xxh3.toFixed(1)}) | ` +
      `xxh128: ${t128.toFixed(1)}ns / into:${t128Into.toFixed(1)}ns (C: ${c.xxh128.toFixed(1)})`
    );
  }

  console.log('\n=== String Input Fast Path (xxh3.hash(str) vs xxh3.hash(Buffer.from(str)), ns/op) ===');
  const stringCases = [
    ['ascii 16B', Buffer.from('k'.repeat(16)).toString('utf8')],
    ['ascii 48B', Buffer.from('k'.repeat(48)).toString('utf8')],
    ['ascii 256B', Buffer.from('k'.repeat(256)).toString('utf8')],
    ['ascii 1KB', Buffer.from('k'.repeat(1024)).toString('utf8')],
    ['ascii 4KB', Buffer.from('k'.repeat(4096)).toString('utf8')],
    ['ascii 64KB', Buffer.from('k'.repeat(65536)).toString('utf8')],
    ['ascii 128KB', Buffer.from('k'.repeat(131072)).toString('utf8')],
    ['ConsString 128B', 'a'.repeat(64) + 'b'.repeat(64)],
    ['Latin1 64B', 'é'.repeat(64)],
    ['UTF-16 64ch', '日'.repeat(64)],
  ];
  for (const [label, str] of stringCases) {
    const tDirect = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(str); return x; });
    const tViaBuf = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(Buffer.from(str)); return x; });
    console.log(`${label.padEnd(16)}: direct=${tDirect.toFixed(1).padStart(7)}ns | Buffer.from=${tViaBuf.toFixed(1).padStart(7)}ns (${(tViaBuf / tDirect).toFixed(2)}x speedup)`);
  }

  console.log('\n=== Seeded, Secret & Streaming Hot-Path Ratios @ 32B (ns/op) ===');
  const b32 = Buffer.alloc(32, 0xab);
  const h3 = xxh3.createHasher();
  const h32s = xxh32.createHasher();
  const h64s = xxh64.createHasher();
  const h128s = xxh128.createHasher();
  const tDefault = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(b32); return x; });
  const tSeedReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSeed(b32); return x; });
  const tSecReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSec(b32); return x; });
  const tSecSeedReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSecSeed(b32); return x; });
  const tUpdate3 = measureNs((n) => { for (let i = 0; i < n; i++) h3.update(b32); });
  const tUpdate32 = measureNs((n) => { for (let i = 0; i < n; i++) h32s.update(b32); });
  const tUpdate64 = measureNs((n) => { for (let i = 0; i < n; i++) h64s.update(b32); });
  const tUpdate128 = measureNs((n) => { for (let i = 0; i < n; i++) h128s.update(b32); });
  const tDigest = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = h3.digest(); return x; });
  const tReset = measureNs((n) => { for (let i = 0; i < n; i++) h3.reset(); });
  const tFullStream = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh3.createHasher().update(b32).digest(); return x; });

  console.log(`xxh3.hash(32B)                     : ${tDefault.toFixed(1)} ns`);
  console.log(`xxh3.withSeed(42n).hash(32B)       : ${tSeedReused.toFixed(1)} ns (${(tSeedReused / tDefault).toFixed(2)}x of default)`);
  console.log(`xxh3.withSecret(s).hash(32B)       : ${tSecReused.toFixed(1)} ns (${(tSecReused / tDefault).toFixed(2)}x of default)`);
  console.log(`xxh3.withSecretAndSeed.hash(32B)   : ${tSecSeedReused.toFixed(1)} ns (${(tSecSeedReused / tDefault).toFixed(2)}x of default)`);
  console.log(`hasher.update(32B) [3/32/64/128]   : ${tUpdate3.toFixed(1)} / ${tUpdate32.toFixed(1)} / ${tUpdate64.toFixed(1)} / ${tUpdate128.toFixed(1)} ns`);
  console.log(`hasher.digest()                    : ${tDigest.toFixed(1)} ns`);
  console.log(`hasher.reset()                     : ${tReset.toFixed(1)} ns`);
  console.log(`createHasher().update(32B).digest(): ${tFullStream.toFixed(1)} ns`);
}

main();
