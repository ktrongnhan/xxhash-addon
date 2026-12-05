'use strict';
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { xxh32, xxh64, xxh3, xxh128 } = require('../index.cjs');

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
      n = Math.max(16, Math.round((n * 25) / ms));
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
  console.log(`Node ${process.version} | ${process.platform} ${process.arch}`);
  const rawC = compileAndRunRawC();

  const xxh3Seeded = xxh3.withSeed(42n);
  const out8 = Buffer.alloc(8);
  const out16 = Buffer.alloc(16);

  console.log('\n=== XXH3 One-Shot vs Raw C (ns/op, lower is better) ===');
  console.log(
    'Size'.padEnd(8) +
    'rawC'.padStart(10) +
    'hash(int)'.padStart(11) +
    'delta'.padStart(9) +
    'hashHex'.padStart(10) +
    'hashInto'.padStart(10) +
    'hashBytes'.padStart(11) +
    'withSeed'.padStart(10) +
    'rawSeedN'.padStart(10) +
    'md5'.padStart(10) +
    'crc32'.padStart(10)
  );
  console.log('-'.repeat(109));

  const hInt = xxh3.hash;
  const hHex = xxh3.hashHex;
  const hInto = xxh3.hashInto;
  const hBytes = xxh3.hashBytes;
  const hSeed = xxh3Seeded.hash;

  for (const size of SIZES) {
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (i * 31 + 17) & 0xff;
    const c = rawC.get(size);

    const tInt = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(buf); return x; });
    const tHex = measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = hHex(buf); return x; });
    const tInto = measureNs((n) => { for (let i = 0; i < n; i++) hInto(buf, out8); });
    const tBytes = measureNs((n) => { let x; for (let i = 0; i < n; i++) x = hBytes(buf); return x; });
    const tSeed = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSeed(buf); return x; });
    const tMd5 = measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = crypto.hash('md5', buf); return x; });
    const tCrc = measureNs((n) => { let x = 0; for (let i = 0; i < n; i++) x = zlib.crc32(buf); return x; });

    console.log(
      fmtSize(size).padEnd(8) +
      c.xxh3.toFixed(1).padStart(10) +
      tInt.toFixed(1).padStart(11) +
      `+${(tInt - c.xxh3).toFixed(1)}`.padStart(9) +
      tHex.toFixed(1).padStart(10) +
      tInto.toFixed(1).padStart(10) +
      tBytes.toFixed(1).padStart(11) +
      tSeed.toFixed(1).padStart(10) +
      c.xxh3SeedNaive.toFixed(1).padStart(10) +
      tMd5.toFixed(1).padStart(10) +
      tCrc.toFixed(1).padStart(10)
    );
  }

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

  console.log('\n=== String Input Fast Path (flat strings, xxh3.hash(str) vs xxh3.hash(Buffer.from(str)), ns/op) ===');
  for (const len of [16, 48, 64, 96, 256, 1024, 4096, 65536]) {
    const str = Buffer.from('k'.repeat(len), 'utf8').toString('utf8');
    const tDirect = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(str); return x; });
    const tViaBuf = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(Buffer.from(str)); return x; });
    console.log(`str(${String(len).padStart(5)}B): direct=${tDirect.toFixed(1)}ns | Buffer.from=${tViaBuf.toFixed(1)}ns (${(tViaBuf / tDirect).toFixed(2)}x speedup)`);
  }

  console.log('\n=== Seeded & Streaming Hot-Path Ratios @ 32B (ns/op) ===');
  const b32 = Buffer.alloc(32, 0xab);
  const h3 = xxh3.createHasher();
  const tDefault = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(b32); return x; });
  const tSeedReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSeed(b32); return x; });
  const tSeedFresh = measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = xxh3.withSeed(BigInt(i)).hashHex(b32); return x; });
  const tUpdate = measureNs((n) => { for (let i = 0; i < n; i++) h3.update(b32); });
  const tDigest = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = h3.digest(); return x; });
  const tFullStream = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh3.createHasher().update(b32).digest(); return x; });
  console.log(`xxh3.hash(32B)                     : ${tDefault.toFixed(1)} ns`);
  console.log(`xxh3.withSeed(42n).hash(32B)       : ${tSeedReused.toFixed(1)} ns (${(tSeedReused / tDefault).toFixed(2)}x of default)`);
  console.log(`xxh3.withSeed(i).hashHex(32B)      : ${tSeedFresh.toFixed(1)} ns`);
  console.log(`hasher.update(32B)                 : ${tUpdate.toFixed(1)} ns (${(tUpdate / tDefault).toFixed(2)}x of default)`);
  console.log(`hasher.digest()                    : ${tDigest.toFixed(1)} ns (${(tDigest / tDefault).toFixed(2)}x of default)`);
  console.log(`createHasher().update(32B).digest(): ${tFullStream.toFixed(1)} ns`);
}

main();
