'use strict';

const loadBinding = require('./lib/load-binding.cjs');
const binding = loadBinding();
const { allocUnsafe, from: bufferFrom } = Buffer;

// Short strings (<= 96 UTF-16 units) go straight into the C stack buffer with
// zero JS allocation. Longer strings use Node's simdutf-backed Buffer.from
// (2.5-4x faster than N-API's scalar UTF-8 transcode loop).
const STR_SIMD_THRESHOLD = 96;

function enhanceHasherPrototype(HasherCtor, byteLength) {
  const nativeUpdate = HasherCtor.prototype.update;
  const nativeDigestInto = HasherCtor.prototype.digestInto;

  Object.defineProperty(HasherCtor.prototype, 'update', {
    value: function update(input) {
      if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
        return nativeUpdate.call(this, bufferFrom(input, 'utf8'));
      }
      return nativeUpdate.call(this, input);
    },
    writable: true,
    configurable: true,
  });

  Object.defineProperty(HasherCtor.prototype, 'digestBytes', {
    value: function digestBytes() {
      return nativeDigestInto.call(this, allocUnsafe(byteLength));
    },
    writable: true,
    configurable: true,
  });
}

function buildHashFunction(name, byteLength, raw) {
  const nativeHash = raw.hash;
  const nativeHashHex = raw.hashHex;
  const nativeHashInto = raw.hashInto;
  const createHasher = raw.createHasher;

  function hash(input) {
    if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
      return nativeHash(bufferFrom(input, 'utf8'));
    }
    return nativeHash(input);
  }

  function hashHex(input) {
    if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
      return nativeHashHex(bufferFrom(input, 'utf8'));
    }
    return nativeHashHex(input);
  }

  function hashInto(input, out, offset) {
    const src = typeof input === 'string' && input.length > STR_SIMD_THRESHOLD
      ? bufferFrom(input, 'utf8')
      : input;
    return offset === undefined
      ? nativeHashInto(src, out)
      : nativeHashInto(src, out, offset);
  }

  function hashBytes(input) {
    const src = typeof input === 'string' && input.length > STR_SIMD_THRESHOLD
      ? bufferFrom(input, 'utf8')
      : input;
    return nativeHashInto(src, allocUnsafe(byteLength));
  }

  async function hashStream(stream) {
    const hasher = createHasher();
    for await (const chunk of stream) {
      hasher.update(chunk);
    }
    return hasher.digest();
  }

  async function hashStreamHex(stream) {
    const hasher = createHasher();
    for await (const chunk of stream) {
      hasher.update(chunk);
    }
    return hasher.digestHex();
  }

  async function hashStreamBytes(stream) {
    const hasher = createHasher();
    for await (const chunk of stream) {
      hasher.update(chunk);
    }
    return hasher.digestBytes();
  }

  return Object.freeze({
    name,
    byteLength,
    hash,
    hashHex,
    hashBytes,
    hashInto,
    hashStream,
    hashStreamHex,
    hashStreamBytes,
    createHasher,
  });
}

function buildAlgorithm(name, byteLength, raw, supportsSecret) {
  enhanceHasherPrototype(raw.Hasher, byteLength);

  const base = buildHashFunction(name, byteLength, raw);
  const nativeWithSeed = raw.withSeed;

  function withSeed(seed) {
    return buildHashFunction(name, byteLength, nativeWithSeed(seed));
  }

  if (!supportsSecret) {
    return Object.freeze({
      name: base.name,
      byteLength: base.byteLength,
      hash: base.hash,
      hashHex: base.hashHex,
      hashBytes: base.hashBytes,
      hashInto: base.hashInto,
      hashStream: base.hashStream,
      hashStreamHex: base.hashStreamHex,
      hashStreamBytes: base.hashStreamBytes,
      createHasher: base.createHasher,
      withSeed,
    });
  }

  const nativeWithSecret = raw.withSecret;

  function withSecret(secret, seed) {
    return buildHashFunction(name, byteLength, nativeWithSecret(secret, seed));
  }

  return Object.freeze({
    name: base.name,
    byteLength: base.byteLength,
    hash: base.hash,
    hashHex: base.hashHex,
    hashBytes: base.hashBytes,
    hashInto: base.hashInto,
    hashStream: base.hashStream,
    hashStreamHex: base.hashStreamHex,
    hashStreamBytes: base.hashStreamBytes,
    createHasher: base.createHasher,
    withSeed,
    withSecret,
  });
}

const xxh32 = buildAlgorithm('xxh32', 4, binding.xxh32, false);
const xxh64 = buildAlgorithm('xxh64', 8, binding.xxh64, false);
const xxh3 = buildAlgorithm('xxh3', 8, binding.xxh3, true);
const xxh128 = buildAlgorithm('xxh128', 16, binding.xxh128, true);

module.exports = Object.freeze({
  xxh32,
  xxh64,
  xxh3,
  xxh128,
});
