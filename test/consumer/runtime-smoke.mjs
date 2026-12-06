import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import process from 'node:process';
import addon, { xxh32, xxh64, xxh3, xxh128 } from 'xxhash-addon';

const require = createRequire(import.meta.url);
const cjs = require('xxhash-addon');
assert.equal(addon, cjs);
assert.deepEqual({ xxh32, xxh64, xxh3, xxh128 }, addon);

const { xxh3: dynamicXXH3 } = await import('xxhash-addon');
assert.equal(dynamicXXH3, xxh3);

const runtimeName = process.versions.bun
  ? `bun ${process.versions.bun}`
  : process.versions.deno
    ? `deno ${process.versions.deno}`
    : `node ${process.version}`;

// Official empty vectors across all 4 algorithms
assert.equal(xxh32.hashHex(Buffer.alloc(0)), '02cc5d05');
assert.equal(xxh32.hash(Buffer.alloc(0)), 0x02cc5d05);
assert.equal(xxh64.hashHex(Buffer.alloc(0)), 'ef46db3751d8e999');
assert.equal(xxh64.hash(Buffer.alloc(0)), 0xef46db3751d8e999n);
assert.equal(xxh3.hashHex(Buffer.alloc(0)), '2d06800538d394c2');
assert.equal(xxh3.hash(Buffer.alloc(0)), 0x2d06800538d394c2n);
assert.equal(xxh128.hashHex(Buffer.alloc(0)), '99aa06d3014798d86001c324468d497f');
assert.equal(xxh128.hash(Buffer.alloc(0)), 0x99aa06d3014798d86001c324468d497fn);

// Official upstream sanity buffer (2243 bytes)
const sanity = Buffer.alloc(2243);
{
  let byteGen = 2654435761n;
  const PRIME64 = 11400714785074694797n;
  for (let i = 0; i < sanity.length; i++) {
    sanity[i] = Number((byteGen >> 56n) & 0xffn);
    byteGen = (byteGen * PRIME64) & 0xffffffffffffffffn;
  }
}
assert.equal(xxh32.hashHex(sanity.subarray(0, 222)), '5bd11dbd');
assert.equal(xxh64.hashHex(sanity.subarray(0, 222)), 'b641ae8cb691c174');
assert.equal(xxh3.hashHex(sanity.subarray(0, 2240)), '6e73a90539cf2948');
assert.equal(xxh128.hashHex(sanity.subarray(0, 2240)), 'ccb134fbfa7ce49d6e73a90539cf2948');

// Binary input types: Uint8Array, Int32Array, DataView, ArrayBuffer, SharedArrayBuffer
const ab = sanity.buffer.slice(sanity.byteOffset, sanity.byteOffset + 512);
const u8 = new Uint8Array(ab);
const i32 = new Int32Array(ab, 16, 32);
const dv = new DataView(ab, 8, 128);
const sab = new SharedArrayBuffer(512);
new Uint8Array(sab).set(u8);

for (const algo of [xxh32, xxh64, xxh3, xxh128]) {
  assert.equal(algo.hash(u8), algo.hash(ab));
  assert.equal(algo.hash(sab), algo.hash(u8));
  assert.equal(algo.hash(i32), algo.hash(u8.subarray(16, 144)));
  assert.equal(algo.hash(dv), algo.hash(u8.subarray(8, 136)));

  // hashBytes & hashInto
  const bytes = algo.hashBytes(u8);
  assert.equal(bytes.length, algo.byteLength);
  assert.equal(Buffer.from(bytes).toString('hex'), algo.hashHex(u8));

  const out = new Uint8Array(algo.byteLength + 8);
  assert.equal(algo.hashInto(u8, out, 4), out);
  assert.equal(Buffer.from(out.subarray(4, 4 + algo.byteLength)).toString('hex'), algo.hashHex(u8));

  // Strings: ASCII, Latin1, UTF-16 CJK, Emoji surrogate pairs, lone surrogate
  for (const s of ['hello world', 'é'.repeat(64), '日'.repeat(64), '🚀'.repeat(24), 'abc\uD800def']) {
    const utf8 = Buffer.from(s, 'utf8');
    assert.equal(algo.hash(s), algo.hash(utf8));
    assert.equal(algo.hashHex(s), algo.hashHex(utf8));
  }

  // Seeded + streaming + clone + reset + async stream
  const seeded = algo.withSeed(42);
  const h = seeded.createHasher();
  h.update(u8.subarray(0, 100)).update(u8.subarray(100, 300));
  const c = h.clone();
  h.update(u8.subarray(300));
  assert.equal(h.digest(), seeded.hash(u8));
  c.update(u8.subarray(300));
  assert.equal(c.digestHex(), seeded.hashHex(u8));
  h.reset().update('hello');
  assert.equal(h.digest(), seeded.hash('hello'));

  const streamed = await seeded.hashStream([u8.subarray(0, 200), u8.subarray(200)]);
  assert.equal(streamed, seeded.hash(u8));

  // Error contracts
  assert.throws(() => algo.hash(123), TypeError);
  assert.throws(() => algo.hashInto(u8, new Uint8Array(algo.byteLength - 1)), RangeError);
}

// withSecret & withSecretAndSeed (XXH3 & XXH128)
const secret = sanity.subarray(7, 7 + 192);
for (const algo of [xxh3, xxh128]) {
  const ws = algo.withSecret(secret);
  const wss = algo.withSecretAndSeed(secret, 42n);
  assert.equal(ws.hash(sanity), ws.createHasher().update(sanity.subarray(0, 500)).update(sanity.subarray(500)).digest());
  assert.equal(wss.hash(sanity), wss.createHasher().update(sanity.subarray(0, 500)).update(sanity.subarray(500)).digest());
  assert.throws(() => algo.withSecret(Buffer.alloc(135)), RangeError);
}

console.log(`Runtime smoke suite passed on ${runtimeName}.`);
