'use strict';
const { xxh32, xxh64, xxh3, xxh128 } = require('./index.cjs');
const loadBinding = require('./lib/load-binding.cjs');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const os = require('node:os');
const fs = require('node:fs');

// ── Sanitizer guard ──
if (process.env.DEBUG === '1') {
  console.error(
    'ERROR: DEBUG=1 — addon may be built with sanitizers (2-5x slower).\n' +
    'Rebuild without sanitizers first: npm run build'
  );
  process.exit(1);
}

// ── Configuration ──
const SIZES = [32, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 16777216];
const TARGET_MS = Number(process.env.BENCHMARK_TARGET_MS) || 1000;
const WARMUP = 2;
const RUNS = 5;
const HEADLINE_CHUNK = 65536;
const HAS_CRYPTO_HASH = typeof crypto.hash === 'function';

// ── Pre-allocate and fill buffers ──
const buffers = new Map();
for (const size of SIZES) {
  const buf = Buffer.alloc(size);
  crypto.randomFillSync(buf);
  buffers.set(size, buf);
}

// ── Utilities ──
function median(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length & 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sizeLabel(bytes) {
  if (bytes >= 1 << 20) return (bytes >> 20) + 'MB';
  if (bytes >= 1 << 10) return (bytes >> 10) + 'KB';
  return bytes + 'B';
}

function round3(n) { return Math.round(n * 1000) / 1000; }

function calibrate(fn) {
  let n = 1;
  for (;;) {
    const t0 = performance.now();
    fn(n);
    const ms = performance.now() - t0;
    if (ms >= 100) return Math.max(1, Math.round(n * TARGET_MS / ms));
    n = ms < 1 ? n * 100 : Math.ceil(n * 200 / ms);
    if (n > 2e9) return n;
  }
}

function measure(label, fn, bytesPerIter) {
  process.stdout.write(`${label} ...`);
  const n = calibrate(fn);

  for (let i = 0; i < WARMUP; i++) fn(n);

  const times = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    fn(n);
    times.push(performance.now() - t0);
  }

  const totalBytes = n * bytesPerIter;
  const toGbps = (ms) => round3((totalBytes / (1 << 30)) / (ms / 1000));
  const med = median(times);
  const nsPerOp = round3((med * 1e6) / n);

  process.stdout.write(` ${toGbps(med)} GB/s (${nsPerOp} ns/op)\n`);

  return {
    median_gbps: toGbps(med),
    min_gbps: toGbps(Math.max(...times)),
    max_gbps: toGbps(Math.min(...times)),
    median_ns: nsPerOp,
  };
}

// ── Hasher definitions ──
const CRYPTO_ALGOS = [['MD5', 'md5'], ['SHA1', 'sha1']];
const STREAMING_NAMES = ['XXH32', 'XXH64', 'XXH3', 'XXH128', 'MD5', 'SHA1'];
const ONESHOT_NAMES = ['XXH32', 'XXH64', 'XXH3', 'XXH128', 'XXH3 (Buffer)', 'MD5', 'SHA1'];

// Dedicated per-algorithm loop runners so each call site keeps a monomorphic
// V8 SharedFunctionInfo & feedback vector (avoiding artificial harness polymorphism).
function makeStreamRunner(algo, buf) {
  const h = algo.createHasher();
  if (algo === xxh32) return (n) => { h.reset(); for (let i = 0; i < n; i++) h.update(buf); return h.digest(); };
  if (algo === xxh64) return (n) => { h.reset(); for (let i = 0; i < n; i++) h.update(buf); return h.digest(); };
  if (algo === xxh3) return (n) => { h.reset(); for (let i = 0; i < n; i++) h.update(buf); return h.digest(); };
  return (n) => { h.reset(); for (let i = 0; i < n; i++) h.update(buf); return h.digest(); };
}

function makeOneshotRunner(algo, buf) {
  if (algo === xxh32) {
    const fn = xxh32.hash;
    return (n) => { let r = 0; for (let i = 0; i < n; i++) r = fn(buf); return r; };
  }
  if (algo === xxh64) {
    const fn = xxh64.hash;
    return (n) => { let r = 0n; for (let i = 0; i < n; i++) r = fn(buf); return r; };
  }
  if (algo === xxh3) {
    const fn = xxh3.hash;
    return (n) => { let r = 0n; for (let i = 0; i < n; i++) r = fn(buf); return r; };
  }
  const fn = xxh128.hash;
  return (n) => { let r = 0n; for (let i = 0; i < n; i++) r = fn(buf); return r; };
}

const XXHASHERS = [['XXH32', xxh32], ['XXH64', xxh64], ['XXH3', xxh3], ['XXH128', xxh128]];

// ═══════════════════════════════════════════
// Part 1: Streaming throughput sweep
// ═══════════════════════════════════════════
function streamingSweep() {
  console.log('\n── Streaming throughput ──');
  const results = [];

  for (const size of SIZES) {
    const buf = buffers.get(size);
    console.log(`\n${sizeLabel(size)}:`);

    for (const [name, algo] of XXHASHERS) {
      const r = measure(`  ${name}`, makeStreamRunner(algo, buf), size);
      results.push({ name, size_bytes: size, ...r });
    }

    for (const [name, algo] of CRYPTO_ALGOS) {
      const r = measure(`  ${name}`, (n) => {
        const h = crypto.createHash(algo);
        for (let i = 0; i < n; i++) h.update(buf);
        h.digest();
      }, size);
      results.push({ name, size_bytes: size, ...r });
    }
  }

  return results;
}

// ═══════════════════════════════════════════
// Part 2: One-shot throughput sweep
// ═══════════════════════════════════════════
function oneshotSweep() {
  console.log('\n── One-shot throughput ──');
  const results = [];

  for (const size of SIZES) {
    const buf = buffers.get(size);
    console.log(`\n${sizeLabel(size)}:`);

    for (const [name, algo] of XXHASHERS) {
      const r = measure(`  ${name}`, makeOneshotRunner(algo, buf), size);
      results.push({ name, size_bytes: size, ...r });
    }

    // Retain Buffer-output one-shot series for cross-version comparison with v2
    const xxh3BytesFn = xxh3.hashBytes;
    const rBytes = measure('  XXH3 (Buffer)', (n) => {
      let r;
      for (let i = 0; i < n; i++) r = xxh3BytesFn(buf);
      return r;
    }, size);
    results.push({ name: 'XXH3 (Buffer)', size_bytes: size, ...rBytes });

    if (HAS_CRYPTO_HASH) {
      for (const [name, algo] of CRYPTO_ALGOS) {
        const r = measure(`  ${name}`, (n) => {
          for (let i = 0; i < n; i++) crypto.hash(algo, buf, 'buffer');
        }, size);
        results.push({ name, size_bytes: size, ...r });
      }
    } else {
      for (const [name, algo] of CRYPTO_ALGOS) {
        const r = measure(`  ${name}`, (n) => {
          for (let i = 0; i < n; i++) crypto.createHash(algo).update(buf).digest();
        }, size);
        results.push({ name, size_bytes: size, ...r });
      }
    }
  }

  return results;
}

function collectMetadata() {
  const cpus = os.cpus();
  const binding = loadBinding();
  return {
    os: os.platform(),
    osVersion: os.version(),
    arch: os.arch(),
    cpuModel: cpus.length > 0 ? cpus[0].model : 'unknown',
    cpuCount: cpus.length,
    totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    engine: binding.engine || 'unknown',
    compiler: process.env.BENCHMARK_COMPILER || 'unknown',
    xxhashVersion: '0.8.4',
    sizes: SIZES,
    targetMs: TARGET_MS,
    warmupRuns: WARMUP,
    measuredRuns: RUNS,
    headlineChunk: HEADLINE_CHUNK,
    hasCryptoHash: HAS_CRYPTO_HASH,
    timestamp: new Date().toISOString(),
  };
}

function printSweepTable(title, results, names) {
  console.log(`\n${title}`);
  const nameW = 15;
  const colW = 8;
  let header = 'Hash'.padEnd(nameW);
  for (const s of SIZES) header += sizeLabel(s).padStart(colW);
  console.log(header);
  console.log('-'.repeat(header.length));

  for (const name of names) {
    let row = name.padEnd(nameW);
    for (const s of SIZES) {
      const r = results.find(x => x.name === name && x.size_bytes === s);
      row += (r ? r.median_gbps.toFixed(2) : '-').padStart(colW);
    }
    console.log(row);
  }
}

function main() {
  const metadata = collectMetadata();

  console.log('=== xxhash-addon v3 Benchmark ===');
  console.log(`Platform: ${metadata.os} ${metadata.arch} | CPU: ${metadata.cpuModel}`);
  console.log(`Node: ${metadata.nodeVersion} | Engine: ${metadata.engine} | Compiler: ${metadata.compiler}`);
  console.log(`Target: ~${TARGET_MS}ms/run | ${WARMUP} warmup + ${RUNS} measured runs`);

  const streaming = streamingSweep();
  const oneshot = oneshotSweep();

  const headline = streaming
    .filter(r => r.size_bytes === HEADLINE_CHUNK)
    .map(({ name, median_gbps, min_gbps, max_gbps }) => ({
      name, chunk_bytes: HEADLINE_CHUNK, median_gbps, min_gbps, max_gbps,
    }));

  printSweepTable('=== Streaming Throughput (GB/s) ===', streaming, STREAMING_NAMES);
  printSweepTable('=== One-shot Throughput (GB/s) ===', oneshot, ONESHOT_NAMES);

  console.log('\n=== Headline: Streaming @ 64 KB chunks (GB/s) ===');
  for (const r of headline) {
    console.log(`  ${r.name.padEnd(8)} ${r.median_gbps.toFixed(2)}`);
  }

  const output = { metadata, streaming, oneshot, headline };
  const jsonStr = JSON.stringify(output, null, 2);

  if (process.env.BENCHMARK_OUTPUT) {
    fs.writeFileSync(process.env.BENCHMARK_OUTPUT, jsonStr, 'utf8');
    console.log(`\nJSON written to ${process.env.BENCHMARK_OUTPUT}`);
  }

  console.log('\n--- JSON_START ---');
  console.log(jsonStr);
  console.log('--- JSON_END ---');
}

main();
