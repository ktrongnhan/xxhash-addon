'use strict';

const loadBinding = require('./lib/load-binding.cjs');
const binding = loadBinding();
const { allocUnsafe, from: bufferFrom } = Buffer;

// Short strings (<= 96 UTF-16 units) go straight into the C stack buffer with
// zero JS allocation. Longer strings use Node's simdutf-backed Buffer.from.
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

async function consumeStream(createHasher, stream) {
  const hasher = createHasher();
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher;
}

function buildHashFunction(name, byteLength, raw) {
  const rawHash = raw.hash;
  const rawHashHex = raw.hashHex;
  const rawHashInto = raw.hashInto;
  const rawCreateHasher = raw.createHasher;

  function hash(input) {
    if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
      return rawHash(bufferFrom(input, 'utf8'));
    }
    return rawHash(input);
  }

  function hashHex(input) {
    if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
      return rawHashHex(bufferFrom(input, 'utf8'));
    }
    return rawHashHex(input);
  }

  function hashInto(input, out, offset) {
    const src = typeof input === 'string' && input.length > STR_SIMD_THRESHOLD
      ? bufferFrom(input, 'utf8')
      : input;
    return offset === undefined
      ? rawHashInto(src, out)
      : rawHashInto(src, out, offset);
  }

  function hashBytes(input) {
    const src = typeof input === 'string' && input.length > STR_SIMD_THRESHOLD
      ? bufferFrom(input, 'utf8')
      : input;
    return rawHashInto(src, allocUnsafe(byteLength));
  }

  function createHasher() {
    return rawCreateHasher();
  }

  async function hashStream(stream) {
    return (await consumeStream(createHasher, stream)).digest();
  }

  async function hashStreamHex(stream) {
    return (await consumeStream(createHasher, stream)).digestHex();
  }

  async function hashStreamBytes(stream) {
    return (await consumeStream(createHasher, stream)).digestBytes();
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

function buildBoundHashFunction(name, byteLength, raw, cfgExt) {
  const boundHash = raw.boundHash;
  const boundHashHex = raw.boundHashHex;
  const boundHashInto = raw.boundHashInto;
  const boundCreateHasher = raw.boundCreateHasher;

  // Every unbound closure references `cfgExt` directly so the native config
  // finalizer stays alive even if callers destructure individual methods.
  function hash(input) {
    if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
      return boundHash(cfgExt, bufferFrom(input, 'utf8'));
    }
    return boundHash(cfgExt, input);
  }

  function hashHex(input) {
    if (typeof input === 'string' && input.length > STR_SIMD_THRESHOLD) {
      return boundHashHex(cfgExt, bufferFrom(input, 'utf8'));
    }
    return boundHashHex(cfgExt, input);
  }

  function hashInto(input, out, offset) {
    const src = typeof input === 'string' && input.length > STR_SIMD_THRESHOLD
      ? bufferFrom(input, 'utf8')
      : input;
    return offset === undefined
      ? boundHashInto(cfgExt, src, out)
      : boundHashInto(cfgExt, src, out, offset);
  }

  function hashBytes(input) {
    const src = typeof input === 'string' && input.length > STR_SIMD_THRESHOLD
      ? bufferFrom(input, 'utf8')
      : input;
    return boundHashInto(cfgExt, src, allocUnsafe(byteLength));
  }

  function createHasher() {
    return boundCreateHasher(cfgExt);
  }

  async function hashStream(stream) {
    return (await consumeStream(createHasher, stream)).digest();
  }

  async function hashStreamHex(stream) {
    return (await consumeStream(createHasher, stream)).digestHex();
  }

  async function hashStreamBytes(stream) {
    return (await consumeStream(createHasher, stream)).digestBytes();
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
    return buildBoundHashFunction(name, byteLength, raw, nativeWithSeed(seed));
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
    return buildBoundHashFunction(
      name,
      byteLength,
      raw,
      nativeWithSecret(secret, seed),
    );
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
