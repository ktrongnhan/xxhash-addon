'use strict';

const assert = require('node:assert/strict');
const addon = require('xxhash-addon');
const { XXHash32, XXHash64, XXHash3, XXHash128 } = require('xxhash-addon');

async function main() {
  // Verify default object and destructured CJS require identity
  assert.deepEqual(Object.keys(addon).sort(), ['XXHash128', 'XXHash3', 'XXHash32', 'XXHash64']);
  assert.equal(addon.XXHash32, XXHash32);
  assert.equal(addon.XXHash64, XXHash64);
  assert.equal(addon.XXHash3, XXHash3);
  assert.equal(addon.XXHash128, XXHash128);

  // Verify dynamic ESM import() from CommonJS
  const dyn = await import('xxhash-addon');
  assert.equal(dyn.XXHash32, XXHash32, 'dynamic import().XXHash32 must match require()');
  assert.equal(dyn.XXHash64, XXHash64, 'dynamic import().XXHash64 must match require()');
  assert.equal(dyn.XXHash3, XXHash3, 'dynamic import().XXHash3 must match require()');
  assert.equal(dyn.XXHash128, XXHash128, 'dynamic import().XXHash128 must match require()');
  assert.equal(dyn.default, addon, 'dynamic import().default must match CJS module.exports');

  // Verify upstream ground-truth digests across all 4 algorithms & v2.2 APIs
  assert.equal(XXHash32.byteLength, 4);
  assert.equal(XXHash64.byteLength, 8);
  assert.equal(XXHash3.byteLength, 8);
  assert.equal(XXHash128.byteLength, 16);

  assert.equal(XXHash32.hashHex(Buffer.alloc(0)), '02cc5d05');
  assert.equal(XXHash32.hashInt(Buffer.alloc(0)), 0x02cc5d05);
  assert.equal(XXHash32.hash(Buffer.alloc(0)).toString('hex'), '02cc5d05');

  assert.equal(XXHash64.hashHex(Buffer.alloc(0)), 'ef46db3751d8e999');
  assert.equal(XXHash64.hashInt(Buffer.alloc(0)), 0xef46db3751d8e999n);

  assert.equal(XXHash3.hashHex(Buffer.alloc(0)), '2d06800538d394c2');
  assert.equal(XXHash3.hashInt(Buffer.alloc(0)), 0x2d06800538d394c2n);
  assert.equal(XXHash3.withSeed(11400714785074694797n).hashHex(''), 'a8a6b918b2f0364a');

  assert.equal(XXHash128.hashHex(Buffer.alloc(0)), '99aa06d3014798d86001c324468d497f');
  assert.equal(XXHash128.hashInt(Buffer.alloc(0)), 0x99aa06d3014798d86001c324468d497fn);

  // Streaming, clone, reset, secret, secretAndSeed, hashStreamHex, UTF-8, SAB, Float16Array
  const secret = new Uint8Array(192).fill(0x5a);
  const seeded = XXHash3.withSeed(42n);
  const payload = 'hello consumer CJS 🚀 日本語 café';
  assert.equal(seeded.hashHex(payload), seeded.createHasher().update('hello consumer ').update('CJS 🚀 日本語 café').digestHex());
  assert.equal(await seeded.hashStreamHex(['hello consumer ', Buffer.from('CJS 🚀 日本語 café')]), seeded.hashHex(payload));

  const wss = XXHash128.withSecretAndSeed(secret, 7n);
  const big = 'x'.repeat(500);
  const h = wss.createHasher().update(big.slice(0, 100));
  const c = h.clone();
  assert.equal(h.update(big.slice(100)).digestHex(), wss.hashHex(big));
  assert.equal(c.update(big.slice(100)).digestHex(), wss.hashHex(big));
  assert.equal(h.reset().update(big).digestHex(), wss.hashHex(big));

  const sab = new SharedArrayBuffer(16);
  new Uint8Array(sab).set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  assert.equal(XXHash3.hashHex(sab), XXHash3.hashHex(new Uint8Array(sab)));

  if (typeof Float16Array === 'function') {
    const f16 = new Float16Array([1.5, -2.25, 3.5, 4.0]);
    const f16Bytes = new Uint8Array(f16.buffer, f16.byteOffset, f16.byteLength);
    for (const Cls of [XXHash32, XXHash64, XXHash3, XXHash128]) {
      assert.equal(Cls.hashHex(f16), Cls.hashHex(f16Bytes), `${Cls.name} Float16Array mismatch`);
    }
  }

  console.log('CJS consumer import & API checks passed.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
