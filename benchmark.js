'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { Readable } = require('stream');
const { XXHash32, XXHash64, XXHash3, XXHash128 } = require('./xxhash-addon');

// ── Sanitizer guard ──
if (process.env.DEBUG === '1') {
  console.error(
    'ERROR: DEBUG=1 — addon may be built with sanitizers (2-5x slower).\n' +
    'Rebuild without sanitizers first: npm run ci:build'
  );
  process.exit(1);
}

// ── Configuration ──
const TARGET_MS = Number(process.env.BENCHMARK_TARGET_MS) || 60;
const CALIBRATE_MIN_MS = Math.min(25, Math.max(10, Math.floor(TARGET_MS / 2)));
const WARMUP = 1;
const RUNS = 5;
const HEADLINE_CHUNK = 65536;
const HAS_ZLIB_CRC32 = typeof zlib.crc32 === 'function';

const ONESHOT_ALL_SIZES = [
  0, 16, 32, 128, 240, 241,
  1024, 4096, 16384, 65536, 262144, 1048576, 16777216
];
const ONESHOT_KEY_SIZES = [32, 240, 241, 1024, 65536, 1048576, 16777216];
const STREAMING_SIZES = [1024, 4096, 16384, 65536, 262144, 1048576, 16777216];

// ── Optional published baseline (e.g. xxhash-addon@2.1.2) ──
function loadBaseline() {
  const dir = process.env.BENCHMARK_BASELINE_DIR;
  if (!dir) return null;
  const resolved = path.resolve(dir);
  const candidates = [
    path.join(resolved, 'node_modules', 'xxhash-addon'),
    resolved
  ];
  for (const modDir of candidates) {
    const pkgPath = path.join(modDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const mod = require(modDir);
      return {
        version: pkg.version || 'published',
        XXHash32: mod.XXHash32,
        XXHash64: mod.XXHash64,
        XXHash3: mod.XXHash3,
        XXHash128: mod.XXHash128
      };
    }
  }
  throw new Error(`BENCHMARK_BASELINE_DIR=${dir} does not contain xxhash-addon`);
}

const baseline = loadBaseline();

// ── Pre-allocated test buffers ──
const buffers = new Map();
for (const size of ONESHOT_ALL_SIZES) {
  const buf = Buffer.alloc(size);
  if (size > 0) crypto.randomFillSync(buf);
  buffers.set(size, buf);
}

// Prevent dead-code elimination across loops.
let gSink = null;

function median(arr) {
  const sorted = arr.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length & 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function sizeLabel(bytes) {
  if (bytes >= 1 << 20) return (bytes >> 20) + 'MB';
  if (bytes >= 1 << 10) return (bytes >> 10) + 'KB';
  return bytes + 'B';
}

function calibrate(fn) {
  let n = 1;
  for (;;) {
    const t0 = process.hrtime.bigint();
    gSink = fn(n);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms >= CALIBRATE_MIN_MS) {
      return Math.max(1, Math.min(2e8, Math.round((n * TARGET_MS) / ms)));
    }
    n = ms < 0.2 ? n * 64 : Math.max(n + 1, Math.ceil((n * (CALIBRATE_MIN_MS * 1.5)) / ms));
    if (n >= 2e8) return 2e8;
  }
}

function measure(label, fn, bytesPerOp) {
  process.stdout.write(`${label} ...`);
  const n = calibrate(fn);
  for (let i = 0; i < WARMUP; i++) gSink = fn(n);

  const elapsedNsList = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = process.hrtime.bigint();
    gSink = fn(n);
    elapsedNsList.push(Number(process.hrtime.bigint() - t0));
  }

  const nsPerOpList = elapsedNsList.map((ns) => ns / n);
  const medNs = round3(median(nsPerOpList));
  const minNs = round3(Math.min(...nsPerOpList));
  const maxNs = round3(Math.max(...nsPerOpList));

  const out = {
    bytes: bytesPerOp,
    iters: n,
    median_ns: medNs,
    min_ns: minNs,
    max_ns: maxNs
  };

  if (bytesPerOp > 0) {
    const toGbps = (nsPerOp) => round3((bytesPerOp / (1 << 30)) / (nsPerOp / 1e9));
    out.median_gbps = toGbps(median(nsPerOpList));
    out.min_gbps = toGbps(Math.max(...nsPerOpList));
    out.max_gbps = toGbps(Math.min(...nsPerOpList));
    process.stdout.write(` ${medNs.toFixed(1)} ns (${out.median_gbps.toFixed(2)} GB/s)\n`);
  } else {
    process.stdout.write(` ${medNs.toFixed(1)} ns\n`);
  }

  return out;
}

async function measureAsync(label, fn, totalBytes) {
  process.stdout.write(`${label} ...`);
  for (let i = 0; i < 2; i++) gSink = await fn();

  const elapsedNsList = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = process.hrtime.bigint();
    gSink = await fn();
    elapsedNsList.push(Number(process.hrtime.bigint() - t0));
  }

  const medNs = median(elapsedNsList);
  const toGbps = (ns) => round3((totalBytes / (1 << 30)) / (ns / 1e9));
  const out = {
    bytes: totalBytes,
    median_ms: round3(medNs / 1e6),
    min_ms: round3(Math.min(...elapsedNsList) / 1e6),
    max_ms: round3(Math.max(...elapsedNsList) / 1e6),
    median_gbps: toGbps(medNs),
    min_gbps: toGbps(Math.max(...elapsedNsList)),
    max_gbps: toGbps(Math.min(...elapsedNsList))
  };
  process.stdout.write(` ${out.median_ms.toFixed(2)} ms (${out.median_gbps.toFixed(2)} GB/s)\n`);
  return out;
}

// ── Suite 1: One-shot size sweep (0 B -> 16 MB) ──
function runOneshotSizeSweep() {
  console.log('\n── Suite 1: One-shot Size Sweep (Buffer, 0 B -> 16 MB) ──');
  const results = [];

  for (const size of ONESHOT_ALL_SIZES) {
    const buf = buffers.get(size);
    const lbl = sizeLabel(size);
    console.log(`\n${lbl}:`);

    results.push({
      name: 'XXH3.hashInt',
      size_bytes: size,
      ...measure('  XXH3.hashInt', (n) => {
        let s;
        for (let i = 0; i < n; i++) s = XXHash3.hashInt(buf);
        return s;
      }, size)
    });

    results.push({
      name: 'XXH3.hash',
      size_bytes: size,
      ...measure('  XXH3.hash', (n) => {
        let s;
        for (let i = 0; i < n; i++) s = XXHash3.hash(buf);
        return s;
      }, size)
    });

    if (baseline) {
      results.push({
        name: 'baseline.XXH3.hash',
        size_bytes: size,
        ...measure(`  v${baseline.version} XXH3.hash`, (n) => {
          let s;
          for (let i = 0; i < n; i++) s = baseline.XXHash3.hash(buf);
          return s;
        }, size)
      });
    }

    if (HAS_ZLIB_CRC32) {
      results.push({
        name: 'zlib.crc32',
        size_bytes: size,
        ...measure('  zlib.crc32', (n) => {
          let s;
          for (let i = 0; i < n; i++) s = zlib.crc32(buf);
          return s;
        }, size)
      });
    }

    if (ONESHOT_KEY_SIZES.includes(size)) {
      for (const [name, Cls, BaseCls] of [
        ['XXH32.hash', XXHash32, baseline ? baseline.XXHash32 : null],
        ['XXH64.hash', XXHash64, baseline ? baseline.XXHash64 : null],
        ['XXH128.hash', XXHash128, baseline ? baseline.XXHash128 : null]
      ]) {
        results.push({
          name,
          size_bytes: size,
          ...measure(`  ${name}`, (n) => {
            let s;
            for (let i = 0; i < n; i++) s = Cls.hash(buf);
            return s;
          }, size)
        });
        if (BaseCls) {
          results.push({
            name: `baseline.${name}`,
            size_bytes: size,
            ...measure(`  v${baseline.version} ${name}`, (n) => {
              let s;
              for (let i = 0; i < n; i++) s = BaseCls.hash(buf);
              return s;
            }, size)
          });
        }
      }
    }
  }

  return results;
}

// ── Suite 2: Streaming throughput sweep (1 KB -> 16 MB) ──
function runStreamingSizeSweep() {
  console.log('\n── Suite 2: Streaming Throughput Sweep (1 KB -> 16 MB) ──');
  const results = [];
  const seed4 = Buffer.alloc(4);
  const seed8 = Buffer.alloc(8);

  for (const size of STREAMING_SIZES) {
    const buf = buffers.get(size);
    console.log(`\n${sizeLabel(size)}:`);

    for (const [name, Cls] of [
      ['XXH32', XXHash32],
      ['XXH64', XXHash64],
      ['XXH3', XXHash3],
      ['XXH128', XXHash128]
    ]) {
      const h = new Cls();
      results.push({
        name,
        size_bytes: size,
        ...measure(`  ${name}`, (n) => {
          h.reset();
          for (let i = 0; i < n; i++) h.update(buf);
          return h.digest();
        }, size)
      });
    }

    if (baseline) {
      const bh3 = new baseline.XXHash3(seed8);
      results.push({
        name: 'baseline.XXH3',
        size_bytes: size,
        ...measure(`  v${baseline.version} XXH3`, (n) => {
          bh3.reset();
          for (let i = 0; i < n; i++) bh3.update(buf);
          return bh3.digest();
        }, size)
      });

      if (size === HEADLINE_CHUNK) {
        for (const [name, BaseCls, bSeed] of [
          ['baseline.XXH32', baseline.XXHash32, seed4],
          ['baseline.XXH64', baseline.XXHash64, seed8],
          ['baseline.XXH128', baseline.XXHash128, seed8]
        ]) {
          const bh = new BaseCls(bSeed);
          results.push({
            name,
            size_bytes: size,
            ...measure(`  v${baseline.version} ${name.slice(9)}`, (n) => {
              bh.reset();
              for (let i = 0; i < n; i++) bh.update(buf);
              return bh.digest();
            }, size)
          });
        }
      }
    }

    if (HAS_ZLIB_CRC32) {
      results.push({
        name: 'zlib.crc32',
        size_bytes: size,
        ...measure('  zlib.crc32 (incremental)', (n) => {
          let crc = 0;
          for (let i = 0; i < n; i++) crc = zlib.crc32(buf, crc);
          return crc;
        }, size)
      });
    }
  }

  return results;
}

// ── Suite 3: API formats, seeds/secrets, and streaming lifecycle overhead ──
function runApiOverhead() {
  console.log('\n── Suite 3: API Formats, Seed/Secret & Streaming Lifecycle ──');
  const b32 = buffers.get(32);
  const b1k = buffers.get(1024);
  const b64k = buffers.get(65536);
  const seed8 = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
  const secret192 = Buffer.alloc(192, 0x5a);
  const results = [];

  const push = (name, bytes, fn) => {
    results.push({ name, ...measure(`  ${name}`, fn, bytes) });
  };

  // Output format comparison at 32 B
  push('XXH32.hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash32.hashInt(b32); return s; });
  push('XXH32.hashHex(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash32.hashHex(b32); return s; });
  push('XXH64.hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash64.hashInt(b32); return s; });
  push('XXH64.hashHex(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash64.hashHex(b32); return s; });
  push('XXH3.hashHex(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash3.hashHex(b32); return s; });
  push('XXH128.hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash128.hashInt(b32); return s; });
  push('XXH128.hashHex(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash128.hashHex(b32); return s; });
  if (baseline) {
    push('baseline.XXH3.hashHex(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = baseline.XXHash3.hash(b32).toString('hex'); return s; });
    push('baseline.XXH128.hashHex(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = baseline.XXHash128.hash(b32).toString('hex'); return s; });
  }

  // Bound seeded / secret facades
  const reusedSeed = XXHash3.withSeed(42n);
  const reusedSecret = XXHash3.withSecret(secret192);
  const reusedSecSeed = XXHash3.withSecretAndSeed(secret192, 42n);
  push('XXH3.withSeed(42n).hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSeed.hashInt(b32); return s; });
  push('XXH3.withSeed(42n).hashInt(1KB)', 1024, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSeed.hashInt(b1k); return s; });
  push('XXH3.withSeed(42n).hashInt(64KB)', 65536, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSeed.hashInt(b64k); return s; });
  push('fresh XXH3.withSeed(i).hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = XXHash3.withSeed(i).hashInt(b32); return s; });
  push('XXH3.withSecret.hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSecret.hashInt(b32); return s; });
  push('XXH3.withSecret.hashInt(64KB)', 65536, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSecret.hashInt(b64k); return s; });
  push('XXH3.withSecretAndSeed.hashInt(32B)', 32, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSecSeed.hashInt(b32); return s; });
  push('XXH3.withSecretAndSeed.hashInt(64KB)', 65536, (n) => { let s; for (let i = 0; i < n; i++) s = reusedSecSeed.hashInt(b64k); return s; });

  // Streaming lifecycle overhead (32 B)
  const h3 = new XXHash3(seed8);
  push('h3.update(32B)', 32, (n) => { for (let i = 0; i < n; i++) h3.update(b32); return h3; });
  push('new XXH3(seed).update(32B).digest()', 32, (n) => { let s; for (let i = 0; i < n; i++) s = new XXHash3(seed8).update(b32).digest(); return s; });
  push('h3.reset().update(32B).digest()', 32, (n) => { let s; for (let i = 0; i < n; i++) s = h3.reset().update(b32).digest(); return s; });
  push('h3.reset().update(32B).digestInt()', 32, (n) => { let s; for (let i = 0; i < n; i++) s = h3.reset().update(b32).digestInt(); return s; });
  push('h3.reset().update(32B).digestHex()', 32, (n) => { let s; for (let i = 0; i < n; i++) s = h3.reset().update(b32).digestHex(); return s; });
  push('h3.clone()', 0, (n) => { let s; for (let i = 0; i < n; i++) s = h3.clone(); return s; });

  if (baseline) {
    const bh3 = new baseline.XXHash3(seed8);
    push('baseline.h3.update(32B)', 32, (n) => { for (let i = 0; i < n; i++) bh3.update(b32); return bh3; });
    push('baseline.new XXH3(seed).update(32B).digest()', 32, (n) => {
      let s;
      for (let i = 0; i < n; i++) {
        const h = new baseline.XXHash3(seed8);
        h.update(b32);
        s = h.digest();
      }
      return s;
    });
    push('baseline.h3.reset().update(32B).digest()', 32, (n) => {
      let s;
      for (let i = 0; i < n; i++) {
        bh3.reset();
        bh3.update(b32);
        s = bh3.digest();
      }
      return s;
    });
  }

  return results;
}

// ── Suite 4: Input types (binary views & 3-tier UTF-8 strings) ──
function runInputTypes() {
  console.log('\n── Suite 4: Input Types (Binary Views & 3-Tier UTF-8 Strings) ──');
  const results = [];
  const push = (category, name, bytes, fn) => {
    results.push({ category, name, ...measure(`  [${category}] ${name}`, fn, bytes) });
  };

  // Binary views at 32 B and 64 KB
  for (const size of [32, 65536]) {
    const lbl = sizeLabel(size);
    const backing = new ArrayBuffer(size + 16);
    new Uint8Array(backing).set(buffers.get(size), 8);

    const buf = buffers.get(size);
    const u8 = new Uint8Array(backing, 0, size);
    const u8Off = new Uint8Array(backing, 8, size);
    const i32 = new Int32Array(backing, 8, size >> 2);
    const dv = new DataView(backing, 8, size);
    const ab = new ArrayBuffer(size);
    new Uint8Array(ab).set(buffers.get(size));
    const sab = new SharedArrayBuffer(size);
    new Uint8Array(sab).set(buffers.get(size));

    for (const [typeName, val] of [
      ['Buffer', buf],
      ['Uint8Array', u8],
      ['Uint8Array(offset)', u8Off],
      ['Int32Array', i32],
      ['DataView', dv],
      ['ArrayBuffer', ab],
      ['SharedArrayBuffer', sab]
    ]) {
      push(`binary_${lbl}`, `XXH3.hashInt(${typeName})`, size, (n) => {
        let s;
        for (let i = 0; i < n; i++) s = XXHash3.hashInt(val);
        return s;
      });
    }

    if (HAS_ZLIB_CRC32) {
      push(`binary_${lbl}`, 'zlib.crc32(Uint8Array)', size, (n) => {
        let s;
        for (let i = 0; i < n; i++) s = zlib.crc32(u8);
        return s;
      });
    }
  }

  // 3-tier UTF-8 strings
  const str16 = '0123456789abcdef';
  const str31 = 'a'.repeat(31);
  const str32 = 'a'.repeat(32);
  const str1k = 'a'.repeat(1024);
  const str1kUtf8 = ('日本語テスト🚀café_').repeat(42);
  const str32k = 'a'.repeat(32768);
  const str128k = 'a'.repeat(131072);

  const stringCases = [
    ['str16_ascii (T1 stack)', str16, Buffer.byteLength(str16)],
    ['str31_ascii (T1 max)', str31, Buffer.byteLength(str31)],
    ['str32_ascii (T2 scratch)', str32, Buffer.byteLength(str32)],
    ['str1k_ascii (T2 scratch)', str1k, Buffer.byteLength(str1k)],
    ['str1k_utf8 (T2 multibyte)', str1kUtf8, Buffer.byteLength(str1kUtf8)],
    ['str32k_ascii (T2 large)', str32k, Buffer.byteLength(str32k)],
    ['str128k_ascii (T3 C-direct)', str128k, Buffer.byteLength(str128k)]
  ];

  for (const [label, str, byteLen] of stringCases) {
    push('string', `XXH3.hashInt(${label})`, byteLen, (n) => {
      let s;
      for (let i = 0; i < n; i++) s = XXHash3.hashInt(str);
      return s;
    });
    push('string', `XXH3.hash(${label})`, byteLen, (n) => {
      let s;
      for (let i = 0; i < n; i++) s = XXHash3.hash(str);
      return s;
    });
    if (baseline) {
      push('string', `baseline.XXH3.hash(Buffer.from(${label}))`, byteLen, (n) => {
        let s;
        for (let i = 0; i < n; i++) s = baseline.XXHash3.hash(Buffer.from(str));
        return s;
      });
    }
    if (HAS_ZLIB_CRC32) {
      push('string', `zlib.crc32(${label})`, byteLen, (n) => {
        let s;
        for (let i = 0; i < n; i++) s = zlib.crc32(str);
        return s;
      });
    }
  }

  // Dynamic ConsString template (Tier 1)
  push('string', 'XXH3.hashInt(ConsString template)', 24, (n) => {
    let s;
    for (let i = 0; i < n; i++) s = XXHash3.hashInt(`user:${i}:session:${i & 255}`);
    return s;
  });
  if (baseline) {
    push('string', 'baseline.XXH3.hash(Buffer.from(ConsString))', 24, (n) => {
      let s;
      for (let i = 0; i < n; i++) s = baseline.XXHash3.hash(Buffer.from(`user:${i}:session:${i & 255}`));
      return s;
    });
  }

  return results;
}

// ── Suite 5: Async hashStream (16 MB via Node Readable) ──
async function runAsyncStreams() {
  console.log('\n── Suite 5: Async hashStream (16 MB via Node Readable) ──');
  const totalBytes = 16 * 1024 * 1024;
  const b1k = buffers.get(1024);
  const b64k = buffers.get(65536);
  const chunks1k = Array.from({ length: 16384 }, () => b1k);
  const chunks64k = Array.from({ length: 256 }, () => b64k);

  return [
    {
      name: 'XXH3.hashStream(1KB x 16384)',
      ...(await measureAsync('  XXH3.hashStream(1KB x 16384)', () => XXHash3.hashStream(Readable.from(chunks1k)), totalBytes))
    },
    {
      name: 'XXH3.hashStreamInt(1KB x 16384)',
      ...(await measureAsync('  XXH3.hashStreamInt(1KB x 16384)', () => XXHash3.hashStreamInt(Readable.from(chunks1k)), totalBytes))
    },
    {
      name: 'XXH3.hashStream(64KB x 256)',
      ...(await measureAsync('  XXH3.hashStream(64KB x 256)', () => XXHash3.hashStream(Readable.from(chunks64k)), totalBytes))
    },
    {
      name: 'XXH3.hashStreamInt(64KB x 256)',
      ...(await measureAsync('  XXH3.hashStreamInt(64KB x 256)', () => XXHash3.hashStreamInt(Readable.from(chunks64k)), totalBytes))
    }
  ];
}

function detectLibc() {
  if (process.platform !== 'linux') return null;
  if (process.env.BENCHMARK_PLATFORM) {
    if (process.env.BENCHMARK_PLATFORM.includes('musl')) return 'musl';
    if (process.env.BENCHMARK_PLATFORM.includes('glibc')) return 'glibc';
  }
  try {
    const header = process.report && process.report.getReport().header;
    if (header && header.glibcVersionRuntime) return 'glibc';
    return 'musl';
  } catch (_) {
    return 'glibc';
  }
}

function collectMetadata() {
  const cpus = os.cpus();
  const libc = detectLibc();
  const defaultPlatform = libc
    ? `${os.platform()}-${os.arch()}-${libc}`
    : `${os.platform()}-${os.arch()}`;
  return {
    platform: process.env.BENCHMARK_PLATFORM || defaultPlatform,
    os: os.platform(),
    osVersion: os.version(),
    arch: os.arch(),
    libc,
    cpuModel: cpus.length > 0 ? cpus[0].model : 'unknown',
    cpuCount: cpus.length,
    totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    nodeVersion: process.version,
    nodeMajor: Number(process.version.replace(/^v/, '').split('.')[0]),
    v8Version: process.versions.v8,
    compiler: process.env.BENCHMARK_COMPILER || 'unknown',
    xxhashVersion: '0.8.4',
    baselineVersion: baseline ? baseline.version : null,
    hasZlibCrc32: HAS_ZLIB_CRC32,
    targetMs: TARGET_MS,
    warmupRuns: WARMUP,
    measuredRuns: RUNS,
    headlineChunk: HEADLINE_CHUNK,
    timestamp: new Date().toISOString()
  };
}

async function main() {
  const metadata = collectMetadata();
  console.log('=== xxhash-addon Benchmark ===');
  console.log(`Platform: ${metadata.platform} | CPU: ${metadata.cpuModel}`);
  console.log(`Node: ${metadata.nodeVersion} (V8 ${metadata.v8Version}) | Compiler: ${metadata.compiler}`);
  console.log(`Baselines: published=${metadata.baselineVersion || 'none'}, zlib.crc32=${metadata.hasZlibCrc32}`);
  console.log(`Target: ~${TARGET_MS}ms/run | ${WARMUP} warmup + ${RUNS} measured runs`);

  const oneshot = runOneshotSizeSweep();
  const streaming = runStreamingSizeSweep();
  const apiOverhead = runApiOverhead();
  const inputTypes = runInputTypes();
  const streamAsync = await runAsyncStreams();

  const headlineLatency = {
    xxh3_hashInt_ns: (oneshot.find((r) => r.name === 'XXH3.hashInt' && r.size_bytes === 32) || {}).median_ns ?? null,
    xxh3_hash_ns: (oneshot.find((r) => r.name === 'XXH3.hash' && r.size_bytes === 32) || {}).median_ns ?? null,
    xxh3_hashHex_ns: (apiOverhead.find((r) => r.name === 'XXH3.hashHex(32B)') || {}).median_ns ?? null,
    baseline_xxh3_hash_ns: (oneshot.find((r) => r.name === 'baseline.XXH3.hash' && r.size_bytes === 32) || {}).median_ns ?? null,
    zlib_crc32_ns: (oneshot.find((r) => r.name === 'zlib.crc32' && r.size_bytes === 32) || {}).median_ns ?? null
  };

  const headlineThroughput = streaming
    .filter((r) => r.size_bytes === HEADLINE_CHUNK)
    .map(({ name, median_gbps, min_gbps, max_gbps, median_ns }) => ({
      name,
      chunk_bytes: HEADLINE_CHUNK,
      median_gbps,
      min_gbps,
      max_gbps,
      median_ns
    }));

  const output = {
    metadata,
    headlineLatency,
    headlineThroughput,
    oneshot,
    streaming,
    apiOverhead,
    inputTypes,
    streamAsync
  };

  if (gSink === Symbol.for('never')) console.log(gSink);

  const jsonStr = JSON.stringify(output, null, 2);
  if (process.env.BENCHMARK_OUTPUT) {
    fs.writeFileSync(process.env.BENCHMARK_OUTPUT, jsonStr, 'utf8');
    console.log(`\nJSON written to ${process.env.BENCHMARK_OUTPUT}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
