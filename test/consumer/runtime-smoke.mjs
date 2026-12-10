import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { XXHash32, XXHash64, XXHash3, XXHash128 } = require('../../xxhash-addon.js');

const payload = 'hello runtime smoke test 🚀 日本語 café';
const payloadBuf = Buffer.from(payload, 'utf8');

for (const [name, Cls, width] of [
  ['XXHash32', XXHash32, 4],
  ['XXHash64', XXHash64, 8],
  ['XXHash3', XXHash3, 8],
  ['XXHash128', XXHash128, 16]
]) {
  assert.equal(Cls.byteLength, width, `${name}.byteLength`);
  const buf = Cls.hash(payloadBuf);
  const hex = Cls.hashHex(payload);
  const intVal = Cls.hashInt(payload);
  const out = new Uint8Array(width);
  assert.equal(Cls.hashInto(payload, out), out);

  assert.equal(buf.length, width);
  assert.equal(buf.toString('hex'), hex);
  assert.equal(Buffer.from(out).toString('hex'), hex);
  assert.equal(intVal.toString(16).padStart(width * 2, '0'), hex);

  // Streaming + clone + reset
  const h = new Cls().update(payload.slice(0, 10));
  const c = h.clone();
  h.update(payload.slice(10));
  assert.equal(h.digestHex(), hex);
  c.update(payload.slice(10));
  assert.equal(c.digestHex(), hex);
  h.reset().update(payloadBuf);
  assert.equal(h.digestHex(), hex);

  // Seeded facade + stream
  const seeded = Cls.withSeed(12345);
  const streamHex = await seeded.hashStreamHex([payload.slice(0, 12), Buffer.from(payload.slice(12))]);
  assert.equal(streamHex, seeded.hashHex(payload));
}

// Secret + SecretAndSeed + SharedArrayBuffer + long string (> 65536 chars)
const secret = new Uint8Array(192).fill(0x5a);
const longStr = 'x'.repeat(70000);
assert.equal(
  XXHash3.withSecret(secret).hashHex(longStr),
  XXHash3.withSecret(secret).hashHex(Buffer.from(longStr))
);
assert.equal(
  XXHash128.withSecretAndSeed(secret, 99n).hashHex(longStr),
  XXHash128.withSecretAndSeed(secret, 99n).createHasher().update(longStr).digestHex()
);

const sab = new SharedArrayBuffer(16);
new Uint8Array(sab).set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
assert.equal(XXHash3.hashHex(sab), XXHash3.hashHex(new Uint8Array(sab)));

console.log('Runtime smoke test passed.');
