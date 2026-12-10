import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import addon, { XXHash32, XXHash64, XXHash3, XXHash128 } from 'xxhash-addon';

const require = createRequire(import.meta.url);
assert.equal(addon, require('xxhash-addon'));
assert.deepEqual({ XXHash32, XXHash64, XXHash3, XXHash128 }, addon);
const { XXHash3: dynamicHash } = await import('xxhash-addon');
assert.equal(dynamicHash, XXHash3);

// Legacy v2.1.2 API
assert.equal(XXHash3.hash(Buffer.alloc(0)).toString('hex'), '2d06800538d394c2');

// Additive v2.2 API
assert.equal(XXHash32.byteLength, 4);
assert.equal(XXHash64.byteLength, 8);
assert.equal(XXHash3.byteLength, 8);
assert.equal(XXHash128.byteLength, 16);

assert.equal(XXHash3.hashHex(''), '2d06800538d394c2');
assert.equal(XXHash3.hashInt(''), 0x2d06800538d394c2n);
assert.equal(XXHash3.hashHex('hello'), XXHash3.hash(Buffer.from('hello')).toString('hex'));

const out = new Uint8Array(16);
assert.equal(XXHash128.hashInto('hello', out), out);
assert.equal(Buffer.from(out).toString('hex'), XXHash128.hashHex('hello'));

const seeded = XXHash3.withSeed(42n);
assert.equal(seeded.hashHex('hello'), seeded.createHasher().update('hello').digestHex());
assert.equal(await seeded.hashStreamHex(['hel', 'lo']), seeded.hashHex('hello'));
