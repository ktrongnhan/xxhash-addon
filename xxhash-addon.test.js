'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Worker } = require('node:worker_threads');
const ENTRY = process.env.XXHASH_ADDON_ENTRY || './index.cjs';
const { xxh32, xxh64, xxh3, xxh128 } = require(ENTRY);

// Upstream xxHash sanity buffer (2243 bytes, exact bytes from xxHash test suite)
const sanityBuffer = (() => {
  const buf = Buffer.alloc(2243);
  let byteGen = 2654435761n;
  const PRIME32 = 2654435761n;
  const PRIME64 = 11400714785074694797n;
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Number((byteGen >> 56n) & 0xffn);
    byteGen = (byteGen * PRIME64) & 0xffffffffffffffffn;
  }
  // Verify first/last bytes match upstream sanityBuffer fixture
  assert.equal(buf[0], 0x00);
  assert.equal(buf[1], 0x52);
  assert.equal(buf[2], 0x92);
  assert.equal(buf[buf.length - 1], 0x4d);
  void PRIME32;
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

  // ── 2. withSecret(secret, seed) contract & secret immutability ──
  console.log('2. withSecret(secret, seed) & secret isolation');
  for (const algo of [xxh3, xxh128]) {
    const mutableSecret = Buffer.from(secret);
    const withSecOnly = algo.withSecret(mutableSecret);
    const withSecAndSeed = algo.withSecret(mutableSecret, BIG_SEED64);
    const withSeedOnly = algo.withSeed(BIG_SEED64);

    const expectedSecOnly = withSecOnly.hashHex(sanityBuffer.subarray(0, 2048));
    const expectedShort = withSeedOnly.hashHex(sanityBuffer.subarray(0, 240));
    const expectedLong = withSecOnly.hashHex(sanityBuffer.subarray(0, 241));

    // Mutate caller's secret buffer after creation — must NOT affect bound hashers!
    mutableSecret.fill(0xff);

    assert.equal(withSecOnly.hashHex(sanityBuffer.subarray(0, 2048)), expectedSecOnly);
    // <= 240B matches withSeed(seed), > 240B matches withSecret(secret)
    assert.equal(withSecAndSeed.hashHex(sanityBuffer.subarray(0, 240)), expectedShort);
    assert.equal(withSecAndSeed.hashHex(sanityBuffer.subarray(0, 241)), expectedLong);
    // Streaming matches one-shot across 240B boundary
    for (const len of [0, 1, 16, 128, 240, 241, 1024, 2048]) {
      const slice = sanityBuffer.subarray(0, len);
      const h = withSecAndSeed.createHasher();
      h.update(slice.subarray(0, Math.floor(len / 3)));
      h.update(slice.subarray(Math.floor(len / 3)));
      assert.equal(h.digestHex(), withSecAndSeed.hashHex(slice));
    }
  }

  // ── 3. All input types (TypedArrays, DataView, ArrayBuffer, SAB, UTF-8 strings) ──
  console.log('3. Input types & UTF-8 boundary lengths');
  for (const algo of ALL_ALGOS) {
    const raw = sanityBuffer.subarray(0, 64);
    const expected = algo.hashHex(raw);

    // ArrayBuffer
    const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    assert.equal(algo.hashHex(ab), expected);

    // DataView (with non-zero byteOffset)
    const padded = Buffer.concat([Buffer.alloc(5, 0x11), raw, Buffer.alloc(3, 0x22)]);
    const dv = new DataView(padded.buffer, padded.byteOffset + 5, 64);
    assert.equal(algo.hashHex(dv), expected);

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

    // SharedArrayBuffer (bare + Uint8Array view + DataView)
    const sab = new SharedArrayBuffer(64);
    const sabView = new Uint8Array(sab);
    sabView.set(raw);
    assert.equal(algo.hashHex(sab), expected);
    assert.equal(algo.hashHex(sabView), expected);
    assert.equal(algo.hashHex(new DataView(sab)), expected);
    assert.equal(algo.hashHex(new SharedArrayBuffer(0)), algo.hashHex(Buffer.alloc(0)));

    // Resizable ArrayBuffer (Node 20+)
    if (typeof ArrayBuffer.prototype.resize === 'function') {
      const rab = new ArrayBuffer(64, { maxByteLength: 128 });
      const rabView = new Uint8Array(rab, 8, 24);
      rabView.set(sanityBuffer.subarray(0, 24));
      assert.equal(algo.hashHex(rabView), algo.hashHex(sanityBuffer.subarray(0, 24)));
      rab.resize(8);
      assert.equal(algo.hashHex(rabView), algo.hashHex(Buffer.alloc(0)));
    }

    // Empty inputs across all forms
    const emptyHex = algo.hashHex(Buffer.alloc(0));
    assert.equal(algo.hashHex(''), emptyHex);
    assert.equal(algo.hashHex(new Uint8Array(0)), emptyHex);
    assert.equal(algo.hashHex(new ArrayBuffer(0)), emptyHex);
    assert.equal(algo.hashHex(new DataView(new ArrayBuffer(0))), emptyHex);

    // UTF-8 strings: ASCII + 2/3/4-byte codepoints straddling the 96-unit SIMD
    // threshold, 384-byte C stack buffer, 1024B, and 21845-unit scratch threshold
    const testStrings = [
      'hello world',
      'héllo 🌍 日本語 🚀',
      'a'.repeat(95),
      'a'.repeat(96),
      'a'.repeat(97),
      '日'.repeat(96),         // 288 bytes (at 96-unit C stack boundary)
      '🚀'.repeat(48),         // 96 UTF-16 units -> 192 UTF-8 bytes
      '🚀'.repeat(49),         // 98 UTF-16 units -> simdutf scratch path
      'a'.repeat(1020),
      'a'.repeat(1024),
      'a'.repeat(1021) + '🚀',
      'a'.repeat(1022) + '日',
      '🚀'.repeat(300),
      'a'.repeat(21844),
      'a'.repeat(21845),
      'a'.repeat(21846),
      '日'.repeat(21845),      // exact 65535 UTF-8 bytes inside 65536 scratch!
      '日'.repeat(21846),      // spills to Buffer.from fallback
      'long-string-'.repeat(2000),
    ];
    for (const str of testStrings) {
      assert.equal(algo.hashHex(str), algo.hashHex(Buffer.from(str, 'utf8')));
      assert.equal(algo.createHasher().update(str).digestHex(), algo.hashHex(Buffer.from(str, 'utf8')));
    }
  }

  // ── 4. Independent Buffer ownership for hashBytes / digestBytes ──
  console.log('4. Buffer ownership');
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
    assert.equal(h.digestHex(), d17); // repeatable

    // Fork with clone()
    const branchA = h.clone();
    const branchB = h.clone();

    branchA.update(sanityBuffer.subarray(17, 250));
    branchB.update('different suffix');

    assert.equal(branchA.digestHex(), hf.hashHex(sanityBuffer.subarray(0, 250)));
    assert.equal(h.digestHex(), d17); // parent untouched!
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
    const combined = Buffer.concat(chunks.map((c) => (typeof c === 'string' ? Buffer.from(c, 'utf8') : Buffer.from(c))));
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

    // Non-iterable rejects with TypeError
    await assert.rejects(() => algo.hashStream(123), TypeError);
    await assert.rejects(() => algo.hashStreamHex(null), TypeError);
    await assert.rejects(() => algo.hashStreamBytes({}), TypeError);
  }

  // ── 7. Unbound methods, frozen objects, strict 1-arg map safety, GC safety ──
  console.log('7. Unbound methods, immutability & GC stress');
  for (const algo of ALL_ALGOS) {
    assert.ok(Object.isFrozen(algo));
    const seeded = algo.withSeed(42);
    assert.ok(Object.isFrozen(seeded));
    assert.equal('withSeed' in seeded, false);
    assert.equal('withSecret' in seeded, false);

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

  // Destructure method from ephemeral withSeed/withSecret & force GC to verify refcounted finalizers
  {
    const keptFns = [];
    const keptHashers = [];
    for (let i = 0; i < 200; i++) {
      const { hash } = xxh3.withSeed(BigInt(i + 1));
      const { hashHex, createHasher } = xxh128.withSecret(secret, BigInt(i + 1));
      keptFns.push([hash, hashHex, BigInt(i + 1)]);
      const h = createHasher();
      h.update(sanityBuffer.subarray(0, 300));
      keptHashers.push([h.clone(), hashHex(sanityBuffer.subarray(0, 300))]);
    }
    if (typeof global.gc === 'function') global.gc();
    for (const [hash, hashHex, s] of keptFns) {
      assert.equal(hash(sanityBuffer.subarray(0, 300)), xxh3.withSeed(s).hash(sanityBuffer.subarray(0, 300)));
      assert.equal(hashHex(sanityBuffer.subarray(0, 300)), xxh128.withSecret(secret, s).hashHex(sanityBuffer.subarray(0, 300)));
    }
    for (const [cloned, expected] of keptHashers) {
      assert.equal(cloned.digestHex(), expected);
    }
  }

  // ── 8. Error contracts ──
  console.log('8. Error contracts');
  for (const algo of ALL_ALGOS) {
    // Missing / invalid inputs (including fake SharedArrayBuffer.prototype objects)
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

    // Direct Hasher construction forbidden
    const h = algo.createHasher();
    assert.throws(() => new h.constructor(), TypeError);
    // Invalid receiver on Hasher methods
    assert.throws(() => h.update.call({}, 'a'), TypeError);
    assert.throws(() => h.digest.call({}), TypeError);
    assert.throws(() => h.digestHex.call({}), TypeError);
    assert.throws(() => h.digestBytes.call({}), TypeError);
    assert.throws(() => h.reset.call({}), TypeError);
    assert.throws(() => h.clone.call({}), TypeError);
  }

  // Cross-class Hasher receiver mismatch must throw TypeError (napi_type_tag protection)
  {
    const h32 = xxh32.createHasher();
    const h64 = xxh64.createHasher();
    const h3 = xxh3.createHasher();
    const h128 = xxh128.createHasher();
    assert.throws(() => h3.update.call(h32, 'a'), TypeError);
    assert.throws(() => h32.digest.call(h64), TypeError);
    assert.throws(() => h128.clone.call(h3), TypeError);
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
    // Boundary valid seeds
    assert.equal(typeof algo.withSeed(0).hash('a'), 'bigint');
    assert.equal(typeof algo.withSeed(Number.MAX_SAFE_INTEGER).hash('a'), 'bigint');
    assert.equal(typeof algo.withSeed((1n << 64n) - 1n).hash('a'), 'bigint');
  }

  // Secret validation
  for (const algo of [xxh3, xxh128]) {
    assert.throws(() => algo.withSecret(), TypeError);
    assert.throws(() => algo.withSecret('a'.repeat(200)), TypeError);
    assert.throws(() => algo.withSecret(Buffer.alloc(135)), RangeError);
    assert.throws(() => algo.withSecret(Buffer.alloc(136), -1n), RangeError);
    assert.throws(() => algo.withSecret(Buffer.alloc(136), '0'), TypeError);
    // Exact minimum length (136 bytes) succeeds
    assert.equal(typeof algo.withSecret(Buffer.alloc(136)).hash('test'), 'bigint');
  }

  // Raw native binding defensive validation (corrupted state buffers, invalid sliceLen, Float16Array)
  {
    const loadBinding = require(path.join(path.dirname(require.resolve(ENTRY)), 'lib', 'load-binding.cjs'));
    const raw = loadBinding();
    const out16 = new Uint8Array(16);

    // Undersized / detached / non-ArrayBuffer states rejected
    const detachedState = new ArrayBuffer(raw.stateSize3);
    structuredClone(detachedState, { transfer: [detachedState] });
    for (const name of ['xxh32', 'xxh64', 'xxh3', 'xxh128']) {
      const target = raw[name];
      for (const badState of [null, undefined, {}, new ArrayBuffer(4), detachedState]) {
        assert.throws(() => target.reset(badState), TypeError);
        assert.throws(() => target.update(badState, 'abc'), TypeError);
        assert.throws(() => target.digest(badState), TypeError);
        assert.throws(() => target.digestHex(badState), TypeError);
        assert.throws(() => target.digestInto(badState, out16), TypeError);
      }
      // Invalid slice length arguments rejected
      const buf = Buffer.from('abcdef');
      assert.throws(() => target.hash(buf, -1), RangeError);
      assert.throws(() => target.hash(buf, 1.5), RangeError);
      assert.throws(() => target.hash(buf, 7), RangeError);
      assert.throws(() => target.hash(buf, '2'), TypeError);
      // Direct raw long-string fallback (> INPUT_STACK_CAP) still hashes accurately
      const longStr = 'z'.repeat(400);
      assert.equal(target.hash(longStr), target.hash(Buffer.from(longStr)));
    }

    // Corrupted mutable counters inside ArrayBuffer state throw RangeError instead of OOB
    const bad32 = new ArrayBuffer(raw.stateSize32);
    new Uint8Array(bad32).fill(0xff);
    assert.throws(() => raw.xxh32.update(bad32, 'a'), RangeError);
    assert.throws(() => raw.xxh32.digest(bad32), RangeError);

    const bad64 = new ArrayBuffer(raw.stateSize64);
    new Uint8Array(bad64).fill(0xff);
    assert.throws(() => raw.xxh64.update(bad64, 'a'), RangeError);
    assert.throws(() => raw.xxh64.digest(bad64), RangeError);

    const bad3 = new ArrayBuffer(raw.stateSize3);
    new Uint8Array(bad3).fill(0xff);
    assert.throws(() => raw.xxh3.update(bad3, 'a'), RangeError);
    assert.throws(() => raw.xxh3.digest(bad3), RangeError);
    assert.throws(() => raw.xxh128.update(bad3, 'a'), RangeError);
    assert.throws(() => raw.xxh128.digest(bad3), RangeError);

    // Invalid secret buffers passed to raw xxh3/xxh128 callbacks
    for (const name of ['xxh3', 'xxh128']) {
      assert.throws(() => raw[name].hashSecret('abc', new Uint8Array(135)), RangeError);
      assert.throws(() => raw[name].hashSecret('abc', {}), TypeError);
    }

    // String boundary lengths around native/scratch (48) and scratch/Buffer.from (65536) + lone surrogates
    for (const str of [
      'a'.repeat(47),
      'a'.repeat(48),
      'a'.repeat(49),
      'a'.repeat(47) + '\uD800',
      'a'.repeat(48) + '\uD800',
      'a'.repeat(65536),
      'a'.repeat(65537),
      'é'.repeat(48),
      'é'.repeat(49),
      '🚀'.repeat(48),
    ]) {
      const expectedBuf = Buffer.from(str, 'utf8');
      for (const algo of ALL_ALGOS) {
        assert.equal(algo.hash(str), algo.hash(expectedBuf));
        assert.equal(algo.hashHex(str), algo.hashHex(expectedBuf));
        assert.equal(algo.withSeed(7).hash(str), algo.withSeed(7).hash(expectedBuf));
        assert.equal(algo.createHasher().update(str).digest(), algo.hash(expectedBuf));
      }
      assert.equal(xxh3.withSecret(secret).hash(str), xxh3.withSecret(secret).hash(expectedBuf));
    }

    // Float16Array input, secret, and output-rejection (Node 24+)
    if (typeof Float16Array === 'function') {
      const f16 = new Float16Array([1.5, -2.25, 3.5, 4.0]);
      const f16Bytes = new Uint8Array(f16.buffer, f16.byteOffset, f16.byteLength);
      for (const algo of ALL_ALGOS) {
        assert.equal(algo.hash(f16), algo.hash(f16Bytes));
        assert.throws(() => algo.hashInto('abc', f16), TypeError);
        assert.throws(() => algo.createHasher().digestInto(f16), TypeError);
      }
      const f16Secret = new Float16Array(80); // 160 bytes >= 136
      for (let i = 0; i < f16Secret.length; i++) f16Secret[i] = i;
      const f16SecretBytes = new Uint8Array(f16Secret.buffer, f16Secret.byteOffset, f16Secret.byteLength);
      assert.equal(
        xxh3.withSecret(f16Secret).hashHex('hello world'),
        xxh3.withSecret(f16SecretBytes).hashHex('hello world')
      );
    }
  }

  // ── 9. worker_threads safety ──
  console.log('9. worker_threads safety');
  const entryPath = JSON.stringify(require.resolve(ENTRY));
  await Promise.all(
    Array.from({ length: 4 }, (_, idx) => new Promise((resolve, reject) => {
      const worker = new Worker(`
        const assert = require('node:assert/strict');
        const { xxh32, xxh64, xxh3, xxh128 } = require(${entryPath});
        const sab = new SharedArrayBuffer(16);
        new Uint8Array(sab).fill(${idx + 1});
        const h = xxh3.withSeed(${idx}).createHasher().update(sab);
        assert.equal(h.clone().digestHex(), xxh3.withSeed(${idx}).hashHex(sab));
        assert.equal(xxh32.hash('worker'), xxh32.createHasher().update('worker').digest());
        assert.equal(xxh64.hash('worker'), xxh64.createHasher().update('worker').digest());
        assert.equal(xxh128.hash('worker'), xxh128.createHasher().update('worker').digest());
      `, { eval: true });
      worker.on('error', reject);
      worker.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Worker exited with code ${code}`));
      });
    }))
  );

  console.log('\nAll v3 tests passed.');
}

runTests().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
