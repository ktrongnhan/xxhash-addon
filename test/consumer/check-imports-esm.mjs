import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';

import addonDefault from 'xxhash-addon';
import { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';
import addonCombined, { XXHash3 as XXH3Alias } from 'xxhash-addon';
import * as addonNS from 'xxhash-addon';

// Verify all ESM import styles resolve identically with zero dual-package hazard
assert.equal(addonDefault, addonCombined, 'default imports must be identical');
assert.equal(addonDefault.XXHash32, XXHash32, 'default.XXHash32 === named XXHash32');
assert.equal(addonDefault.XXHash64, XXHash64, 'default.XXHash64 === named XXHash64');
assert.equal(addonDefault.XXHash3, XXHash3, 'default.XXHash3 === named XXHash3');
assert.equal(addonDefault.XXHash128, XXHash128, 'default.XXHash128 === named XXHash128');
assert.equal(XXH3Alias, XXHash3, 'combined default + named alias');

assert.equal(addonNS.XXHash32, XXHash32, 'namespace.XXHash32 === named XXHash32');
assert.equal(addonNS.XXHash64, XXHash64, 'namespace.XXHash64 === named XXHash64');
assert.equal(addonNS.XXHash3, XXHash3, 'namespace.XXHash3 === named XXHash3');
assert.equal(addonNS.XXHash128, XXHash128, 'namespace.XXHash128 === named XXHash128');
assert.equal(addonNS.default, addonDefault, 'namespace.default === default');

// Verify dynamic import()
const dyn = await import('xxhash-addon');
assert.equal(dyn.XXHash32, XXHash32, 'dynamic import().XXHash32');
assert.equal(dyn.XXHash64, XXHash64, 'dynamic import().XXHash64');
assert.equal(dyn.XXHash3, XXHash3, 'dynamic import().XXHash3');
assert.equal(dyn.XXHash128, XXHash128, 'dynamic import().XXHash128');
assert.equal(dyn.default, addonDefault, 'dynamic import().default');

// Verify createRequire() CJS interop from ESM
const require = createRequire(import.meta.url);
const cjs = require('xxhash-addon');
assert.equal(cjs, addonDefault, 'createRequire() must match ESM default export');
assert.equal(cjs.XXHash3, XXHash3, 'createRequire().XXHash3 === ESM named XXHash3');

// Verify upstream ground-truth digests across all 4 algorithms & v2.2 APIs
assert.equal(XXHash32.byteLength, 4);
assert.equal(XXHash64.byteLength, 8);
assert.equal(XXHash3.byteLength, 8);
assert.equal(XXHash128.byteLength, 16);

assert.equal(XXHash32.hashHex(Buffer.alloc(0)), '02cc5d05');
assert.equal(XXHash32.hashInt(Buffer.alloc(0)), 0x02cc5d05);
assert.equal(XXHash64.hashHex(Buffer.alloc(0)), 'ef46db3751d8e999');
assert.equal(XXHash64.hashInt(Buffer.alloc(0)), 0xef46db3751d8e999n);
assert.equal(XXHash3.hashHex(Buffer.alloc(0)), '2d06800538d394c2');
assert.equal(XXHash3.hashInt(Buffer.alloc(0)), 0x2d06800538d394c2n);
assert.equal(XXHash3.withSeed(11400714785074694797n).hashHex(''), 'a8a6b918b2f0364a');
assert.equal(XXHash128.hashHex(Buffer.alloc(0)), '99aa06d3014798d86001c324468d497f');
assert.equal(XXHash128.hashInt(Buffer.alloc(0)), 0x99aa06d3014798d86001c324468d497fn);

const secret = new Uint8Array(192).fill(0x5a);
const seeded = XXHash3.withSeed(42n);
const payload = 'hello consumer ESM 🚀 日本語 café';
assert.equal(seeded.hashHex(payload), seeded.createHasher().update('hello consumer ').update('ESM 🚀 日本語 café').digestHex());
assert.equal(await seeded.hashStreamHex(['hello consumer ', Buffer.from('ESM 🚀 日本語 café')]), seeded.hashHex(payload));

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

console.log('ESM consumer import & API checks passed.');
