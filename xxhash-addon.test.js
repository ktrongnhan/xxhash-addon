'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const vm = require('node:vm');
const { Worker } = require('node:worker_threads');

const ENTRY = process.env.XXHASH_ADDON_ENTRY || './index.cjs';
const { xxh32, xxh64, xxh3, xxh128 } = require(ENTRY);

// Upstream xxHash sanity buffer (2243 bytes, exact bytes from xxHash test suite)
const sanityBuffer = (() => {
  const buf = Buffer.alloc(2243);
  let byteGen = 2654435761n;
  const PRIME64 = 11400714785074694797n;
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Number((byteGen >> 56n) & 0xffn);
    byteGen = (byteGen * PRIME64) & 0xffffffffffffffffn;
  }
  assert.equal(buf[0], 0x00);
  assert.equal(buf[1], 0x52);
  assert.equal(buf[2], 0x92);
  assert.equal(buf[buf.length - 1], 0x4d);
  return buf;
})();

const XXH3_SECRET_SIZE_MIN = 136;
const secret = sanityBuffer.subarray(7, 7 + XXH3_SECRET_SIZE_MIN + 11);
const SEED32 = 2654435761;
const BIG_SEED64 = 11400714785074694797n; // 0x9e3779b185ebca8dn

const ALL_ALGOS = [xxh32, xxh64, xxh3, xxh128];

function checkAllRepresentations(hf, input, expectedHexLower) {
  const hex = hf.hashHex(input);
  assert.equal(hex, expectedHexLower);
  assert.equal(hex.length, hf.byteLength * 2);

  const intVal = hf.hash(input);
  if (hf.name === 'xxh32') {
    assert.equal(typeof intVal, 'number');
    assert.equal(intVal, Number.parseInt(expectedHexLower, 16));
  } else {
    assert.equal(typeof intVal, 'bigint');
    assert.equal(intVal, BigInt('0x' + expectedHexLower));
  }

  const bytes = hf.hashBytes(input);
  assert.ok(Buffer.isBuffer(bytes));
  assert.equal(bytes.length, hf.byteLength);
  assert.equal(bytes.toString('hex'), expectedHexLower);

  const slab = Buffer.alloc(hf.byteLength + 19, 0xaa);
  const ret = hf.hashInto(input, slab, 7);
  assert.equal(ret, slab);
  assert.equal(slab.subarray(7, 7 + hf.byteLength).toString('hex'), expectedHexLower);
  assert.equal(slab[6], 0xaa);
  assert.equal(slab[7 + hf.byteLength], 0xaa);

  // Also test on-heap small Uint8Array output (<= 64B, exercises V8 backing materialization)
  const smallU8 = new Uint8Array(hf.byteLength);
  assert.equal(hf.hashInto(input, smallU8), smallU8);
  assert.equal(Buffer.from(smallU8).toString('hex'), expectedHexLower);

  const hasher = hf.createHasher();
  assert.equal(hasher.update(input), hasher);
  assert.equal(hasher.digest(), intVal);
  assert.equal(hasher.digestHex(), expectedHexLower);
  assert.deepEqual(hasher.digestBytes(), bytes);
  const slab2 = new Uint8Array(hf.byteLength + 5);
  assert.equal(hasher.digestInto(slab2, 3), slab2);
  assert.equal(Buffer.from(slab2.subarray(3, 3 + hf.byteLength)).toString('hex'), expectedHexLower);
}

async function runTests() {
  const entryDir = path.dirname(require.resolve(ENTRY));
  const loadBinding = require(path.join(entryDir, 'lib', 'load-binding.cjs'));
  const rawBinding = loadBinding();
  console.log(`Testing xxhash-addon [engine=${rawBinding.engine}, node=${process.version}]`);

  // ── 1. Official upstream sanity vectors ──
  console.log('1. Official xxHash sanity vectors');

  // XXH32
  checkAllRepresentations(xxh32, sanityBuffer.subarray(0, 1), 'cf65b03e');
  checkAllRepresentations(xxh32, sanityBuffer.subarray(0, 222), '5bd11dbd');
  const xxh32Seeded = xxh32.withSeed(SEED32);
  checkAllRepresentations(xxh32Seeded, sanityBuffer.subarray(0, 1), 'b4545aa4');
  checkAllRepresentations(xxh32Seeded, sanityBuffer.subarray(0, 222), '58803c5f');

  // XXH64
  checkAllRepresentations(xxh64, sanityBuffer.subarray(0, 1), 'e934a84adb052768');
  checkAllRepresentations(xxh64, sanityBuffer.subarray(0, 222), 'b641ae8cb691c174');
  const xxh64Seeded = xxh64.withSeed(SEED32);
  checkAllRepresentations(xxh64Seeded, sanityBuffer.subarray(0, 1), '5014607643a9b4c3');
  checkAllRepresentations(xxh64Seeded, sanityBuffer.subarray(0, 222), '20cb8ab7ae10c14a');

  // XXH3
  checkAllRepresentations(xxh3, Buffer.alloc(0), '2d06800538d394c2');
  checkAllRepresentations(xxh3, Buffer.from([0, 0x13]), '00e92db1dce7a727');
  checkAllRepresentations(xxh3, sanityBuffer.subarray(0, 1), 'c44bdff4074eecdb');
  checkAllRepresentations(xxh3, sanityBuffer.subarray(0, 2240), '6e73a90539cf2948');

  const xxh3Seeded = xxh3.withSeed(BIG_SEED64);
  checkAllRepresentations(xxh3Seeded, sanityBuffer.subarray(0, 1), '032be332dd766ef8');
  checkAllRepresentations(xxh3Seeded, sanityBuffer.subarray(0, 2240), '757ba8487d1b5247');
  // Seed 0 via withSeed must match default across both <= 240B and > 240B
  const xxh3Seed0 = xxh3.withSeed(0);
  assert.equal('withSeed' in xxh3Seed0, false);
  assert.equal('withSecret' in xxh3Seed0, false);
  assert.equal('withSecretAndSeed' in xxh3Seed0, false);
  assert.equal(xxh3Seed0.hashHex(sanityBuffer.subarray(0, 32)), xxh3.hashHex(sanityBuffer.subarray(0, 32)));
  assert.equal(xxh3Seed0.hashHex(sanityBuffer.subarray(0, 2240)), xxh3.hashHex(sanityBuffer.subarray(0, 2240)));

  const xxh3Secret = xxh3.withSecret(secret);
  checkAllRepresentations(xxh3Secret, sanityBuffer.subarray(0, 1), '8a52451418b2da4d');
  checkAllRepresentations(xxh3Secret, sanityBuffer.subarray(0, 2048), 'd32e975821d6519f');

  // XXH128
  checkAllRepresentations(xxh128, sanityBuffer.subarray(0, 1), 'a6cd5e9392000f6ac44bdff4074eecdb');
  checkAllRepresentations(xxh128, sanityBuffer.subarray(0, 2240), 'ccb134fbfa7ce49d6e73a90539cf2948');
  const xxh128Seeded = xxh128.withSeed(SEED32);
  checkAllRepresentations(xxh128Seeded, sanityBuffer.subarray(0, 1), '89b99554ba22467cb53d5557e7f76f8d');
  checkAllRepresentations(xxh128Seeded, sanityBuffer.subarray(0, 2240), '50a1fe17b338995fed385111126fba6f');

  // Exercise every entry in the 512-byte hex LUT
  for (let i = 0; i < 256; i++) {
    const input = Buffer.from([i]);
    assert.equal(xxh128.hashHex(input), xxh128.hashBytes(input).toString('hex'));
  }

  // ── 2. withSecret(secret) & withSecretAndSeed(secret, seed) contract & secret immutability ──
  console.log('2. withSecret, withSecretAndSeed & secret isolation');
  for (const algo of [xxh3, xxh128]) {
    const mutableSecret = Buffer.from(secret);
    const withSecOnly = algo.withSecret(mutableSecret);
    // Extra arguments to withSecret() are strictly ignored (1-arg contract)
    const withSecExtraIgnored = algo.withSecret(mutableSecret, BIG_SEED64);
    const withSecAndSeed = algo.withSecretAndSeed(mutableSecret, BIG_SEED64);
    const withSeedOnly = algo.withSeed(BIG_SEED64);

    const expectedSecOnly = withSecOnly.hashHex(sanityBuffer.subarray(0, 2048));
    const expectedSecShort = withSecOnly.hashHex(sanityBuffer.subarray(0, 32));
    const expectedShort = withSeedOnly.hashHex(sanityBuffer.subarray(0, 240));
    const expectedLong = withSecOnly.hashHex(sanityBuffer.subarray(0, 241));

    // Mutate caller's secret buffer after creation — must NOT affect bound hashers!
    mutableSecret.fill(0xff);

    assert.equal(withSecOnly.hashHex(sanityBuffer.subarray(0, 2048)), expectedSecOnly);
    assert.equal(withSecExtraIgnored.hashHex(sanityBuffer.subarray(0, 32)), expectedSecShort);
    assert.equal(withSecExtraIgnored.hashHex(sanityBuffer.subarray(0, 2048)), expectedSecOnly);
    // withSecretAndSeed: <= 240B matches withSeed(seed), > 240B matches withSecret(secret)
    assert.equal(withSecAndSeed.hashHex(sanityBuffer.subarray(0, 240)), expectedShort);
    assert.equal(withSecAndSeed.hashHex(sanityBuffer.subarray(0, 241)), expectedLong);
    // Streaming matches one-shot across 240B boundary
    for (const len of [0, 1, 16, 128, 240, 241, 1024, 2048]) {
      const slice = sanityBuffer.subarray(0, len);
      const h = withSecAndSeed.createHasher();
      h.update(slice.subarray(0, Math.floor(len / 3)));
      h.update(slice.subarray(Math.floor(len / 3)));
      assert.equal(h.digestHex(), withSecAndSeed.hashHex(slice));
      assert.equal(h.digest(), withSecAndSeed.hash(slice));
    }
  }

  // ── 3. All input types (TypedArrays, DataView, ArrayBuffer, SAB, UTF-8/Cons/Sliced strings) ──
  console.log('3. Input types, V8 string representations & boundary lengths');
  for (const algo of ALL_ALGOS) {
    const raw = sanityBuffer.subarray(0, 64);
    const expected = algo.hashHex(raw);

    // ArrayBuffer
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    assert.equal(algo.hashHex(ab), expected);
    assert.equal(algo.hash(ab), algo.hash(raw));

    // DataView (with non-zero byteOffset)
    const padded = Buffer.concat([Buffer.alloc(5, 0x11), raw, Buffer.alloc(3, 0x22)]);
    const dv = new DataView(padded.buffer, padded.byteOffset + 5, 64);
    assert.equal(algo.hashHex(dv), expected);
    assert.equal(algo.hash(dv), algo.hash(raw));

    // Other TypedArrays over the exact same bytes
    assert.equal(algo.hashHex(new Int8Array(ab)), expected);
    assert.equal(algo.hashHex(new Uint8ClampedArray(ab)), expected);
    assert.equal(algo.hashHex(new Uint16Array(ab)), expected);
    assert.equal(algo.hashHex(new Int32Array(ab)), expected);
    assert.equal(algo.hashHex(new Float64Array(ab)), expected);
    assert.equal(algo.hashHex(new BigUint64Array(ab)), expected);
    if (typeof Float16Array === 'function') {
      assert.equal(algo.hashHex(new Float16Array(ab)), expected);
    }

    // SharedArrayBuffer (bare + Uint8Array view + DataView + hashInto target)
    const sab = new SharedArrayBuffer(64);
    const sabView = new Uint8Array(sab);
    sabView.set(raw);
    assert.equal(algo.hashHex(sab), expected);
    assert.equal(algo.hash(sab), algo.hash(raw));
    assert.equal(algo.hashHex(sabView), expected);
    assert.equal(algo.hashHex(new DataView(sab)), expected);
    assert.equal(algo.hashHex(new SharedArrayBuffer(0)), algo.hashHex(Buffer.alloc(0)));
    const sabOut = new Uint8Array(new SharedArrayBuffer(16));
    algo.hashInto(raw, sabOut);
    assert.equal(Buffer.from(sabOut.subarray(0, algo.byteLength)).toString('hex'), expected);

    // Resizable ArrayBuffer (Node 20+)
    if (typeof ArrayBuffer.prototype.resize === 'function') {
      const rab = new ArrayBuffer(64, { maxByteLength: 128 });
      const rabView = new Uint8Array(rab, 8, 24);
      rabView.set(sanityBuffer.subarray(0, 24));
      assert.equal(algo.hashHex(rabView), algo.hashHex(sanityBuffer.subarray(0, 24)));
      rab.resize(8);
      assert.equal(algo.hashHex(rabView), algo.hashHex(Buffer.alloc(0)));
      assert.equal(algo.hash(rabView), algo.hash(Buffer.alloc(0)));
    }

    // Empty inputs across all forms
    const emptyHex = algo.hashHex(Buffer.alloc(0));
    const emptyInt = algo.hash(Buffer.alloc(0));
    assert.equal(algo.hashHex(''), emptyHex);
    assert.equal(algo.hash(''), emptyInt);
    assert.equal(algo.hashHex(new Uint8Array(0)), emptyHex);
    assert.equal(algo.hash(new Uint8Array(0)), emptyInt);
    assert.equal(algo.hashHex(new ArrayBuffer(0)), emptyHex);
    assert.equal(algo.hash(new ArrayBuffer(0)), emptyInt);
    assert.equal(algo.hashHex(new DataView(new ArrayBuffer(0))), emptyHex);

    // In-place overlapping hashInto(buf, buf) and hashInto(buf, buf, offset)
    {
      const overlapOffHeap = Buffer.from(sanityBuffer.subarray(0, 128));
      const expectedOverlap = algo.hashBytes(overlapOffHeap);
      assert.equal(algo.hashInto(overlapOffHeap, overlapOffHeap), overlapOffHeap);
      assert.deepEqual(overlapOffHeap.subarray(0, algo.byteLength), expectedOverlap);

      const overlapOffset = Buffer.from(sanityBuffer.subarray(0, 128));
      const expectedOffset = algo.hashBytes(overlapOffset);
      assert.equal(algo.hashInto(overlapOffset, overlapOffset, 4), overlapOffset);
      assert.deepEqual(overlapOffset.subarray(4, 4 + algo.byteLength), expectedOffset);

      // Small on-heap Uint8Array in-place overlap
      const smallOverlap = new Uint8Array(16);
      smallOverlap.set(sanityBuffer.subarray(0, 16));
      const expectedSmall = algo.hashBytes(smallOverlap);
      assert.equal(algo.hashInto(smallOverlap, smallOverlap), smallOverlap);
      assert.deepEqual(Buffer.from(smallOverlap.subarray(0, algo.byteLength)), expectedSmall);
    }

    // Diverse string representations: flat ASCII, Latin1, UTF-16, ConsString, SlicedString,
    // lone surrogates, short/medium/large boundaries (24, 48, 4096, 65536, >192KB)
    const consAscii = 'prefix-part-one-'.repeat(4) + 'suffix-part-two-'.repeat(4);
    const consUtf16 = 'prefix-日-'.repeat(4) + 'suffix-🚀-'.repeat(4);
    const slicedAscii = ('0123456789abcdef'.repeat(20)).slice(13, 141);
    const slicedLatin1 = ('éàüöñçßÿ'.repeat(40)).slice(5, 133);
    const testStrings = [
      'hello world',
      'héllo 🌍 日本語 🚀',
      consAscii,
      consUtf16,
      slicedAscii,
      slicedLatin1,
      'a'.repeat(23),
      'a'.repeat(24),
      'a'.repeat(25),
      'a'.repeat(47),
      'a'.repeat(48),
      'a'.repeat(49),
      'é'.repeat(24),
      'é'.repeat(25),
      'é'.repeat(64),
      'é'.repeat(2500),       // non-ASCII Latin1 > 4096B UTF-8 (exercises growable scratch)
      'é'.repeat(100000),     // non-ASCII Latin1 > 192KB UTF-8 (exercises heap fallback)
      '日'.repeat(96),
      '日'.repeat(7),
      '日'.repeat(8),
      '日'.repeat(9),
      '日'.repeat(340),       // exact UTF-16 stack threshold
      '日'.repeat(341),       // crosses into UTF-16 scratch path
      'Ж'.repeat(8),          // pure 2-byte UTF-16 (0x0080..0x07FF) SIMD lane
      'Ж'.repeat(64),
      'Ж'.repeat(500),
      '\u0800\uD7FF\uE000\uFFFF'.repeat(4), // exact BMP non-surrogate boundary endpoints
      '日' + 'a'.repeat(32),  // ASCII chunks inside 2-byte UTF-16 string
      '日'.repeat(7) + '🚀' + '日'.repeat(7), // valid surrogate pair straddling 8-unit SIMD boundary (7..8)
      'a'.repeat(7) + '🚀' + 'a'.repeat(15) + '😀', // surrogate pairs straddling 8-unit boundaries
      '\uD800\uDC00\uDBFF\uDFFF'.repeat(4), // min & max valid surrogate pairs
      '\uD800',               // lone high surrogate
      '\uDBFF',               // max lone high surrogate
      '\uDC00',               // lone low surrogate
      '\uDFFF',               // max lone low surrogate
      '\uDC00\uD800',         // reversed surrogate pair
      '日'.repeat(7) + '\uD800', // trailing lone high at index 7
      '日'.repeat(8) + '\uD800', // trailing lone high at index 8
      '日'.repeat(7) + '\uDC00' + '日'.repeat(8), // lone low at index 7
      '日'.repeat(6) + '\uD800\uD83D\uDE80' + '日'.repeat(6), // lone high followed by valid pair
      '🚀'.repeat(48),
      '🚀'.repeat(49),
      'a'.repeat(1020),
      'a'.repeat(1024),
      'a'.repeat(1021) + '🚀',
      'a'.repeat(1022) + '日',
      'a'.repeat(24) + '\uD800',
      'a'.repeat(48) + '\uD800',
      'a'.repeat(65536),
      'a'.repeat(65537),
      '日'.repeat(21845),
      '日'.repeat(21846),
      '日'.repeat(40000),     // > 192KB scratch (exercises UTF-16 heap fallback)
      'a'.repeat(200000),     // > 192KB flat ASCII
      'long-string-'.repeat(2000),
    ];
    for (const str of testStrings) {
      const expectedBuf = Buffer.from(str, 'utf8');
      const expHex = algo.hashHex(expectedBuf);
      const expInt = algo.hash(expectedBuf);
      assert.equal(algo.hash(str), expInt);
      assert.equal(algo.hashHex(str), expHex);
      assert.equal(algo.hashBytes(str).toString('hex'), expHex);
      const intoOut = new Uint8Array(algo.byteLength);
      algo.hashInto(str, intoOut);
      assert.equal(Buffer.from(intoOut).toString('hex'), expHex);
      assert.equal(algo.createHasher().update(str).digestHex(), expHex);
      assert.equal(algo.withSeed(7).hash(str), algo.withSeed(7).hash(expectedBuf));
    }
    assert.equal(
      xxh3.withSecret(secret).hash(consAscii),
      xxh3.withSecret(secret).hash(Buffer.from(consAscii, 'utf8'))
    );
    assert.equal(
      xxh3.withSecretAndSeed(secret, BIG_SEED64).hash(slicedLatin1),
      xxh3.withSecretAndSeed(secret, BIG_SEED64).hash(Buffer.from(slicedLatin1, 'utf8'))
    );
  }

  // ── 4. Independent Buffer ownership & 8 KB output pool rotation ──
  console.log('4. Buffer ownership & output pool rotation');
  for (const algo of ALL_ALGOS) {
    const first = algo.hashBytes(sanityBuffer);
    const snapshot = Buffer.from(first);
    const second = algo.hashBytes(Buffer.alloc(0));
    assert.ok(Buffer.isBuffer(second));
    second.fill(0xff);
    assert.deepEqual(first, snapshot);

    const h = algo.createHasher().update(sanityBuffer);
    const d1 = h.digestBytes();
    const d1Copy = Buffer.from(d1);
    const d2 = h.reset().digestBytes();
    d2.fill(0xff);
    assert.deepEqual(d1, d1Copy);

    // Force multiple rotations of the 8 KiB output slab pool (1200 * 16B = 19.2 KiB)
    const kept = [];
    for (let i = 0; i < 1200; i++) {
      const inp = Buffer.from(`pool-rotation-${i}`);
      kept.push([algo.hashBytes(inp), algo.hashHex(inp)]);
    }
    for (const [buf, expHex] of kept) {
      assert.equal(buf.toString('hex'), expHex);
    }
  }

  // ── 5. Streaming Hasher: non-destructive digest, reset, clone, chunking ──
  console.log('5. Streaming Hasher semantics');
  for (const algo of ALL_ALGOS) {
    const hf = algo === xxh3 || algo === xxh128
      ? algo.withSecret(secret)
      : algo.withSeed(SEED32);

    const h = hf.createHasher();
    assert.equal(h.byteLength, algo.byteLength);

    // Rolling non-destructive digests
    h.update(sanityBuffer.subarray(0, 17));
    const d17 = h.digestHex();
    assert.equal(d17, hf.hashHex(sanityBuffer.subarray(0, 17)));
    assert.equal(h.digestHex(), d17);

    // Fork with clone()
    const branchA = h.clone();
    const branchB = h.clone();

    branchA.update(sanityBuffer.subarray(17, 250));
    branchB.update('different suffix');

    assert.equal(branchA.digestHex(), hf.hashHex(sanityBuffer.subarray(0, 250)));
    assert.equal(h.digestHex(), d17);
    assert.notEqual(branchA.digestHex(), branchB.digestHex());

    // Reset reuses state cleanly
    assert.equal(h.reset(), h);
    assert.equal(h.digestHex(), hf.hashHex(Buffer.alloc(0)));
    h.update(sanityBuffer.subarray(0, 1));
    h.update(Buffer.alloc(0));
    h.update('');
    assert.equal(h.digestHex(), hf.hashHex(sanityBuffer.subarray(0, 1)));

    // Multi-chunk split invariance across key boundaries
    const splits = [0, 1, 15, 16, 17, 128, 240, 241, 512, 1024, sanityBuffer.length];
    h.reset();
    for (let i = 0; i < splits.length - 1; i++) {
      h.update(sanityBuffer.subarray(splits[i], splits[i + 1]));
    }
    assert.equal(h.digestHex(), hf.hashHex(sanityBuffer));
  }

  // ── 6. Async stream helpers (Node Readable, Web ReadableStream, generators, arrays) ──
  console.log('6. Async hashStream* helpers');
  for (const algo of ALL_ALGOS) {
    const chunks = [
      sanityBuffer.subarray(0, 50),
      'middle-utf8-🚀',
      sanityBuffer.subarray(50, 500),
      new Uint8Array(sanityBuffer.subarray(500, 1200)),
    ];
    const combined = Buffer.concat(
      chunks.map((c) => (typeof c === 'string' ? Buffer.from(c, 'utf8') : Buffer.from(c)))
    );
    const expectedInt = algo.hash(combined);
    const expectedHex = algo.hashHex(combined);
    const expectedBytes = algo.hashBytes(combined);

    // Sync iterable
    assert.equal(await algo.hashStream(chunks), expectedInt);
    assert.equal(await algo.hashStreamHex(chunks), expectedHex);
    assert.deepEqual(await algo.hashStreamBytes(chunks), expectedBytes);

    // Node Readable stream
    assert.equal(await algo.hashStreamHex(Readable.from(chunks)), expectedHex);

    // Web ReadableStream
    const webStream = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    });
    assert.equal(await algo.hashStream(webStream), expectedInt);

    // Async generator
    async function* gen() {
      for (const c of chunks) {
        await Promise.resolve();
        yield c;
      }
    }
    assert.deepEqual(await algo.hashStreamBytes(gen()), expectedBytes);

    // Non-iterable AND string inputs must reject with TypeError
    for (const badStream of [123, null, undefined, {}, 'path/to/file.bin', '']) {
      await assert.rejects(() => algo.hashStream(badStream), TypeError);
      await assert.rejects(() => algo.hashStreamHex(badStream), TypeError);
      await assert.rejects(() => algo.hashStreamBytes(badStream), TypeError);
    }
  }

  // ── 7. Unbound methods, frozen objects, strict 1-arg map safety, GC & TurboFan stress ──
  console.log('7. Unbound methods, immutability, TurboFan warmup & GC stress');
  for (const algo of ALL_ALGOS) {
    assert.ok(Object.isFrozen(algo));
    const seeded = algo.withSeed(42);
    assert.ok(Object.isFrozen(seeded));
    assert.equal('withSeed' in seeded, false);
    assert.equal('withSecret' in seeded, false);
    assert.equal('withSecretAndSeed' in seeded, false);

    // Destructured callbacks work without `this`
    const { hash, hashHex, hashBytes, hashInto, hashStreamHex, createHasher } = seeded;
    const inputs = ['a', 'bb', 'ccc'];
    // Array.prototype.map passes (el, index, array) — must NOT treat index as seed!
    assert.deepEqual(inputs.map(hash), inputs.map((x) => seeded.hash(x)));
    assert.deepEqual(inputs.map(hashHex), inputs.map((x) => seeded.hashHex(x)));
    assert.deepEqual(inputs.map(hashBytes), inputs.map((x) => seeded.hashBytes(x)));
    const out = new Uint8Array(algo.byteLength);
    assert.equal(hashInto('a', out), out);
    assert.equal(Buffer.from(out).toString('hex'), seeded.hashHex('a'));
    assert.equal(await hashStreamHex(['a']), seeded.hashHex('a'));
    assert.equal(createHasher().update('a').digestHex(), seeded.hashHex('a'));
  }

  // Destructure method from ephemeral withSeed/withSecret/withSecretAndSeed & force GC
  {
    const keptFns = [];
    const keptHashers = [];
    for (let i = 0; i < 200; i++) {
      const { hash } = xxh3.withSeed(BigInt(i + 1));
      const { hashHex, createHasher } = xxh128.withSecretAndSeed(secret, BigInt(i + 1));
      const { hashBytes } = xxh3.withSecret(secret);
      keptFns.push([hash, hashHex, hashBytes, BigInt(i + 1)]);
      const h = createHasher();
      h.update(sanityBuffer.subarray(0, 300));
      keptHashers.push([h.clone(), hashHex(sanityBuffer.subarray(0, 300))]);
    }
    if (typeof global.gc === 'function') global.gc();
    for (const [hash, hashHex, hashBytes, s] of keptFns) {
      assert.equal(hash(sanityBuffer.subarray(0, 300)), xxh3.withSeed(s).hash(sanityBuffer.subarray(0, 300)));
      assert.equal(
        hashHex(sanityBuffer.subarray(0, 300)),
        xxh128.withSecretAndSeed(secret, s).hashHex(sanityBuffer.subarray(0, 300))
      );
      assert.deepEqual(
        hashBytes(sanityBuffer.subarray(0, 300)),
        xxh3.withSecret(secret).hashBytes(sanityBuffer.subarray(0, 300))
      );
    }
    for (const [cloned, expected] of keptHashers) {
      assert.equal(cloned.digestHex(), expected);
    }
  }

  // Warm up TurboFan V8 Fast API call sites, then verify exceptions still throw cleanly
  {
    const sampleBuf = Buffer.alloc(32, 0x42);
    const sampleStr = 'turbofan-fast-api-warmup-string';
    const sampleOut = Buffer.alloc(16);
    for (const algo of ALL_ALGOS) {
      const h = algo.createHasher();
      for (let i = 0; i < 10000; i++) {
        algo.hash(sampleBuf);
        algo.hash(sampleStr);
        algo.hashBytes(sampleBuf);
        algo.hashInto(sampleBuf, sampleOut, 0);
        h.update(sampleBuf);
        h.update(sampleStr);
        h.digest();
        h.reset();
      }
      // Now pass bad inputs into the compiled fast-call sites
      assert.throws(() => algo.hash(123), TypeError);
      assert.throws(() => algo.hash(null), TypeError);
      assert.throws(() => algo.hashInto(sampleBuf, new Uint8Array(1), 0), RangeError);
      assert.throws(() => h.update(123), TypeError);
    }
  }

  // ── 8. Error contracts ──
  console.log('8. Error contracts');
  for (const algo of ALL_ALGOS) {
    const fakeSab = Object.create(SharedArrayBuffer.prototype);
    let getterCalled = false;
    const hostileSab = Object.create(SharedArrayBuffer.prototype, {
      length: {
        get() {
          getterCalled = true;
          return 8;
        },
      },
    });
    for (const bad of [undefined, null, 123, true, {}, [], fakeSab, hostileSab]) {
      assert.throws(() => algo.hash(bad), TypeError);
      assert.throws(() => algo.hashHex(bad), TypeError);
      assert.throws(() => algo.hashBytes(bad), TypeError);
      assert.throws(() => algo.hashInto(bad, new Uint8Array(16)), TypeError);
      assert.throws(() => algo.createHasher().update(bad), TypeError);
    }
    assert.equal(getterCalled, false);
    assert.throws(() => algo.hash(), TypeError);
    assert.throws(() => algo.hashInto('a'), TypeError);

    // Detached ArrayBuffer & detached views
    const detAb = new ArrayBuffer(16);
    const detU8 = new Uint8Array(detAb);
    const detDv = new DataView(detAb);
    structuredClone(detAb, { transfer: [detAb] });
    assert.throws(() => algo.hash(detAb), TypeError);
    assert.throws(() => algo.hash(detU8), TypeError);
    assert.throws(() => algo.hash(detDv), TypeError);
    assert.throws(() => algo.hashInto('a', detU8), TypeError);
    assert.throws(() => algo.createHasher().digestInto(detU8), TypeError);

    // hashInto / digestInto output validation
    assert.throws(() => algo.hashInto('a', new Uint16Array(16)), TypeError);
    assert.throws(() => algo.hashInto('a', new ArrayBuffer(16)), TypeError);
    assert.throws(() => algo.hashInto('a', 'not-a-buf'), TypeError);
    assert.throws(() => algo.hashInto('a', new Uint8Array(algo.byteLength - 1)), RangeError);
    assert.throws(() => algo.hashInto('a', new Uint8Array(algo.byteLength), 1), RangeError);
    assert.throws(() => algo.hashInto('a', new Uint8Array(16), -1), RangeError);
    assert.throws(() => algo.hashInto('a', new Uint8Array(16), 1.5), RangeError);
    assert.throws(() => algo.hashInto('a', new Uint8Array(16), NaN), RangeError);
    assert.throws(() => algo.hashInto('a', new Uint8Array(16), '0'), TypeError);

    // Direct Hasher construction forbidden & frozen prototype
    const h = algo.createHasher();
    assert.ok(Object.isFrozen(Object.getPrototypeOf(h)));
    assert.throws(() => new h.constructor(), TypeError);
    // Invalid receiver on Hasher methods
    assert.throws(() => h.update.call({}, 'a'), TypeError);
    assert.throws(() => h.digest.call({}), TypeError);
    assert.throws(() => h.digestHex.call({}), TypeError);
    assert.throws(() => h.digestBytes.call({}), TypeError);
    assert.throws(() => h.digestInto.call({}, new Uint8Array(16)), TypeError);
    assert.throws(() => h.reset.call({}), TypeError);
    assert.throws(() => h.clone.call({}), TypeError);
  }

  // Seed validation
  assert.throws(() => xxh32.withSeed(), TypeError);
  assert.throws(() => xxh32.withSeed(1n), TypeError);
  assert.throws(() => xxh32.withSeed('0'), TypeError);
  assert.throws(() => xxh32.withSeed(-1), RangeError);
  assert.throws(() => xxh32.withSeed(0x100000000), RangeError);
  assert.throws(() => xxh32.withSeed(1.5), RangeError);
  assert.throws(() => xxh32.withSeed(NaN), RangeError);
  assert.throws(() => xxh32.withSeed(Infinity), RangeError);

  for (const algo of [xxh64, xxh3, xxh128]) {
    assert.throws(() => algo.withSeed(), TypeError);
    assert.throws(() => algo.withSeed('0'), TypeError);
    assert.throws(() => algo.withSeed(-1), RangeError);
    assert.throws(() => algo.withSeed(Number.MAX_SAFE_INTEGER + 1), RangeError);
    assert.throws(() => algo.withSeed(1.5), RangeError);
    assert.throws(() => algo.withSeed(NaN), RangeError);
    assert.throws(() => algo.withSeed(-1n), RangeError);
    assert.throws(() => algo.withSeed(1n << 64n), RangeError);
    assert.equal(typeof algo.withSeed(0).hash('a'), 'bigint');
    assert.equal(typeof algo.withSeed(Number.MAX_SAFE_INTEGER).hash('a'), 'bigint');
    assert.equal(typeof algo.withSeed((1n << 64n) - 1n).hash('a'), 'bigint');
  }

  // Secret & withSecretAndSeed validation
  for (const algo of [xxh3, xxh128]) {
    assert.throws(() => algo.withSecret(), TypeError);
    assert.throws(() => algo.withSecret('a'.repeat(200)), TypeError);
    assert.throws(() => algo.withSecret(Buffer.alloc(135)), RangeError);
    assert.equal(typeof algo.withSecret(Buffer.alloc(136)).hash('test'), 'bigint');

    // withSecretAndSeed requires BOTH valid secret AND valid seed
    assert.throws(() => algo.withSecretAndSeed(), TypeError);
    assert.throws(() => algo.withSecretAndSeed(Buffer.alloc(136)), TypeError);
    assert.throws(() => algo.withSecretAndSeed(Buffer.alloc(136), undefined), TypeError);
    assert.throws(() => algo.withSecretAndSeed(Buffer.alloc(136), '0'), TypeError);
    assert.throws(() => algo.withSecretAndSeed(Buffer.alloc(136), -1n), RangeError);
    assert.throws(() => algo.withSecretAndSeed(Buffer.alloc(136), 1n << 64n), RangeError);
    assert.throws(() => algo.withSecretAndSeed('a'.repeat(200), 1n), TypeError);
    assert.throws(() => algo.withSecretAndSeed(Buffer.alloc(135), 1n), RangeError);
    assert.equal(typeof algo.withSecretAndSeed(Buffer.alloc(136), 0n).hash('test'), 'bigint');
  }

  // Raw native binding defensive validation + Float16Array
  {
    const out16 = new Uint8Array(16);
    for (const badState of [null, undefined, {}, 123, new ArrayBuffer(16)]) {
      assert.throws(() => rawBinding.hasher.updateBin(badState, Buffer.from('a')), TypeError);
      assert.throws(() => rawBinding.hasher.digest32(badState), TypeError);
      assert.throws(() => rawBinding.hasher.digest64(badState), TypeError);
      assert.throws(() => rawBinding.hasher.digest128(badState), TypeError);
      assert.throws(() => rawBinding.hasher.digestHex(badState), TypeError);
      assert.throws(() => rawBinding.hasher.digestInto(badState, out16, 0), TypeError);
      assert.throws(() => rawBinding.hasher.reset(badState), TypeError);
      assert.throws(() => rawBinding.hasher.clone(badState), TypeError);
    }

    assert.throws(() => rawBinding.bindSecret(2, new Uint8Array(135)), RangeError);
    assert.throws(() => rawBinding.bindSecret(2, {}), TypeError);
    assert.throws(() => rawBinding.bindSecretAndSeed(2, new Uint8Array(136), -1n), RangeError);

    if (typeof Float16Array === 'function') {
      const f16 = new Float16Array([1.5, -2.25, 3.5, 4.0]);
      const f16Bytes = new Uint8Array(f16.buffer, f16.byteOffset, f16.byteLength);
      for (const algo of ALL_ALGOS) {
        assert.equal(algo.hash(f16), algo.hash(f16Bytes));
        assert.throws(() => algo.hashInto('abc', f16), TypeError);
        assert.throws(() => algo.createHasher().digestInto(f16), TypeError);
      }
      const f16Secret = new Float16Array(80);
      for (let i = 0; i < f16Secret.length; i++) f16Secret[i] = i;
      const f16SecretBytes = new Uint8Array(
        f16Secret.buffer,
        f16Secret.byteOffset,
        f16Secret.byteLength
      );
      assert.equal(
        xxh3.withSecret(f16Secret).hashHex('hello world'),
        xxh3.withSecret(f16SecretBytes).hashHex('hello world')
      );
    }
  }

  // TypeScript declaration parity check (index.d.ts vs index.d.mts)
  {
    const dtsPath = path.join(entryDir, 'index.d.ts');
    const dmtsPath = path.join(entryDir, 'index.d.mts');
    if (fs.existsSync(dtsPath) && fs.existsSync(dmtsPath)) {
      const dts = fs.readFileSync(dtsPath, 'utf8').trim();
      const dmts = fs.readFileSync(dmtsPath, 'utf8').trim();
      assert.ok(
        dmts.startsWith(dts),
        'index.d.mts must stay strictly synchronized with index.d.ts'
      );
    }
  }

  // Cross-realm (node:vm) binary inputs: Uint8Array, Int32Array, DataView, ArrayBuffer, SharedArrayBuffer
  if (typeof vm.runInNewContext === 'function') {
    const foreign = vm.runInNewContext(`(() => {
      const u8 = new Uint8Array(256);
      for (let i = 0; i < u8.length; i++) u8[i] = (i * 19 + 7) & 0xff;
      const i32 = new Int32Array(u8.buffer, 16, 16);
      const dv = new DataView(u8.buffer, 8, 64);
      const ab = u8.buffer.slice(0, 128);
      const sab = new SharedArrayBuffer(192);
      new Uint8Array(sab).set(u8.subarray(0, 192));
      const out = new Uint8Array(32);
      return { u8, i32, dv, ab, sab, out };
    })()`);
    const localU8 = Buffer.from(foreign.u8);
    for (const algo of ALL_ALGOS) {
      assert.equal(algo.hash(foreign.u8), algo.hash(localU8));
      assert.equal(algo.hash(foreign.i32), algo.hash(localU8.subarray(16, 80)));
      assert.equal(algo.hash(foreign.dv), algo.hash(localU8.subarray(8, 72)));
      assert.equal(algo.hash(foreign.ab), algo.hash(localU8.subarray(0, 128)));
      assert.equal(algo.hash(foreign.sab), algo.hash(localU8.subarray(0, 192)));
      assert.equal(algo.createHasher().update(foreign.sab).digest(), algo.hash(localU8.subarray(0, 192)));
      algo.hashInto(foreign.sab, foreign.out, 4);
      assert.deepEqual(
        Buffer.from(foreign.out.subarray(4, 4 + algo.byteLength)),
        algo.hashBytes(localU8.subarray(0, 192))
      );
    }
    assert.equal(
      xxh3.withSecret(foreign.sab).hashHex(foreign.ab),
      xxh3.withSecret(localU8.subarray(0, 192)).hashHex(localU8.subarray(0, 128))
    );
  }

  // ── 9. worker_threads safety (8 concurrent workers hashing >240B x86-dispatch payloads) ──
  console.log('9. worker_threads safety (8 concurrent workers, 4 KB payloads)');
  const entryPath = JSON.stringify(require.resolve(ENTRY));
  await Promise.all(
    Array.from({ length: 8 }, (_, idx) => new Promise((resolve, reject) => {
      const worker = new Worker(`
        const assert = require('node:assert/strict');
        const { xxh32, xxh64, xxh3, xxh128 } = require(${entryPath});
        const sab = new SharedArrayBuffer(4096);
        const view = new Uint8Array(sab);
        for (let i = 0; i < view.length; i++) view[i] = (i + ${idx + 1}) & 0xff;
        const secret = view.subarray(0, 192);

        const s3 = xxh3.withSeed(${idx + 1});
        const h3 = s3.createHasher().update(sab);
        assert.equal(h3.clone().digestHex(), s3.hashHex(sab));
        assert.equal(xxh3.hash(sab), xxh3.createHasher().update(sab).digest());
        assert.equal(xxh3.withSecret(secret).hash(sab), xxh3.withSecret(secret).createHasher().update(sab).digest());
        assert.equal(
          xxh3.withSecretAndSeed(secret, ${idx + 1}n).hash(sab),
          xxh3.withSecretAndSeed(secret, ${idx + 1}n).createHasher().update(sab).digest()
        );
        assert.equal(xxh128.hash(sab), xxh128.createHasher().update(sab).digest());
        assert.equal(xxh32.hash('worker-' + ${idx}), xxh32.createHasher().update('worker-' + ${idx}).digest());
        assert.equal(xxh64.hash(sab), xxh64.createHasher().update(sab).digest());
      `, { eval: true });
      worker.on('error', reject);
      worker.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Worker exited with code ${code}`));
      });
    }))
  );

  console.log(`\nAll v3 tests passed (${rawBinding.engine}).`);
}

runTests().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
