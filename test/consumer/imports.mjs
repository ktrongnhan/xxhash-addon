import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import addon, { xxh32, xxh64, xxh3, xxh128 } from 'xxhash-addon';

const require = createRequire(import.meta.url);
const cjs = require('xxhash-addon');
assert.equal(addon, cjs);
assert.deepEqual({ xxh32, xxh64, xxh3, xxh128 }, addon);
const { xxh3: dynamicXXH3 } = await import('xxhash-addon');
assert.equal(dynamicXXH3, xxh3);
assert.equal(xxh3.hashHex(Buffer.alloc(0)), '2d06800538d394c2');
assert.equal(xxh3.hash(Buffer.alloc(0)), 0x2d06800538d394c2n);
assert.equal(xxh32.hash('hello'), xxh32.createHasher().update('hello').digest());
