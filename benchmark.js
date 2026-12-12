'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { Readable } = require('stream');
const pkg = require('./package.json');
const currentMod = require('./xxhash-addon');

// ── Sanitizer guard ──
if (process.env.DEBUG === '1') {
  console.error(
    'ERROR: DEBUG=1 — addon may be built with sanitizers (2-5x slower).\n' +
    'Rebuild without sanitizers first: npm run ci:build'
  );
  process.exit(1);
}

// ── Configuration ──
const TARGET_MS = Number(process.env.BENCHMARK_TARGET_MS) || 40;
const CALIBRATE_MIN_MS = Math.min(20, Math.max(8, Math.floor(TARGET_MS / 2)));
const WARMUP = Number(process.env.BENCHMARK_WARMUP) || 2;
const RUNS = Number(process.env.BENCHMARK_RUNS) || 7;
const NOISY_IQR_PCT = 8;
const SLAB_BYTES = 32 * 1024 * 1024;
const ASYNC_STREAM_BYTES = 16 * 1024 * 1024;
const HEADLINE_STREAM_CHUNK = 65536;
const HAS_ZLIB_CRC32 = typeof zlib.crc32 === 'function';
const HAS_GC = typeof global.gc === 'function';

const ALGORITHMS = ['xxh32', 'xxh64', 'xxh3', 'xxh128'];
const ALGO_DISPLAY = {
  xxh32: 'XXH32',
  xxh64: 'XXH64',
  xxh3: 'XXH3',
  xxh128: 'XXH128',
  crc32: 'CRC32'
};

// Neutral power-of-2 / power-of-4 sizes — zero algorithm-specific magic boundaries.
const ONESHOT_SIZES = [
  0, 16, 64, 256,
  1024, 4096, 16384, 65536, 262144, 1048576, 16777216
];
const ONESHOT_HEX_SIZES = [64, 1024, 65536];
const STREAMING_CHUNK_SIZES = [4096, 16384, 65536, 262144, 1048576];

// Prevent dead-code elimination across loops.
let gSink = 0;

// ── Deterministic PRNG (xoshiro128** seeded identically across platforms & runs) ──
function createPrng(seed) {
  let s0 = (seed ^ 0x9e3779b9) >>> 0;
  let s1 = Math.imul(s0 ^ 0x85ebca6b, 0xc2b2ae35) >>> 0;
  let s2 = Math.imul(s1 ^ 0x27d4eb2f, 0x165667b1) >>> 0;
  let s3 = Math.imul(s2 ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;

  function nextU32() {
    const r = Math.imul(s1, 5);
    const result = Math.imul(((r << 7) | (r >>> 25)) >>> 0, 9) >>> 0;
    const t = (s1 << 9) >>> 0;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0;
    return result;
  }

  return {
    nextU32,
    fillBuffer(buf) {
      const n4 = buf.byteLength >>> 2;
      const u32 = new Uint32Array(buf.buffer, buf.byteOffset, n4);
      for (let i = 0; i < n4; i++) u32[i] = nextU32();
      for (let i = n4 << 2; i < buf.byteLength; i++) buf[i] = nextU32() & 0xff;
      return buf;
    },
    hex(chars) {
      const HEX = '0123456789abcdef';
      let out = '';
      let v = 0;
      let rem = 0;
      for (let i = 0; i < chars; i++) {
        if (rem === 0) {
          v = nextU32();
          rem = 8;
        }
        out += HEX[v & 0xf];
        v >>>= 4;
        rem--;
      }
      return out;
    }
  };
}

// ── Fair Node Readable consumer for competitors without a built-in hashStream ──
function consumeReadableBuffer(stream, createHasher) {
  return new Promise((resolve, reject) => {
    const h = createHasher();
    let settled = false;
    function cleanup() {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
    }
    function onData(chunk) {
      h.update(chunk);
    }
    function onEnd() {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(h.digestBuffer());
      }
    }
    function onError(err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }
    stream.on('error', onError);
    stream.on('end', onEnd);
    stream.on('data', onData);
  });
}

function consumeReadableInt(stream, createHasher) {
  return new Promise((resolve, reject) => {
    const h = createHasher();
    let settled = false;
    function cleanup() {
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
    }
    function onData(chunk) {
      h.update(chunk);
    }
    function onEnd() {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(h.digestInt());
      }
    }
    function onError(err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }
    stream.on('error', onError);
    stream.on('end', onEnd);
    stream.on('data', onData);
  });
}

// ── Optional published baseline loader (e.g. xxhash-addon@2.1.2) ──
function loadBaselineModule() {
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
      const basePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const mod = require(modDir);
      return { version: basePkg.version || 'published', mod };
    }
  }
  throw new Error(`BENCHMARK_BASELINE_DIR=${dir} does not contain xxhash-addon`);
}

// ── Neutral Competitor Adapter Registry ──
// Every competitor (including xxhash-addon current) goes through the exact same
// declarative adapter contract so timing, verification, sinks, and statistics are
// completely symmetric. Add future competitors as another entry below.
function createCompetitors() {
  const competitors = [];

  // 1. xxhash-addon (current working tree)
  function wrapCurrentAlgo(Cls, intKind, hasSecret) {
    return {
      intKind,
      hashBuffer: { fn: (buf) => Cls.hash(buf), emulated: false },
      hashInt: { fn: (buf) => Cls.hashInt(buf), emulated: false },
      hashHex: { fn: (buf) => Cls.hashHex(buf), emulated: false },
      hashStringBuffer: { fn: (str) => Cls.hash(str), emulated: false },
      hashStringInt: { fn: (str) => Cls.hashInt(str), emulated: false },
      createStreaming(seed) {
        const h = seed !== undefined ? new Cls(seed) : new Cls();
        return {
          reset: () => h.reset(),
          update: (buf) => h.update(buf),
          digestBuffer: () => h.digest(),
          digestInt: () => h.digestInt(),
          digestHex: () => h.digestHex(),
          clone: () => h.clone()
        };
      },
      hashStreamBuffer: { fn: (stream) => Cls.hashStream(stream), emulated: false },
      hashStreamInt: { fn: (stream) => Cls.hashStreamInt(stream), emulated: false },
      withSeed: (seed) => Cls.withSeed(seed),
      withSecret: hasSecret ? (secret) => Cls.withSecret(secret) : null,
      withSecretAndSeed: hasSecret ? (secret, seed) => Cls.withSecretAndSeed(secret, seed) : null,
      supportedViews: ['Buffer', 'Uint8Array', 'Uint8Array(offset)', 'Int32Array', 'DataView', 'ArrayBuffer', 'SharedArrayBuffer']
    };
  }

  competitors.push({
    id: 'current',
    label: `xxhash-addon (current)`,
    version: `${pkg.version}-dev`,
    algorithms: {
      xxh32: wrapCurrentAlgo(currentMod.XXHash32, 'u32', false),
      xxh64: wrapCurrentAlgo(currentMod.XXHash64, 'u64', false),
      xxh3: wrapCurrentAlgo(currentMod.XXHash3, 'u64', true),
      xxh128: wrapCurrentAlgo(currentMod.XXHash128, 'u128', true)
    }
  });

  // 2. Published baseline (e.g. xxhash-addon@2.1.2)
  const baseLoaded = loadBaselineModule();
  if (baseLoaded) {
    const seed4Zero = Buffer.alloc(4);
    const seed8Zero = Buffer.alloc(8);

    function wrapBaselineAlgo(BaseCls, zeroSeed) {
      function createStreaming(seedBuf) {
        const h = new BaseCls(seedBuf || zeroSeed);
        return {
          reset: () => h.reset(),
          update: (buf) => h.update(buf),
          digestBuffer: () => h.digest(),
          digestInt: null,
          digestHex: null,
          clone: null
        };
      }
      return {
        intKind: null,
        hashBuffer: { fn: (buf) => BaseCls.hash(buf), emulated: false },
        hashInt: null,
        hashHex: { fn: (buf) => BaseCls.hash(buf).toString('hex'), emulated: true },
        hashStringBuffer: { fn: (str) => BaseCls.hash(Buffer.from(str, 'utf8')), emulated: true },
        hashStringInt: null,
        createStreaming,
        hashStreamBuffer: {
          fn: (stream) => consumeReadableBuffer(stream, () => createStreaming(zeroSeed)),
          emulated: true
        },
        hashStreamInt: null,
        withSeed: null,
        withSecret: null,
        withSecretAndSeed: null,
        supportedViews: ['Buffer']
      };
    }

    competitors.push({
      id: 'baseline',
      label: `xxhash-addon@${baseLoaded.version}`,
      version: baseLoaded.version,
      algorithms: {
        xxh32: wrapBaselineAlgo(baseLoaded.mod.XXHash32, seed4Zero),
        xxh64: wrapBaselineAlgo(baseLoaded.mod.XXHash64, seed8Zero),
        xxh3: wrapBaselineAlgo(baseLoaded.mod.XXHash3, seed8Zero),
        xxh128: wrapBaselineAlgo(baseLoaded.mod.XXHash128, seed8Zero)
      }
    });
  }

  // 3. Node.js built-in zlib.crc32 (Node 20.15+ / 22.2+)
  if (HAS_ZLIB_CRC32) {
    function createCrcStreaming() {
      let crc = 0;
      return {
        reset() { crc = 0; },
        update(buf) { crc = zlib.crc32(buf, crc); },
        digestBuffer: null,
        digestInt() { return crc; },
        digestHex() { return crc.toString(16).padStart(8, '0'); },
        clone: null
      };
    }

    competitors.push({
      id: 'zlib',
      label: 'zlib.crc32',
      version: process.version,
      algorithms: {
        crc32: {
          intKind: 'u32',
          hashBuffer: null,
          hashInt: { fn: (buf) => zlib.crc32(buf), emulated: false },
          hashHex: { fn: (buf) => zlib.crc32(buf).toString(16).padStart(8, '0'), emulated: true },
          hashStringBuffer: null,
          hashStringInt: { fn: (str) => zlib.crc32(str), emulated: false },
          createStreaming: createCrcStreaming,
          hashStreamBuffer: null,
          hashStreamInt: {
            fn: (stream) => consumeReadableInt(stream, createCrcStreaming),
            emulated: true
          },
          withSeed: null,
          withSecret: null,
          withSecretAndSeed: null,
          supportedViews: ['Buffer', 'Uint8Array', 'Uint8Array(offset)', 'Int32Array', 'DataView']
        }
      }
    });
  }

  // ── Future competitor slot ──
  // Add an entry with the same shape:
  // {
  //   id: 'competitor_id',
  //   label: 'Display Name',
  //   version: '1.0.0',
  //   algorithms: { xxh32?: {...}, xxh64?: {...}, xxh3?: {...}, xxh128?: {...}, crc32?: {...} }
  // }

  return competitors;
}

// ── Deterministic Corpus Builder (no L1-replay single-buffer illusion) ──
function buildCorpus() {
  const prng = createPrng(0x20261212);

  // 32 MB contiguous backing slab used for large one-shot rings, distinct-chunk streaming, and async streams.
  const slab32M = Buffer.allocUnsafeSlow(SLAB_BYTES);
  prng.fillBuffer(slab32M);

  // One-shot rings of distinct Buffer instances (power-of-2 length for 1-cycle indexing).
  const oneshotRings = new Map();
  for (const size of ONESHOT_SIZES) {
    if (size === 0) {
      oneshotRings.set(0, [Buffer.alloc(0)]);
    } else if (size <= 16384) {
      const targetTotal = Math.min(4 * 1024 * 1024, Math.max(size * 256, 65536));
      let count = 1;
      while (count * 2 <= Math.min(4096, Math.floor(targetTotal / size))) count *= 2;
      const ringSlab = Buffer.allocUnsafeSlow(count * size);
      prng.fillBuffer(ringSlab);
      const ring = new Array(count);
      for (let i = 0; i < count; i++) {
        ring[i] = Buffer.from(ringSlab.buffer, ringSlab.byteOffset + i * size, size);
      }
      oneshotRings.set(size, ring);
    } else {
      const count = SLAB_BYTES / size; // 512 (64KB), 128 (256KB), 32 (1MB), 2 (16MB)
      const ring = new Array(count);
      for (let i = 0; i < count; i++) {
        ring[i] = Buffer.from(slab32M.buffer, slab32M.byteOffset + i * size, size);
      }
      oneshotRings.set(size, ring);
    }
  }

  // Distinct sequential chunks covering the full 32 MB slab for streaming.
  const streamingSlabs = new Map();
  for (const chunkSize of STREAMING_CHUNK_SIZES) {
    const count = SLAB_BYTES / chunkSize;
    const chunks = new Array(count);
    for (let i = 0; i < count; i++) {
      chunks[i] = Buffer.from(slab32M.buffer, slab32M.byteOffset + i * chunkSize, chunkSize);
    }
    streamingSlabs.set(chunkSize, chunks);
  }

  // Async stream distinct chunks covering 16 MB of the slab.
  const asyncChunks = {
    16384: streamingSlabs.get(16384).slice(0, ASYNC_STREAM_BYTES / 16384),
    65536: streamingSlabs.get(65536).slice(0, ASYNC_STREAM_BYTES / 65536)
  };

  // Real-world Workload 1: 1,024 distinct mixed-length cache / KV / routing keys.
  const mixedKeyStrings = new Array(1024);
  const paths = ['users', 'orders', 'invoices', 'sessions', 'projects', 'artifacts', 'events', 'tokens'];
  for (let i = 0; i < 1024; i++) {
    const kind = i & 3;
    if (kind === 0) {
      // Short ID / composite cache key (10–18 B)
      mixedKeyStrings[i] = i & 4 ? `usr:${100000 + i}` : `k:${prng.hex(10)}`;
    } else if (kind === 1) {
      // 36-char UUIDv4
      mixedKeyStrings[i] =
        `${prng.hex(8)}-${prng.hex(4)}-4${prng.hex(3)}-a${prng.hex(3)}-${prng.hex(12)}`;
    } else if (kind === 2) {
      // 64-char SHA-256 style hex token
      mixedKeyStrings[i] = prng.hex(64);
    } else {
      // Realistic REST/URL cache key (48–112 B)
      const p1 = paths[prng.nextU32() % paths.length];
      const p2 = paths[prng.nextU32() % paths.length];
      const extra = (i & 8) ? `&cursor=${prng.hex(16)}&region=us-east-1` : '';
      mixedKeyStrings[i] = `/api/v2/orgs/org-${prng.hex(6)}/${p1}/${1000 + i}/${p2}?limit=${(i % 50) + 1}${extra}`;
    }
  }
  // Deterministic Fisher-Yates shuffle so adjacent iterations vary length unpredictably.
  for (let i = mixedKeyStrings.length - 1; i > 0; i--) {
    const j = prng.nextU32() % (i + 1);
    const tmp = mixedKeyStrings[i];
    mixedKeyStrings[i] = mixedKeyStrings[j];
    mixedKeyStrings[j] = tmp;
  }
  const mixedKeyBuffers = mixedKeyStrings.map((s) => Buffer.from(s, 'utf8'));
  const mixedKeyAvgBytes =
    mixedKeyBuffers.reduce((acc, b) => acc + b.byteLength, 0) / mixedKeyBuffers.length;

  // Real-world Workload 2: 128 distinct realistic JSON API / structured log records (~512 B–2 KB).
  const jsonStrings = new Array(128);
  const services = ['auth-gw', 'billing-api', 'search-idx', 'edge-cache', 'ingest-worker'];
  for (let i = 0; i < 128; i++) {
    const tagCount = 2 + (i % 6);
    const tags = [];
    for (let t = 0; t < tagCount; t++) tags.push(`tag-${prng.hex(6)}`);
    const padLen = 200 + (prng.nextU32() % 1200);
    const obj = {
      id: `evt_${prng.hex(16)}`,
      ts: 1730000000000 + i * 137,
      service: services[i % services.length],
      status: i % 10 === 0 ? 500 : 200,
      latencyMs: (prng.nextU32() % 4500) / 10,
      user: { uid: `u_${10000 + i}`, org: `o_${prng.hex(8)}`, tier: i & 1 ? 'pro' : 'free' },
      tags,
      trace: prng.hex(32),
      payload: prng.hex(padLen)
    };
    jsonStrings[i] = JSON.stringify(obj);
  }
  const jsonBuffers = jsonStrings.map((s) => Buffer.from(s, 'utf8'));
  const jsonAvgBytes = jsonBuffers.reduce((acc, b) => acc + b.byteLength, 0) / jsonBuffers.length;

  // Real-world Workload 3: 64 distinct multilingual UTF-8 strings (~1 KB UTF-8 each).
  const utf8Samples = [
    '日本語のテキスト検索とキャッシュキー生成のベンチマーク🚀',
    'Xin chào Việt Nam — kiểm thử băm chuỗi UTF-8 đa ngôn ngữ⚡',
    'Café résumé naïve überstraße — données structurées européennes🌍',
    'Привет мир — проверка производительности хеширования строк🔧'
  ];
  const utf8MultiStrings = new Array(64);
  for (let i = 0; i < 64; i++) {
    let s = `doc:${i}:${prng.hex(8)}:`;
    while (Buffer.byteLength(s, 'utf8') < 980) {
      s += utf8Samples[(i + s.length) % utf8Samples.length] + `|${prng.hex(6)}|`;
    }
    utf8MultiStrings[i] = s;
  }
  const utf8MultiAvgBytes =
    utf8MultiStrings.reduce((acc, s) => acc + Buffer.byteLength(s, 'utf8'), 0) / utf8MultiStrings.length;

  // Real-world Workload 4: Distinct 32 KB & 128 KB UTF-8 text documents (no single-char repeats).
  function makeDocRing(count, targetBytes) {
    const ring = new Array(count);
    for (let i = 0; i < count; i++) {
      const parts = [];
      let len = 0;
      while (len < targetBytes) {
        const line = `{"seq":${i},"k":"${prng.hex(12)}","v":"${prng.hex(48)}"}\n`;
        parts.push(line);
        len += line.length;
      }
      ring[i] = parts.join('').slice(0, targetBytes);
    }
    return ring;
  }
  const doc32kStrings = makeDocRing(16, 32768);
  const doc128kStrings = makeDocRing(8, 131072);

  return {
    slab32M,
    oneshotRings,
    streamingSlabs,
    asyncChunks,
    mixedKeyStrings,
    mixedKeyBuffers,
    mixedKeyAvgBytes,
    jsonStrings,
    jsonBuffers,
    jsonAvgBytes,
    utf8MultiStrings,
    utf8MultiAvgBytes,
    doc32kStrings,
    doc128kStrings
  };
}

// ── Pre-timing zero-cheat correctness verification ──
// Verifies actual timed samples across every one-shot size, streaming boundary,
// workload corpus, binary view, and seeded/secret facade before starting any clock.
async function verifyCompetitors(competitors, corpus) {
  const emptyRefHex = {
    xxh32: '02cc5d05',
    xxh64: 'ef46db3751d8e999',
    xxh3: '2d06800538d394c2',
    xxh128: '99aa06d3014798d86001c324468d497f'
  };
  const fourChunks = corpus.streamingSlabs.get(16384).slice(0, 4);
  const fourJoined = Buffer.concat(fourChunks);
  const mixedChunks = [
    corpus.oneshotRings.get(16)[0],
    corpus.oneshotRings.get(64)[0],
    corpus.oneshotRings.get(256)[0],
    corpus.oneshotRings.get(1024)[0],
    corpus.oneshotRings.get(4096)[0]
  ];
  const mixedJoined = Buffer.concat(mixedChunks);
  const consSample = `req:42:user:17:tenant:3`;

  const workloadStrSamples = [
    ['verify_utf8', 'héllo 日本語 🚀 verification-vector-2026'],
    ['mixed_keys_0', corpus.mixedKeyStrings[0]],
    ['mixed_keys_1', corpus.mixedKeyStrings[1]],
    ['json_0', corpus.jsonStrings[0]],
    ['utf8_multi_0', corpus.utf8MultiStrings[0]],
    ['cons_string', consSample],
    ['doc32k_0', corpus.doc32kStrings[0]],
    ['doc128k_0', corpus.doc128kStrings[0]]
  ];

  // Build binary view samples at both timed view sizes (64 B and 64 KB).
  const viewSamplesBySize = new Map();
  for (const size of [64, 65536]) {
    const src = corpus.oneshotRings.get(size)[0];
    const backing = new ArrayBuffer(size + 16);
    new Uint8Array(backing).set(src, 8);
    const ab = new ArrayBuffer(size);
    new Uint8Array(ab).set(src);
    const sab = new SharedArrayBuffer(size);
    new Uint8Array(sab).set(src);
    viewSamplesBySize.set(size, {
      Buffer: src,
      Uint8Array: new Uint8Array(ab),
      'Uint8Array(offset)': new Uint8Array(backing, 8, size),
      Int32Array: new Int32Array(backing, 8, size >> 2),
      DataView: new DataView(backing, 8, size),
      ArrayBuffer: ab,
      SharedArrayBuffer: sab
    });
  }

  const secret192 = Buffer.alloc(192);
  createPrng(0x5ec5e7).fillBuffer(secret192);
  const seed4 = Buffer.from([0x00, 0x00, 0x00, 0x2a]); // 42 BE
  const seed8 = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x2a]); // 42n BE

  function toBig(val) {
    return typeof val === 'bigint' ? val : BigInt(val >>> 0);
  }

  // Verify all 4 xxHash algorithms across every timed input size, corpus, view, and facade.
  for (const algo of ALGORITHMS) {
    const impls = competitors.filter((c) => c.algorithms[algo]);
    assert.ok(impls.length > 0, `No competitor registered for ${algo}`);

    // 1. Every timed one-shot size (up to 2 distinct inputs per ring).
    for (const size of ONESHOT_SIZES) {
      const ring = corpus.oneshotRings.get(size);
      const sampleCount = ring.length > 1 ? 2 : 1;
      for (let idx = 0; idx < sampleCount; idx++) {
        const sample = ring[idx];
        const tag = `${sizeLabel(size)}[${idx}]`;
        let expectedHex = size === 0 ? emptyRefHex[algo] : null;
        let expectedBig = expectedHex !== null ? BigInt('0x' + expectedHex) : null;

        for (const comp of impls) {
          const api = comp.algorithms[algo];
          if (api.hashBuffer) {
            const gotHex = api.hashBuffer.fn(sample).toString('hex');
            if (expectedHex === null) {
              expectedHex = gotHex;
              expectedBig = BigInt('0x' + gotHex);
            } else {
              assert.strictEqual(gotHex, expectedHex, `${comp.id}.${algo}.hashBuffer(${tag}) mismatch`);
            }
          }
          if (api.hashHex) {
            const gotHex = api.hashHex.fn(sample);
            if (expectedHex === null) {
              expectedHex = gotHex;
              expectedBig = BigInt('0x' + gotHex);
            } else {
              assert.strictEqual(gotHex, expectedHex, `${comp.id}.${algo}.hashHex(${tag}) mismatch`);
            }
          }
          if (api.hashInt) {
            const gotBig = toBig(api.hashInt.fn(sample));
            if (expectedBig === null) {
              expectedBig = gotBig;
            } else {
              assert.strictEqual(gotBig, expectedBig, `${comp.id}.${algo}.hashInt(${tag}) mismatch`);
            }
          }
          // Cross-check one-shot against split-chunk streaming for <= 64 KB so a broken
          // size-specific fast path is caught even without a second competitor loaded.
          if (idx === 0 && size > 0 && size <= 65536 && api.createStreaming) {
            const h = api.createStreaming();
            const mid = size >>> 1;
            h.reset();
            h.update(sample.subarray(0, mid));
            h.update(sample.subarray(mid));
            if (h.digestBuffer && expectedHex !== null) {
              assert.strictEqual(
                h.digestBuffer().toString('hex'),
                expectedHex,
                `${comp.id}.${algo} streaming split(${tag}) != one-shot`
              );
            }
          }
        }
      }
    }

    // 2. Every Suite 3 string & buffer workload sample.
    for (const [name, str] of workloadStrSamples) {
      const utf8Buf = Buffer.from(str, 'utf8');
      let expectedHex = null;
      let expectedBig = null;
      for (const comp of impls) {
        const api = comp.algorithms[algo];
        if (api.hashBuffer) {
          const bufHex = api.hashBuffer.fn(utf8Buf).toString('hex');
          if (expectedHex === null) {
            expectedHex = bufHex;
            expectedBig = BigInt('0x' + bufHex);
          } else {
            assert.strictEqual(bufHex, expectedHex, `${comp.id}.${algo}.hashBuffer(${name}) mismatch`);
          }
        }
        if (api.hashStringBuffer) {
          const strHex = api.hashStringBuffer.fn(str).toString('hex');
          assert.strictEqual(strHex, expectedHex, `${comp.id}.${algo}.hashStringBuffer(${name}) mismatch`);
        }
        if (api.hashStringInt) {
          assert.strictEqual(
            toBig(api.hashStringInt.fn(str)),
            expectedBig,
            `${comp.id}.${algo}.hashStringInt(${name}) mismatch`
          );
        }
      }
    }

    // 3. Streaming (multi-chunk 64 KB + irregular sizes + reset reuse + clone) & async streams.
    let expectedFourHex = null;
    let expectedMixedHex = null;
    for (const comp of impls) {
      const api = comp.algorithms[algo];
      if (api.hashBuffer) {
        const hexFour = api.hashBuffer.fn(fourJoined).toString('hex');
        if (expectedFourHex === null) expectedFourHex = hexFour;
        else assert.strictEqual(hexFour, expectedFourHex, `${comp.id}.${algo}.hashBuffer(fourJoined) mismatch`);

        const hexMixed = api.hashBuffer.fn(mixedJoined).toString('hex');
        if (expectedMixedHex === null) expectedMixedHex = hexMixed;
        else assert.strictEqual(hexMixed, expectedMixedHex, `${comp.id}.${algo}.hashBuffer(mixedJoined) mismatch`);
      }
    }

    for (const comp of impls) {
      const api = comp.algorithms[algo];
      if (api.createStreaming) {
        const h = api.createStreaming();
        h.reset();
        for (const ch of fourChunks) h.update(ch);
        if (h.digestBuffer) {
          assert.strictEqual(h.digestBuffer().toString('hex'), expectedFourHex, `${comp.id}.${algo} streaming(4x16KB) mismatch`);
        }
        if (h.digestInt) {
          assert.strictEqual(toBig(h.digestInt()), BigInt('0x' + expectedFourHex), `${comp.id}.${algo} streaming digestInt mismatch`);
        }
        // Reset reuse with irregular chunk sizes.
        h.reset();
        for (const ch of mixedChunks) h.update(ch);
        if (h.digestBuffer) {
          assert.strictEqual(h.digestBuffer().toString('hex'), expectedMixedHex, `${comp.id}.${algo} streaming(reset+mixed) mismatch`);
        }
        if (typeof h.clone === 'function') {
          h.reset();
          h.update(mixedChunks[0]);
          const cloned = h.clone();
          for (let i = 1; i < mixedChunks.length; i++) {
            h.update(mixedChunks[i]);
            cloned.update(mixedChunks[i]);
          }
          const clonedDigest = typeof cloned.digestBuffer === 'function' ? cloned.digestBuffer() : cloned.digest();
          assert.strictEqual(
            clonedDigest.toString('hex'),
            expectedMixedHex,
            `${comp.id}.${algo} streaming clone() mismatch`
          );
        }
      }

      if (api.hashStreamBuffer) {
        const got = await api.hashStreamBuffer.fn(Readable.from(fourChunks));
        assert.strictEqual(got.toString('hex'), expectedFourHex, `${comp.id}.${algo} hashStreamBuffer mismatch`);
      }
      if (api.hashStreamInt) {
        const got = await api.hashStreamInt.fn(Readable.from(fourChunks));
        assert.strictEqual(toBig(got), BigInt('0x' + expectedFourHex), `${comp.id}.${algo} hashStreamInt mismatch`);
      }
    }

    // 4. Binary input views (every view in supportedViews must match Buffer at 64 B and 64 KB).
    for (const comp of impls) {
      const api = comp.algorithms[algo];
      if (!api.hashInt || !api.supportedViews) continue;
      for (const [size, views] of viewSamplesBySize) {
        const expectedBig = toBig(api.hashInt.fn(views.Buffer));
        for (const viewName of api.supportedViews) {
          assert.strictEqual(
            toBig(api.hashInt.fn(views[viewName])),
            expectedBig,
            `${comp.id}.${algo}.hashInt(${viewName} ${sizeLabel(size)}) mismatch`
          );
        }
      }
    }

    // 5. Seeded & secret facades (both <= 240 B and > 240 B paths).
    const seedVal = algo === 'xxh32' ? 42 : 42n;
    const seedBuf = algo === 'xxh32' ? seed4 : seed8;
    for (const size of [64, 65536]) {
      const sample = corpus.oneshotRings.get(size)[0];
      let expectedSeededHex = null;
      for (const comp of impls) {
        const api = comp.algorithms[algo];
        if (api.createStreaming) {
          const hs = api.createStreaming(seedBuf);
          hs.update(sample);
          if (hs.digestBuffer) {
            const hex = hs.digestBuffer().toString('hex');
            if (expectedSeededHex === null) expectedSeededHex = hex;
            else assert.strictEqual(hex, expectedSeededHex, `${comp.id}.${algo} seeded stream(${sizeLabel(size)}) mismatch`);
          }
        }
      }
      for (const comp of impls) {
        const api = comp.algorithms[algo];
        if (api.withSeed && expectedSeededHex !== null) {
          const bound = api.withSeed(seedVal);
          assert.strictEqual(bound.hash(sample).toString('hex'), expectedSeededHex, `${comp.id}.${algo}.withSeed.hash(${sizeLabel(size)}) mismatch`);
          assert.strictEqual(toBig(bound.hashInt(sample)), BigInt('0x' + expectedSeededHex), `${comp.id}.${algo}.withSeed.hashInt(${sizeLabel(size)}) mismatch`);
          assert.strictEqual(bound.hashHex(sample), expectedSeededHex, `${comp.id}.${algo}.withSeed.hashHex(${sizeLabel(size)}) mismatch`);
        }
        if (api.withSecret) {
          const bound = api.withSecret(secret192);
          const hex = bound.hash(sample).toString('hex');
          assert.strictEqual(toBig(bound.hashInt(sample)), BigInt('0x' + hex), `${comp.id}.${algo}.withSecret(${sizeLabel(size)}) int/buf mismatch`);
        }
        if (api.withSecretAndSeed) {
          const bound = api.withSecretAndSeed(secret192, 42n);
          const hex = bound.hash(sample).toString('hex');
          assert.strictEqual(toBig(bound.hashInt(sample)), BigInt('0x' + hex), `${comp.id}.${algo}.withSecretAndSeed(${sizeLabel(size)}) int/buf mismatch`);
        }
      }
    }
  }

  // Verify CRC32 competitors against IEEE CRC-32 check value plus timed sizes, views, and strings.
  for (const comp of competitors) {
    const api = comp.algorithms.crc32;
    if (!api) continue;
    const checkBuf = Buffer.from('123456789');
    if (api.hashInt) {
      assert.strictEqual(api.hashInt.fn(checkBuf), 0xcbf43926, `${comp.id}.crc32 check vector mismatch`);
      assert.strictEqual(api.hashInt.fn(Buffer.alloc(0)), 0, `${comp.id}.crc32 empty vector mismatch`);
      for (const size of ONESHOT_SIZES) {
        const sample = corpus.oneshotRings.get(size)[0];
        const expected = zlib.crc32(sample);
        assert.strictEqual(api.hashInt.fn(sample), expected, `${comp.id}.crc32(${sizeLabel(size)}) mismatch`);
      }
      if (api.supportedViews) {
        for (const [size, views] of viewSamplesBySize) {
          const expected = api.hashInt.fn(views.Buffer);
          for (const viewName of api.supportedViews) {
            assert.strictEqual(
              api.hashInt.fn(views[viewName]),
              expected,
              `${comp.id}.crc32(${viewName} ${sizeLabel(size)}) mismatch`
            );
          }
        }
      }
    }
    if (api.hashStringInt && api.hashInt) {
      assert.strictEqual(api.hashStringInt.fn('123456789'), 0xcbf43926, `${comp.id}.crc32 string check mismatch`);
      for (const [name, str] of workloadStrSamples) {
        assert.strictEqual(
          api.hashStringInt.fn(str),
          api.hashInt.fn(Buffer.from(str, 'utf8')),
          `${comp.id}.crc32.hashStringInt(${name}) mismatch`
        );
      }
    }
    if (api.createStreaming) {
      const h = api.createStreaming();
      h.reset();
      h.update(Buffer.from('1234'));
      h.update(Buffer.from('56789'));
      assert.strictEqual(h.digestInt(), 0xcbf43926, `${comp.id}.crc32 streaming check mismatch`);
      h.reset();
      for (const ch of fourChunks) h.update(ch);
      assert.strictEqual(h.digestInt(), zlib.crc32(fourJoined), `${comp.id}.crc32 streaming(4x16KB) mismatch`);
    }
    if (api.hashStreamInt) {
      const got = await api.hashStreamInt.fn(Readable.from([Buffer.from('1234'), Buffer.from('56789')]));
      assert.strictEqual(got, 0xcbf43926, `${comp.id}.crc32 async stream check mismatch`);
    }
  }
}

// ── Statistics helpers ──
function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function percentile(sorted, p) {
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function summarizeNs(nsList, bytesPerOp, iters) {
  const sorted = nsList.slice().sort((a, b) => a - b);
  const med = percentile(sorted, 0.5);
  const p25 = percentile(sorted, 0.25);
  const p75 = percentile(sorted, 0.75);
  const iqr = p75 - p25;
  const iqrPct = med > 0 ? (iqr / med) * 100 : 0;
  const absDevs = sorted.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
  const mad = percentile(absDevs, 0.5);
  const madPct = med > 0 ? (mad / med) * 100 : 0;

  const out = {
    bytes: round3(bytesPerOp),
    iters,
    median_ns: round3(med),
    p25_ns: round3(p25),
    p75_ns: round3(p75),
    iqr_pct: round3(iqrPct),
    mad_pct: round3(madPct),
    min_ns: round3(sorted[0]),
    max_ns: round3(sorted[sorted.length - 1]),
    noisy: iqrPct > NOISY_IQR_PCT
  };

  if (bytesPerOp > 0) {
    const toGbps = (ns) => round3((bytesPerOp / (1 << 30)) / (ns / 1e9));
    out.median_gbps = toGbps(med);
    out.p25_gbps = toGbps(p75);
    out.p75_gbps = toGbps(p25);
    out.min_gbps = toGbps(sorted[sorted.length - 1]);
    out.max_gbps = toGbps(sorted[0]);
  }
  return out;
}

function sizeLabel(bytes) {
  if (bytes >= 1 << 20) return (bytes >> 20) + 'MB';
  if (bytes >= 1 << 10) return (bytes >> 10) + 'KB';
  return bytes + 'B';
}

// ── Interleaved Round-Robin Timing Engine ──
function calibrate(fn) {
  let n = 1;
  for (;;) {
    const t0 = process.hrtime.bigint();
    gSink = (gSink ^ fn(n)) | 0;
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms >= CALIBRATE_MIN_MS) {
      return Math.max(1, Math.min(2e8, Math.round((n * TARGET_MS) / ms)));
    }
    n = ms < 0.2 ? n * 64 : Math.max(n + 1, Math.ceil((n * (CALIBRATE_MIN_MS * 1.5)) / ms));
    if (n >= 2e8) return 2e8;
  }
}

function runInterleavedGroup(groupTitle, entries) {
  if (entries.length === 0) return [];
  if (groupTitle) console.log(`\n${groupTitle}`);

  // 1. Calibrate each candidate independently.
  const itersList = entries.map((e) => calibrate(e.fn));

  // 2. Warmup rounds (interleaved).
  for (let w = 0; w < WARMUP; w++) {
    for (let k = 0; k < entries.length; k++) {
      gSink = (gSink ^ entries[k].fn(itersList[k])) | 0;
    }
  }

  // 3. Measured rounds (rotated start offset per round + GC barrier between competitors).
  const samples = entries.map(() => []);
  for (let r = 0; r < RUNS; r++) {
    for (let k = 0; k < entries.length; k++) {
      const idx = (k + r) % entries.length;
      if (HAS_GC) global.gc();
      const t0 = process.hrtime.bigint();
      gSink = (gSink ^ entries[idx].fn(itersList[idx])) | 0;
      const elapsedNs = Number(process.hrtime.bigint() - t0);
      samples[idx].push(elapsedNs / itersList[idx]);
    }
  }

  // 4. Summarize & print.
  const out = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const stats = summarizeNs(samples[i], e.bytes, itersList[i]);
    const flag = stats.noisy ? ' [noisy]' : '';
    const metric = e.bytes > 0
      ? `${stats.median_ns.toFixed(1)} ns ±${stats.iqr_pct.toFixed(1)}% (${stats.median_gbps.toFixed(2)} GB/s)${flag}`
      : `${stats.median_ns.toFixed(1)} ns ±${stats.iqr_pct.toFixed(1)}%${flag}`;
    console.log(`  ${e.label.padEnd(44)} ${metric}`);
    out.push({
      suite: e.suite,
      scenario: e.scenario,
      competitor: e.competitor,
      algorithm: e.algorithm,
      contract: e.contract,
      emulated: Boolean(e.emulated),
      label: e.label,
      ...(e.extra || {}),
      ...stats
    });
  }
  return out;
}

async function runAsyncInterleavedGroup(groupTitle, entries) {
  if (entries.length === 0) return [];
  if (groupTitle) console.log(`\n${groupTitle}`);

  for (let w = 0; w < WARMUP; w++) {
    for (let k = 0; k < entries.length; k++) {
      const res = await entries[k].fn();
      gSink = (gSink ^ sinkValue(res, entries[k].sinkKind)) | 0;
    }
  }

  const samples = entries.map(() => []);
  for (let r = 0; r < RUNS; r++) {
    for (let k = 0; k < entries.length; k++) {
      const idx = (k + r) % entries.length;
      if (HAS_GC) global.gc();
      const t0 = process.hrtime.bigint();
      const res = await entries[idx].fn();
      const elapsedNs = Number(process.hrtime.bigint() - t0);
      gSink = (gSink ^ sinkValue(res, entries[idx].sinkKind)) | 0;
      samples[idx].push(elapsedNs);
    }
  }

  const out = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const stats = summarizeNs(samples[i], e.bytes, 1);
    const flag = stats.noisy ? ' [noisy]' : '';
    console.log(
      `  ${e.label.padEnd(44)} ${(stats.median_ns / 1e6).toFixed(2)} ms ±${stats.iqr_pct.toFixed(1)}% (${stats.median_gbps.toFixed(2)} GB/s)${flag}`
    );
    out.push({
      suite: e.suite,
      scenario: e.scenario,
      competitor: e.competitor,
      algorithm: e.algorithm,
      contract: e.contract,
      emulated: Boolean(e.emulated),
      label: e.label,
      ...(e.extra || {}),
      ...stats
    });
  }
  return out;
}

// ── Identical non-allocating anti-DCE loop builders per return contract ──
function sinkValue(val, sinkKind) {
  if (sinkKind === 'buffer') return val[0] | 0;
  if (sinkKind === 'u32') return val | 0;
  if (sinkKind === 'bigint') return val === 0n ? 1 : 0;
  if (sinkKind === 'string') return val.charCodeAt(0) | 0;
  return 0;
}

function makeRingLoop(ring, fn, sinkKind) {
  const mask = ring.length - 1;
  if (sinkKind === 'buffer') {
    return (n) => {
      let acc = 0;
      for (let i = 0; i < n; i++) {
        const res = fn(ring[i & mask]);
        acc = (acc ^ res[0]) | 0;
      }
      return acc;
    };
  }
  if (sinkKind === 'u32') {
    return (n) => {
      let acc = 0;
      for (let i = 0; i < n; i++) {
        acc = (acc ^ fn(ring[i & mask])) | 0;
      }
      return acc;
    };
  }
  if (sinkKind === 'bigint') {
    return (n) => {
      let acc = 0;
      for (let i = 0; i < n; i++) {
        if (fn(ring[i & mask]) === 0n) acc = (acc + 1) | 0;
      }
      return acc;
    };
  }
  if (sinkKind === 'string') {
    return (n) => {
      let acc = 0;
      for (let i = 0; i < n; i++) {
        acc = (acc ^ fn(ring[i & mask]).charCodeAt(0)) | 0;
      }
      return acc;
    };
  }
  throw new Error(`Unknown sinkKind: ${sinkKind}`);
}

function intSinkKind(intKind) {
  return intKind === 'u32' ? 'u32' : 'bigint';
}

// ── Suite 1: Neutral One-Shot Binary Sweep (0 B -> 16 MB, all 4 algorithms + competitors) ──
function runSuite1Oneshot(competitors, corpus) {
  console.log('\n══ Suite 1: One-Shot Binary Sweep (Distinct Rings, 0 B → 16 MB) ══');
  const results = [];

  for (const size of ONESHOT_SIZES) {
    const ring = corpus.oneshotRings.get(size);
    const lbl = sizeLabel(size);

    // 1a. Buffer output contract (strictly Buffer -> Buffer across all 4 algorithms)
    const bufEntries = [];
    for (const algo of ALGORITHMS) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api || !api.hashBuffer) continue;
        bufEntries.push({
          suite: 'oneshot',
          scenario: `oneshot_buf_${lbl}`,
          competitor: comp.id,
          algorithm: algo,
          contract: 'buffer',
          emulated: api.hashBuffer.emulated,
          label: `${comp.id}.${ALGO_DISPLAY[algo]}.hash(${lbl})`,
          bytes: size,
          extra: { size_bytes: size },
          fn: makeRingLoop(ring, api.hashBuffer.fn, 'buffer')
        });
      }
    }
    results.push(...runInterleavedGroup(`One-shot Buffer contract (${lbl}, ring=${ring.length}):`, bufEntries));

    // 1b. Integer output contract (all 4 algorithms + zlib.crc32)
    const intEntries = [];
    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api || !api.hashInt) continue;
        intEntries.push({
          suite: 'oneshot',
          scenario: `oneshot_int_${lbl}`,
          competitor: comp.id,
          algorithm: algo,
          contract: 'int',
          emulated: api.hashInt.emulated,
          label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashInt(${lbl})`,
          bytes: size,
          extra: { size_bytes: size, int_kind: api.intKind },
          fn: makeRingLoop(ring, api.hashInt.fn, intSinkKind(api.intKind))
        });
      }
    }
    results.push(...runInterleavedGroup(`One-shot Integer contract (${lbl}, ring=${ring.length}):`, intEntries));

    // 1c. Hex string output contract at representative sizes
    if (ONESHOT_HEX_SIZES.includes(size)) {
      const hexEntries = [];
      for (const algo of [...ALGORITHMS, 'crc32']) {
        for (const comp of competitors) {
          const api = comp.algorithms[algo];
          if (!api || !api.hashHex) continue;
          hexEntries.push({
            suite: 'oneshot',
            scenario: `oneshot_hex_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'hex',
            emulated: api.hashHex.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashHex(${lbl})${api.hashHex.emulated ? ' [emul]' : ''}`,
            bytes: size,
            extra: { size_bytes: size },
            fn: makeRingLoop(ring, api.hashHex.fn, 'string')
          });
        }
      }
      results.push(...runInterleavedGroup(`One-shot Hex contract (${lbl}):`, hexEntries));
    }
  }

  return results;
}

// ── Suite 2: Distinct-Data 32 MB Streaming Sweep (4 KB -> 1 MB chunks, all 4 algorithms + competitors) ──
function runSuite2Streaming(competitors, corpus) {
  console.log('\n══ Suite 2: Distinct-Data 32 MB Streaming Sweep (Zero L1 Replay) ══');
  const results = [];

  for (const chunkSize of STREAMING_CHUNK_SIZES) {
    const chunks = corpus.streamingSlabs.get(chunkSize);
    const lbl = sizeLabel(chunkSize);
    const entries = [];

    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api || !api.createStreaming) continue;
        const h = api.createStreaming();
        const isBuf = typeof h.digestBuffer === 'function';
        const contract = isBuf ? 'stream_buffer' : 'stream_int';
        const fn = isBuf
          ? (n) => {
              let acc = 0;
              for (let i = 0; i < n; i++) {
                h.reset();
                for (let c = 0; c < chunks.length; c++) h.update(chunks[c]);
                acc = (acc ^ h.digestBuffer()[0]) | 0;
              }
              return acc;
            }
          : (n) => {
              let acc = 0;
              for (let i = 0; i < n; i++) {
                h.reset();
                for (let c = 0; c < chunks.length; c++) h.update(chunks[c]);
                acc = (acc ^ (h.digestInt() | 0)) | 0;
              }
              return acc;
            };
        entries.push({
          suite: 'streaming',
          scenario: `stream_32mb_${lbl}`,
          competitor: comp.id,
          algorithm: algo,
          contract,
          emulated: false,
          label: `${comp.id}.${ALGO_DISPLAY[algo]} (32MB @ ${lbl} x ${chunks.length})`,
          bytes: SLAB_BYTES,
          extra: { chunk_bytes: chunkSize, chunk_count: chunks.length },
          fn
        });
      }
    }

    results.push(...runInterleavedGroup(`Streaming 32 MB distinct chunks (${lbl} × ${chunks.length}):`, entries));
  }

  return results;
}

// ── Suite 3: Real-World Mixed Workloads (Keys, JSON, Multilingual UTF-8, ConsString, Documents) ──
function runSuite3Workloads(competitors, corpus) {
  console.log('\n══ Suite 3: Real-World Mixed Workloads (Full Hash Family) ══');
  const results = [];

  function runCorpusWorkload(scenario, title, ring, avgBytes, mode) {
    // mode: 'buf' -> hashBuffer + hashInt; 'str' -> hashStringBuffer + hashStringInt
    const bufEntries = [];
    const intEntries = [];
    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api) continue;
        const bufCap = mode === 'buf' ? api.hashBuffer : api.hashStringBuffer;
        const intCap = mode === 'buf' ? api.hashInt : api.hashStringInt;
        if (bufCap) {
          bufEntries.push({
            suite: 'workloads',
            scenario: `${scenario}_buf_out`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'buffer',
            emulated: bufCap.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hash(${scenario})${bufCap.emulated ? ' [emul]' : ''}`,
            bytes: avgBytes,
            extra: { workload: scenario, input_kind: mode },
            fn: makeRingLoop(ring, bufCap.fn, 'buffer')
          });
        }
        if (intCap) {
          intEntries.push({
            suite: 'workloads',
            scenario: `${scenario}_int_out`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: intCap.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashInt(${scenario})`,
            bytes: avgBytes,
            extra: { workload: scenario, input_kind: mode, int_kind: api.intKind },
            fn: makeRingLoop(ring, intCap.fn, intSinkKind(api.intKind))
          });
        }
      }
    }
    results.push(...runInterleavedGroup(`${title} — Buffer output:`, bufEntries));
    results.push(...runInterleavedGroup(`${title} — Integer output:`, intEntries));
  }

  // 3a. Mixed cache / routing keys (1,024 distinct mixed-length keys, mean ~52 B)
  runCorpusWorkload(
    'mixed_keys_buf',
    `Mixed Keys Buffer (1024 distinct, avg ${corpus.mixedKeyAvgBytes.toFixed(1)} B)`,
    corpus.mixedKeyBuffers,
    corpus.mixedKeyAvgBytes,
    'buf'
  );
  runCorpusWorkload(
    'mixed_keys_str',
    `Mixed Keys String (1024 distinct, avg ${corpus.mixedKeyAvgBytes.toFixed(1)} B)`,
    corpus.mixedKeyStrings,
    corpus.mixedKeyAvgBytes,
    'str'
  );

  // 3b. Structured JSON records (128 distinct payloads, mean ~1.1 KB)
  runCorpusWorkload(
    'json_records_buf',
    `Structured JSON Buffer (128 distinct, avg ${corpus.jsonAvgBytes.toFixed(0)} B)`,
    corpus.jsonBuffers,
    corpus.jsonAvgBytes,
    'buf'
  );
  runCorpusWorkload(
    'json_records_str',
    `Structured JSON String (128 distinct, avg ${corpus.jsonAvgBytes.toFixed(0)} B)`,
    corpus.jsonStrings,
    corpus.jsonAvgBytes,
    'str'
  );

  // 3c. Multilingual UTF-8 text (64 distinct ~1 KB strings)
  runCorpusWorkload(
    'utf8_multilingual_str',
    `Multilingual UTF-8 String (64 distinct, avg ${corpus.utf8MultiAvgBytes.toFixed(0)} B)`,
    corpus.utf8MultiStrings,
    corpus.utf8MultiAvgBytes,
    'str'
  );

  // 3d. Dynamic ConsString template interpolation
  {
    const sampleCons = `req:1024:user:512:tenant:32`;
    const avgBytes = Buffer.byteLength(sampleCons, 'utf8');
    const bufEntries = [];
    const intEntries = [];
    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api) continue;
        if (api.hashStringBuffer) {
          const fn = api.hashStringBuffer.fn;
          bufEntries.push({
            suite: 'workloads',
            scenario: 'cons_string_buf_out',
            competitor: comp.id,
            algorithm: algo,
            contract: 'buffer',
            emulated: api.hashStringBuffer.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hash(ConsString)${api.hashStringBuffer.emulated ? ' [emul]' : ''}`,
            bytes: avgBytes,
            extra: { workload: 'cons_string', input_kind: 'str' },
            fn: (n) => {
              let acc = 0;
              for (let i = 0; i < n; i++) {
                acc = (acc ^ fn(`req:${i}:user:${i & 1023}:tenant:${(i >>> 4) & 63}`)[0]) | 0;
              }
              return acc;
            }
          });
        }
        if (api.hashStringInt) {
          const fn = api.hashStringInt.fn;
          const sk = intSinkKind(api.intKind);
          intEntries.push({
            suite: 'workloads',
            scenario: 'cons_string_int_out',
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: api.hashStringInt.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashInt(ConsString)`,
            bytes: avgBytes,
            extra: { workload: 'cons_string', input_kind: 'str', int_kind: api.intKind },
            fn: sk === 'u32'
              ? (n) => {
                  let acc = 0;
                  for (let i = 0; i < n; i++) {
                    acc = (acc ^ fn(`req:${i}:user:${i & 1023}:tenant:${(i >>> 4) & 63}`)) | 0;
                  }
                  return acc;
                }
              : (n) => {
                  let acc = 0;
                  for (let i = 0; i < n; i++) {
                    if (fn(`req:${i}:user:${i & 1023}:tenant:${(i >>> 4) & 63}`) === 0n) acc = (acc + 1) | 0;
                  }
                  return acc;
                }
          });
        }
      }
    }
    results.push(...runInterleavedGroup('Dynamic ConsString Template — Buffer output:', bufEntries));
    results.push(...runInterleavedGroup('Dynamic ConsString Template — Integer output:', intEntries));
  }

  // 3e. Medium & Large UTF-8 documents (32 KB & 128 KB, distinct JSONL docs)
  for (const [scenario, title, ring, bytes] of [
    ['utf8_doc_32k_str', 'UTF-8 Document 32 KB (16 distinct)', corpus.doc32kStrings, 32768],
    ['utf8_doc_128k_str', 'UTF-8 Document 128 KB (8 distinct)', corpus.doc128kStrings, 131072]
  ]) {
    const entries = [];
    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api) continue;
        if (api.hashStringBuffer) {
          entries.push({
            suite: 'workloads',
            scenario,
            competitor: comp.id,
            algorithm: algo,
            contract: 'buffer',
            emulated: api.hashStringBuffer.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hash(${scenario})${api.hashStringBuffer.emulated ? ' [emul]' : ''}`,
            bytes,
            extra: { workload: scenario, input_kind: 'str' },
            fn: makeRingLoop(ring, api.hashStringBuffer.fn, 'buffer')
          });
        } else if (api.hashStringInt) {
          entries.push({
            suite: 'workloads',
            scenario,
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: api.hashStringInt.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashInt(${scenario})`,
            bytes,
            extra: { workload: scenario, input_kind: 'str', int_kind: api.intKind },
            fn: makeRingLoop(ring, api.hashStringInt.fn, intSinkKind(api.intKind))
          });
        }
      }
    }
    results.push(...runInterleavedGroup(`${title}:`, entries));
  }

  return results;
}

// ── Suite 4: Binary Views & Seed/Secret/Streaming Lifecycle (All 4 Algorithms) ──
function runSuite4ViewsAndLifecycle(competitors, corpus) {
  console.log('\n══ Suite 4: Binary Views & Seed/Secret/Lifecycle Overhead ══');
  const results = [];

  // 4a. Binary input views at 64 B and 64 KB across all 4 algorithms + zlib.crc32
  for (const size of [64, 65536]) {
    const lbl = sizeLabel(size);
    const srcRing = corpus.oneshotRings.get(size);
    const ringCount = Math.min(64, srcRing.length);
    const viewRings = {
      Buffer: new Array(ringCount),
      Uint8Array: new Array(ringCount),
      'Uint8Array(offset)': new Array(ringCount),
      Int32Array: new Array(ringCount),
      DataView: new Array(ringCount),
      ArrayBuffer: new Array(ringCount),
      SharedArrayBuffer: new Array(ringCount)
    };
    for (let i = 0; i < ringCount; i++) {
      const src = srcRing[i];
      const backing = new ArrayBuffer(size + 16);
      new Uint8Array(backing).set(src, 8);
      viewRings.Buffer[i] = src;
      viewRings.Uint8Array[i] = new Uint8Array(backing, 0, size);
      viewRings['Uint8Array(offset)'][i] = new Uint8Array(backing, 8, size);
      viewRings.Int32Array[i] = new Int32Array(backing, 8, size >> 2);
      viewRings.DataView[i] = new DataView(backing, 8, size);
      const ab = new ArrayBuffer(size);
      new Uint8Array(ab).set(src);
      viewRings.ArrayBuffer[i] = ab;
      const sab = new SharedArrayBuffer(size);
      new Uint8Array(sab).set(src);
      viewRings.SharedArrayBuffer[i] = sab;
    }

    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api || !api.hashInt || !api.supportedViews) continue;
        const entries = [];
        for (const viewName of api.supportedViews) {
          entries.push({
            suite: 'binary_views',
            scenario: `views_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: api.hashInt.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashInt(${viewName} ${lbl})`,
            bytes: size,
            extra: { size_bytes: size, view_type: viewName, int_kind: api.intKind },
            fn: makeRingLoop(viewRings[viewName], api.hashInt.fn, intSinkKind(api.intKind))
          });
        }
        results.push(...runInterleavedGroup(`Binary views ${comp.id}.${ALGO_DISPLAY[algo]} (${lbl}):`, entries));
      }
    }
  }

  // 4b. Seeded & secret facades (current + any competitor supporting withSeed/withSecret)
  const ring64 = corpus.oneshotRings.get(64);
  const ring64k = corpus.oneshotRings.get(65536);
  const secret192 = Buffer.alloc(192);
  createPrng(0x5ec5e7).fillBuffer(secret192);

  for (const [lbl, size, ring] of [['64B', 64, ring64], ['64KB', 65536, ring64k]]) {
    const entries = [];
    for (const algo of ALGORITHMS) {
      const seedVal = algo === 'xxh32' ? 42 : 42n;
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api || !api.withSeed) continue;
        const sk = intSinkKind(api.intKind);
        const boundSeed = api.withSeed(seedVal);
        entries.push({
          suite: 'lifecycle',
          scenario: `withSeed_${lbl}`,
          competitor: comp.id,
          algorithm: algo,
          contract: 'int',
          emulated: false,
          label: `${comp.id}.${ALGO_DISPLAY[algo]}.withSeed.hashInt(${lbl})`,
          bytes: size,
          extra: { size_bytes: size, op: 'withSeed_reused' },
          fn: makeRingLoop(ring, (b) => boundSeed.hashInt(b), sk)
        });
        if (size === 64) {
          const mask = ring.length - 1;
          entries.push({
            suite: 'lifecycle',
            scenario: `fresh_withSeed_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: false,
            label: `${comp.id}.fresh ${ALGO_DISPLAY[algo]}.withSeed.hashInt(${lbl})`,
            bytes: size,
            extra: { size_bytes: size, op: 'withSeed_fresh' },
            fn: sk === 'u32'
              ? (n) => {
                  let acc = 0;
                  for (let i = 0; i < n; i++) acc = (acc ^ api.withSeed(i & 0xffff).hashInt(ring[i & mask])) | 0;
                  return acc;
                }
              : (n) => {
                  let acc = 0;
                  for (let i = 0; i < n; i++) {
                    if (api.withSeed(i).hashInt(ring[i & mask]) === 0n) acc = (acc + 1) | 0;
                  }
                  return acc;
                }
          });
        }
        if (api.withSecret) {
          const boundSec = api.withSecret(secret192);
          entries.push({
            suite: 'lifecycle',
            scenario: `withSecret_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: false,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.withSecret.hashInt(${lbl})`,
            bytes: size,
            extra: { size_bytes: size, op: 'withSecret' },
            fn: makeRingLoop(ring, (b) => boundSec.hashInt(b), sk)
          });
        }
        if (api.withSecretAndSeed) {
          const boundSecSeed = api.withSecretAndSeed(secret192, 42n);
          entries.push({
            suite: 'lifecycle',
            scenario: `withSecretAndSeed_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'int',
            emulated: false,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.withSecretAndSeed.hashInt(${lbl})`,
            bytes: size,
            extra: { size_bytes: size, op: 'withSecretAndSeed' },
            fn: makeRingLoop(ring, (b) => boundSecSeed.hashInt(b), sk)
          });
        }
      }
    }
    results.push(...runInterleavedGroup(`Seed / Secret facades (${lbl}):`, entries));
  }

  // 4c. Streaming lifecycle (new vs reset() reuse vs clone() across all 4 algorithms & competitors)
  const seed4 = Buffer.from([0x01, 0x02, 0x03, 0x04]);
  const seed8 = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
  const mask64 = ring64.length - 1;

  for (const algo of ALGORITHMS) {
    const seedBuf = algo === 'xxh32' ? seed4 : seed8;
    const newEntries = [];
    const resetEntries = [];
    const extraEntries = [];

    for (const comp of competitors) {
      const api = comp.algorithms[algo];
      if (!api || !api.createStreaming) continue;

      newEntries.push({
        suite: 'lifecycle',
        scenario: `stream_new_${algo}`,
        competitor: comp.id,
        algorithm: algo,
        contract: 'buffer',
        emulated: false,
        label: `${comp.id}.new ${ALGO_DISPLAY[algo]}(seed).update(64B).digest()`,
        bytes: 64,
        extra: { size_bytes: 64, op: 'stream_new_digest' },
        fn: (n) => {
          let acc = 0;
          for (let i = 0; i < n; i++) {
            const h = api.createStreaming(seedBuf);
            h.update(ring64[i & mask64]);
            acc = (acc ^ h.digestBuffer()[0]) | 0;
          }
          return acc;
        }
      });

      const reused = api.createStreaming(seedBuf);
      resetEntries.push({
        suite: 'lifecycle',
        scenario: `stream_reset_${algo}`,
        competitor: comp.id,
        algorithm: algo,
        contract: 'buffer',
        emulated: false,
        label: `${comp.id}.${ALGO_DISPLAY[algo]}.reset().update(64B).digest()`,
        bytes: 64,
        extra: { size_bytes: 64, op: 'stream_reset_digest' },
        fn: (n) => {
          let acc = 0;
          for (let i = 0; i < n; i++) {
            reused.reset();
            reused.update(ring64[i & mask64]);
            acc = (acc ^ reused.digestBuffer()[0]) | 0;
          }
          return acc;
        }
      });

      if (typeof reused.digestInt === 'function') {
        const sk = intSinkKind(api.intKind);
        extraEntries.push({
          suite: 'lifecycle',
          scenario: `stream_reset_int_${algo}`,
          competitor: comp.id,
          algorithm: algo,
          contract: 'int',
          emulated: false,
          label: `${comp.id}.${ALGO_DISPLAY[algo]}.reset().update(64B).digestInt()`,
          bytes: 64,
          extra: { size_bytes: 64, op: 'stream_reset_digestInt' },
          fn: sk === 'u32'
            ? (n) => {
                let acc = 0;
                for (let i = 0; i < n; i++) {
                  reused.reset();
                  reused.update(ring64[i & mask64]);
                  acc = (acc ^ reused.digestInt()) | 0;
                }
                return acc;
              }
            : (n) => {
                let acc = 0;
                for (let i = 0; i < n; i++) {
                  reused.reset();
                  reused.update(ring64[i & mask64]);
                  if (reused.digestInt() === 0n) acc = (acc + 1) | 0;
                }
                return acc;
              }
        });
      }

      if (typeof reused.clone === 'function') {
        const cloneSrc = api.createStreaming(seedBuf);
        cloneSrc.update(ring64[0]);
        extraEntries.push({
          suite: 'lifecycle',
          scenario: `stream_clone_${algo}`,
          competitor: comp.id,
          algorithm: algo,
          contract: 'lifecycle',
          emulated: false,
          label: `${comp.id}.${ALGO_DISPLAY[algo]}.clone()`,
          bytes: 0,
          extra: { size_bytes: 0, op: 'stream_clone' },
          fn: (n) => {
            let last = null;
            for (let i = 0; i < n; i++) last = cloneSrc.clone();
            return last ? last.byteLength : 0;
          }
        });
      }
    }

    results.push(...runInterleavedGroup(`Lifecycle new() ${ALGO_DISPLAY[algo]} (64 B):`, newEntries));
    results.push(...runInterleavedGroup(`Lifecycle reset() ${ALGO_DISPLAY[algo]} (64 B):`, resetEntries));
    results.push(...runInterleavedGroup(`Lifecycle digestInt/clone ${ALGO_DISPLAY[algo]}:`, extraEntries));
  }

  return results;
}

// ── Suite 5: Async Stream Consumption (16 MB of Distinct Chunks via Node Readable) ──
async function runSuite5AsyncStreams(competitors, corpus) {
  console.log('\n══ Suite 5: Async Stream Throughput (16 MB Distinct Chunks, Full Hash Family) ══');
  const results = [];

  for (const chunkSize of [16384, 65536]) {
    const chunks = corpus.asyncChunks[chunkSize];
    const lbl = `${sizeLabel(chunkSize)}x${chunks.length}`;
    const bufEntries = [];
    const intEntries = [];

    for (const algo of [...ALGORITHMS, 'crc32']) {
      for (const comp of competitors) {
        const api = comp.algorithms[algo];
        if (!api) continue;
        if (api.hashStreamBuffer) {
          bufEntries.push({
            suite: 'stream_async',
            scenario: `async_stream_buf_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'stream_buffer',
            emulated: api.hashStreamBuffer.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashStream(${lbl})${api.hashStreamBuffer.emulated ? ' [emul]' : ''}`,
            bytes: ASYNC_STREAM_BYTES,
            sinkKind: 'buffer',
            extra: { chunk_bytes: chunkSize, chunk_count: chunks.length },
            fn: () => api.hashStreamBuffer.fn(Readable.from(chunks))
          });
        }
        if (api.hashStreamInt) {
          intEntries.push({
            suite: 'stream_async',
            scenario: `async_stream_int_${lbl}`,
            competitor: comp.id,
            algorithm: algo,
            contract: 'stream_int',
            emulated: api.hashStreamInt.emulated,
            label: `${comp.id}.${ALGO_DISPLAY[algo]}.hashStreamInt(${lbl})${api.hashStreamInt.emulated ? ' [emul]' : ''}`,
            bytes: ASYNC_STREAM_BYTES,
            sinkKind: intSinkKind(api.intKind),
            extra: { chunk_bytes: chunkSize, chunk_count: chunks.length },
            fn: () => api.hashStreamInt.fn(Readable.from(chunks))
          });
        }
      }
    }

    results.push(...(await runAsyncInterleavedGroup(`Async Readable Buffer contract (${lbl}):`, bufEntries)));
    results.push(...(await runAsyncInterleavedGroup(`Async Readable Integer contract (${lbl}):`, intEntries)));
  }

  return results;
}

// ── Metadata ──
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

const ARM_PART_NAMES = {
  '0x41:0xd03': 'ARM Cortex-A53',
  '0x41:0xd07': 'ARM Cortex-A57',
  '0x41:0xd08': 'ARM Cortex-A72',
  '0x41:0xd09': 'ARM Cortex-A73',
  '0x41:0xd0a': 'ARM Cortex-A75',
  '0x41:0xd0b': 'ARM Cortex-A76',
  '0x41:0xd0c': 'ARM Neoverse-N1',
  '0x41:0xd40': 'ARM Neoverse-V1',
  '0x41:0xd49': 'ARM Neoverse-N2',
  '0x41:0xd4f': 'ARM Neoverse-V2',
  '0xc0:0xac3': 'Ampere-1',
  '0xc0:0xac4': 'Ampere-1A'
};

function parseLinuxCpuInfo(text) {
  const modelMatch = text.match(/^\s*model name\s*:\s*(.+)$/m);
  if (modelMatch && modelMatch[1].trim() && modelMatch[1].trim().toLowerCase() !== 'unknown') {
    return modelMatch[1].trim();
  }
  const hwMatch = text.match(/^\s*Hardware\s*:\s*(.+)$/m);
  if (hwMatch && hwMatch[1].trim()) {
    return hwMatch[1].trim();
  }
  const implMatch = text.match(/^\s*CPU implementer\s*:\s*(0x[0-9a-fA-F]+)/m);
  const partMatch = text.match(/^\s*CPU part\s*:\s*(0x[0-9a-fA-F]+)/m);
  if (implMatch && partMatch) {
    const impl = implMatch[1].toLowerCase();
    const part = partMatch[1].toLowerCase();
    return ARM_PART_NAMES[`${impl}:${part}`] || `ARM64 (${impl}:${part})`;
  }
  return null;
}

function detectCpuModel(cpus) {
  const raw = cpus && cpus.length > 0 && cpus[0].model ? cpus[0].model.trim() : '';
  if (raw && raw.toLowerCase() !== 'unknown') return raw;
  if (process.platform === 'linux') {
    try {
      const parsed = parseLinuxCpuInfo(fs.readFileSync('/proc/cpuinfo', 'utf8'));
      if (parsed) return parsed;
    } catch (_) {
      // Ignore missing /proc/cpuinfo in restricted environments.
    }
  }
  return 'unknown';
}

function collectMetadata(competitors) {
  const cpus = os.cpus();
  const libc = detectLibc();
  const defaultPlatform = libc
    ? `${os.platform()}-${os.arch()}-${libc}`
    : `${os.platform()}-${os.arch()}`;
  const baseComp = competitors.find((c) => c.id === 'baseline');
  return {
    schemaVersion: 2,
    platform: process.env.BENCHMARK_PLATFORM || defaultPlatform,
    os: os.platform(),
    osVersion: os.version(),
    arch: os.arch(),
    libc,
    cpuModel: detectCpuModel(cpus),
    cpuCount: cpus.length,
    totalMemMB: Math.round(os.totalmem() / (1024 * 1024)),
    nodeVersion: process.version,
    nodeMajor: Number(process.version.replace(/^v/, '').split('.')[0]),
    v8Version: process.versions.v8,
    compiler: process.env.BENCHMARK_COMPILER || 'unknown',
    xxhashVersion: '0.8.4',
    baselineVersion: baseComp ? baseComp.version : null,
    hasZlibCrc32: HAS_ZLIB_CRC32,
    hasGcBarriers: HAS_GC,
    competitors: competitors.map(({ id, label, version }) => ({ id, label, version })),
    targetMs: TARGET_MS,
    warmupRuns: WARMUP,
    measuredRuns: RUNS,
    noisyIqrPct: NOISY_IQR_PCT,
    streamingSlabBytes: SLAB_BYTES,
    headlineStreamChunk: HEADLINE_STREAM_CHUNK,
    timestamp: new Date().toISOString()
  };
}

async function main() {
  const competitors = createCompetitors();
  const metadata = collectMetadata(competitors);

  console.log('=== xxhash-addon Exhaustive Anti-Benchmaxxing Benchmark ===');
  console.log(`Platform: ${metadata.platform} | CPU: ${metadata.cpuModel}`);
  console.log(`Node: ${metadata.nodeVersion} (V8 ${metadata.v8Version}) | Compiler: ${metadata.compiler}`);
  console.log(`Competitors: ${competitors.map((c) => `${c.id}(${c.label})`).join(', ')}`);
  console.log(`Config: ~${TARGET_MS}ms/run | ${WARMUP} warmup + ${RUNS} interleaved rounds | GC barriers=${HAS_GC}`);

  const corpus = buildCorpus();
  console.log('Verifying competitor digest correctness before timing...');
  await verifyCompetitors(competitors, corpus);
  console.log('All competitor correctness checks PASSED.');

  const entries = [
    ...runSuite1Oneshot(competitors, corpus),
    ...runSuite2Streaming(competitors, corpus),
    ...runSuite3Workloads(competitors, corpus),
    ...runSuite4ViewsAndLifecycle(competitors, corpus),
    ...(await runSuite5AsyncStreams(competitors, corpus))
  ];

  const output = { metadata, entries };
  if (gSink === 0x7fffffff) console.log(gSink);

  if (process.env.BENCHMARK_OUTPUT) {
    fs.writeFileSync(process.env.BENCHMARK_OUTPUT, JSON.stringify(output, null, 2), 'utf8');
    console.log(`\nJSON written to ${process.env.BENCHMARK_OUTPUT} (${entries.length} benchmark entries)`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  ONESHOT_SIZES,
  createCompetitors,
  buildCorpus,
  verifyCompetitors,
  parseLinuxCpuInfo,
  detectCpuModel
};
