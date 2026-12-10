'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { execFileSync } = require('node:child_process');
const { XXHash32, XXHash64, XXHash3, XXHash128 } = require('../xxhash-addon');

const WARMUP_MS = 100;
const SAMPLE_MS = 200;
const SAMPLES = 5;

function bench(name, fn, bytesPerCall = 0) {
  let sink;
  const endWarmup = process.hrtime.bigint() + BigInt(WARMUP_MS) * 1_000_000n;
  while (process.hrtime.bigint() < endWarmup) {
    for (let i = 0; i < 64; i++) sink = fn(i);
  }
  const nsPerOpList = [];
  for (let s = 0; s < SAMPLES; s++) {
    let iters = 0;
    const t0 = process.hrtime.bigint();
    const target = t0 + BigInt(SAMPLE_MS) * 1_000_000n;
    while (process.hrtime.bigint() < target) {
      for (let i = 0; i < 64; i++) sink = fn(iters + i);
      iters += 64;
    }
    const elapsedNs = Number(process.hrtime.bigint() - t0);
    nsPerOpList.push(elapsedNs / iters);
  }
  nsPerOpList.sort((a, b) => a - b);
  const medianNs = nsPerOpList[Math.floor(nsPerOpList.length / 2)];
  const gbs = bytesPerCall > 0 ? bytesPerCall / medianNs : null;
  if (sink === Symbol.for('never')) console.log(sink);
  console.log(`${name.padEnd(46)} ${medianNs.toFixed(1).padStart(9)} ns${gbs != null ? `  (${gbs.toFixed(2).padStart(6)} GB/s)` : ''}`);
  return { name, medianNs, gbs };
}

async function benchAsync(name, fn, bytesPerCall = 0) {
  for (let i = 0; i < 3; i++) await fn();
  const times = [];
  for (let i = 0; i < 5; i++) {
    const t0 = process.hrtime.bigint();
    await fn();
    times.push(Number(process.hrtime.bigint() - t0));
  }
  times.sort((a, b) => a - b);
  const medianNs = times[2];
  const gbs = bytesPerCall > 0 ? bytesPerCall / medianNs : null;
  console.log(`${name.padEnd(46)} ${(medianNs / 1e6).toFixed(2).padStart(9)} ms${gbs != null ? `  (${gbs.toFixed(2).padStart(6)} GB/s)` : ''}`);
  return { name, medianNs, gbs };
}

async function main() {
  console.log(`=== xxhash-addon v2.2 Comprehensive Microbenchmark (${process.platform}-${process.arch}, Node ${process.version}) ===\n`);

  // Optional raw C99 ceiling
  if (process.platform !== 'win32') {
    try {
      const bin = '/tmp/xxhash-addon-bench-raw-c';
      execFileSync('cc', ['-O3', '-std=c99', '-flto', '-IxxHash', 'scripts/bench-raw-c.c', '-o', bin], {
        cwd: path.resolve(__dirname, '..'),
        stdio: 'pipe'
      });
      const out = execFileSync(bin, { encoding: 'utf8' });
      console.log(out.trim() + '\n');
      fs.rmSync(bin, { force: true });
    } catch (err) {
      console.log(`(Skipping raw C ceiling: ${err.message})\n`);
    }
  }

  const b0 = Buffer.alloc(0);
  const b32 = Buffer.alloc(32, 0x41);
  const b240 = Buffer.alloc(240, 0x42);
  const b1k = Buffer.alloc(1024, 0x43);
  const b64k = Buffer.alloc(65536, 0x44);
  const b1m = Buffer.alloc(1048576, 0x45);

  const u4 = new Uint8Array(4);
  const u8 = new Uint8Array(8);
  const u16 = new Uint8Array(16);

  const s16 = '0123456789abcdef';
  const s32 = 'a'.repeat(32);
  const s1k = 'a'.repeat(1024);
  const s128k = 'a'.repeat(131072);
  const sLatin1 = 'café-résumé-naïve-über-façade-01';
  const sCjkJson = JSON.stringify({ user: '山田太郎', region: '東京', items: ['りんご', 'みかん', 'ぶどう'], count: 42 });
  const sEmoji = '🚀🔥✨🎉⚡🌍💻🔑'.repeat(4);

  const seed4 = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const seed8 = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
  const secret192 = Buffer.alloc(192, 0x5a);

  const results = [];

  console.log('── One-shot Binary (all 4 algorithms) ──');
  results.push(bench('XXHash32.hash(32B)', () => XXHash32.hash(b32), 32));
  results.push(bench('XXHash32.hashInt(32B)', () => XXHash32.hashInt(b32), 32));
  results.push(bench('XXHash32.hashHex(32B)', () => XXHash32.hashHex(b32), 32));
  results.push(bench('XXHash32.hashInto(32B, u4)', () => XXHash32.hashInto(b32, u4), 32));
  results.push(bench('XXHash64.hash(32B)', () => XXHash64.hash(b32), 32));
  results.push(bench('XXHash64.hashInt(32B)', () => XXHash64.hashInt(b32), 32));
  results.push(bench('XXHash64.hashHex(32B)', () => XXHash64.hashHex(b32), 32));
  results.push(bench('XXHash64.hashInto(32B, u8)', () => XXHash64.hashInto(b32, u8), 32));
  results.push(bench('XXHash3.hash(0B)', () => XXHash3.hash(b0), 0));
  results.push(bench('XXHash3.hash(32B)', () => XXHash3.hash(b32), 32));
  results.push(bench('XXHash3.hashInt(32B)', () => XXHash3.hashInt(b32), 32));
  results.push(bench('XXHash3.hashHex(32B)', () => XXHash3.hashHex(b32), 32));
  results.push(bench('XXHash3.hashInto(32B, u8)', () => XXHash3.hashInto(b32, u8), 32));
  results.push(bench('XXHash3.hash(240B)', () => XXHash3.hash(b240), 240));
  results.push(bench('XXHash3.hash(1KB)', () => XXHash3.hash(b1k), 1024));
  results.push(bench('XXHash3.hash(64KB)', () => XXHash3.hash(b64k), 65536));
  results.push(bench('XXHash3.hash(1MB)', () => XXHash3.hash(b1m), 1048576));
  results.push(bench('XXHash128.hash(32B)', () => XXHash128.hash(b32), 32));
  results.push(bench('XXHash128.hashInt(32B)', () => XXHash128.hashInt(b32), 32));
  results.push(bench('XXHash128.hashHex(32B)', () => XXHash128.hashHex(b32), 32));
  results.push(bench('XXHash128.hashInto(32B, u16)', () => XXHash128.hashInto(b32, u16), 32));
  results.push(bench('XXHash128.hash(64KB)', () => XXHash128.hash(b64k), 65536));

  console.log('\n── Bound Seed / Secret / SecretAndSeed ──');
  const reusedSeed = XXHash3.withSeed(42n);
  const reusedSecret = XXHash3.withSecret(secret192);
  const reusedSecSeed = XXHash3.withSecretAndSeed(secret192, 42n);
  results.push(bench('fresh XXHash3.withSeed(i).hashInt(32B)', (i) => XXHash3.withSeed(i).hashInt(b32), 32));
  results.push(bench('reused withSeed(42n).hashInt(32B)', () => reusedSeed.hashInt(b32), 32));
  results.push(bench('reused withSeed(42n).hashInt(1KB)', () => reusedSeed.hashInt(b1k), 1024));
  results.push(bench('reused withSeed(42n).hashInt(64KB)', () => reusedSeed.hashInt(b64k), 65536));
  results.push(bench('reused withSecret.hashInt(32B)', () => reusedSecret.hashInt(b32), 32));
  results.push(bench('reused withSecret.hashInt(64KB)', () => reusedSecret.hashInt(b64k), 65536));
  results.push(bench('reused withSecretAndSeed.hashInt(32B)', () => reusedSecSeed.hashInt(b32), 32));
  results.push(bench('reused withSecretAndSeed.hashInt(64KB)', () => reusedSecSeed.hashInt(b64k), 65536));

  console.log('\n── Strings & Polymorphic [Buffer, string] ──');
  const poly = [b32, s32];
  results.push(bench('XXHash3.hashInt(str16 flat)', () => XXHash3.hashInt(s16), 16));
  results.push(bench('XXHash3.hashInt(str32 flat)', () => XXHash3.hashInt(s32), 32));
  results.push(bench('XXHash3.hash(str32 flat)', () => XXHash3.hash(s32), 32));
  results.push(bench('XXHash3.hashInt(str1k flat)', () => XXHash3.hashInt(s1k), 1024));
  results.push(bench('XXHash3.hashInt(str128k long)', () => XXHash3.hashInt(s128k), 131072));
  results.push(bench('XXHash3.hashInt(Buffer.from(str128k))', () => XXHash3.hashInt(Buffer.from(s128k)), 131072));
  results.push(bench('XXHash3.hashInt(ConsString template)', (i) => XXHash3.hashInt(`user:${i}:session:${i & 255}`), 24));
  results.push(bench('XXHash3.hashInt(mixed Latin1)', () => XXHash3.hashInt(sLatin1), Buffer.byteLength(sLatin1)));
  results.push(bench('XXHash3.hashInt(mixed CJK JSON)', () => XXHash3.hashInt(sCjkJson), Buffer.byteLength(sCjkJson)));
  results.push(bench('XXHash3.hashInt(emoji)', () => XXHash3.hashInt(sEmoji), Buffer.byteLength(sEmoji)));
  results.push(bench('polymorphic [Buffer, string] hashInt', (i) => XXHash3.hashInt(poly[i & 1]), 32));

  console.log('\n── Streaming (zero napi_unwrap) ──');
  const h32 = new XXHash32(seed4);
  const h64 = new XXHash64(seed8);
  const h3 = new XXHash3(seed8);
  const h128 = new XXHash128(seed8);
  results.push(bench('new XXHash3(seed).update(32B).digest()', () => new XXHash3(seed8).update(b32).digest(), 32));
  results.push(bench('h3.update(32B)', () => h3.update(b32), 32));
  results.push(bench('h32.update(32B)', () => h32.update(b32), 32));
  results.push(bench('h64.update(32B)', () => h64.update(b32), 32));
  results.push(bench('h128.update(32B)', () => h128.update(b32), 32));
  results.push(bench('h32.update(64KB)', () => h32.update(b64k), 65536));
  results.push(bench('h64.update(64KB)', () => h64.update(b64k), 65536));
  results.push(bench('h3.update(64KB)', () => h3.update(b64k), 65536));
  results.push(bench('h128.update(64KB)', () => h128.update(b64k), 65536));
  results.push(bench('h3.reset+update(32B)+digest()', () => h3.reset().update(b32).digest(), 32));
  results.push(bench('h3.reset+update(32B)+digestInt()', () => h3.reset().update(b32).digestInt(), 32));
  results.push(bench('h3.reset+update(32B)+digestHex()', () => h3.reset().update(b32).digestHex(), 32));
  results.push(bench('h3.clone()', () => h3.clone(), 0));

  console.log('\n── hashStream (16 MB total via Node Readable) ──');
  const chunks1k = Array.from({ length: 16384 }, () => b1k);
  const chunks64k = Array.from({ length: 256 }, () => b64k);
  results.push(await benchAsync('XXHash3.hashStream(1KB chunks x 16384)', () => XXHash3.hashStream(Readable.from(chunks1k)), 16 * 1024 * 1024));
  results.push(await benchAsync('XXHash3.hashStream(64KB chunks x 256)', () => XXHash3.hashStream(Readable.from(chunks64k)), 16 * 1024 * 1024));

  if (process.env.BENCH_COMPARE_OUT) {
    fs.writeFileSync(
      process.env.BENCH_COMPARE_OUT,
      JSON.stringify({
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
        timestamp: new Date().toISOString(),
        results
      }, null, 2)
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
