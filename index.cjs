'use strict';

const loadBinding = require('./lib/load-binding.cjs');
const binding = loadBinding();
const { allocUnsafe, from: bufferFrom } = Buffer;
const { copySecret, stateSize32, stateSize64, stateSize3 } = binding;

// Short strings (<= 48 UTF-16 units) go directly into the C stack buffer with
// zero JS overhead. Medium strings (49..65536 UTF-16 units) encode via simdutf
// into a lazily allocated, reused 192 KiB scratch Buffer and pass (scratch, len)
// to native C with zero allocation. Very large strings use Buffer.from.
const STR_NATIVE_THRESHOLD = 48;
const STR_SCRATCH_MAX_UNITS = 65536;
const STR_SCRATCH_BYTES = STR_SCRATCH_MAX_UNITS * 3;
let strScratch = null;

function getStrScratch() {
  if (strScratch === null) {
    strScratch = allocUnsafe(STR_SCRATCH_BYTES);
  }
  return strScratch;
}

const MAX_U32 = 0xffffffff;
const MAX_U64 = 0xffffffffffffffffn;

function validateSeed32(seed) {
  if (typeof seed !== 'number') {
    throw new TypeError('Seed must be a number');
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_U32) {
    throw new RangeError('Seed must be an integer in range 0..4294967295');
  }
  return seed;
}

function validateSeed64(seed) {
  if (typeof seed === 'bigint') {
    if (seed < 0n || seed > MAX_U64) {
      throw new RangeError('BigInt seed must be in range 0..2^64-1');
    }
    return seed;
  }
  if (typeof seed === 'number') {
    if (!Number.isSafeInteger(seed) || seed < 0) {
      throw new RangeError('Numeric seed must be a safe non-negative integer (0..2^53-1)');
    }
    return BigInt(seed);
  }
  throw new TypeError('Seed must be a bigint or number');
}

function makeHasherClass(byteLength, stateSize, raw, supportsSecret) {
  const rawReset = raw.reset;
  const rawUpdate = raw.update;
  const rawDigest = raw.digest;
  const rawDigestHex = raw.digestHex;
  const rawDigestInto = raw.digestInto;
  const rawCloneState = raw.cloneState || null;
  const INTERNAL = Symbol('xxhash-hasher-internal');

  class Hasher {
    #state;
    #seed;
    #secret;

    constructor(token, seed, secret, cloneFrom) {
      if (token !== INTERNAL) {
        throw new TypeError('Illegal constructor; use createHasher()');
      }
      const state = new ArrayBuffer(stateSize);
      this.#state = state;
      this.#seed = seed;
      this.#secret = secret;
      if (cloneFrom !== null) {
        if (rawCloneState !== null) {
          rawCloneState(cloneFrom, state);
        } else {
          new Uint8Array(state).set(new Uint8Array(cloneFrom));
        }
      } else if (supportsSecret) {
        rawReset(state, seed, secret);
      } else {
        rawReset(state, seed);
      }
    }

    update(input) {
      const state = this.#state;
      const secret = this.#secret;
      if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
        if (input.length <= STR_SCRATCH_MAX_UNITS) {
          const scratch = getStrScratch();
          const len = scratch.write(input, 0, 'utf8');
          if (supportsSecret) {
            rawUpdate(state, scratch, secret, len);
          } else {
            rawUpdate(state, scratch, len);
          }
          return this;
        }
        input = bufferFrom(input, 'utf8');
      }
      if (secret === undefined) {
        rawUpdate(state, input);
      } else {
        rawUpdate(state, input, secret);
      }
      return this;
    }

    digest() {
      const secret = this.#secret;
      return secret === undefined
        ? rawDigest(this.#state)
        : rawDigest(this.#state, secret);
    }

    digestHex() {
      const secret = this.#secret;
      return secret === undefined
        ? rawDigestHex(this.#state)
        : rawDigestHex(this.#state, secret);
    }

    digestBytes() {
      const out = allocUnsafe(byteLength);
      const secret = this.#secret;
      return secret === undefined
        ? rawDigestInto(this.#state, out)
        : rawDigestInto(this.#state, out, 0, secret);
    }

    digestInto(out, offset) {
      const secret = this.#secret;
      if (secret === undefined) {
        return offset === undefined
          ? rawDigestInto(this.#state, out)
          : rawDigestInto(this.#state, out, offset);
      }
      return rawDigestInto(this.#state, out, offset, secret);
    }

    reset() {
      if (supportsSecret) {
        rawReset(this.#state, this.#seed, this.#secret);
      } else {
        rawReset(this.#state, this.#seed);
      }
      return this;
    }

    clone() {
      return new Hasher(INTERNAL, this.#seed, this.#secret, this.#state);
    }
  }

  Object.defineProperty(Hasher.prototype, 'byteLength', {
    value: byteLength,
    enumerable: true,
    writable: false,
    configurable: false,
  });

  return (seed, secret) => new Hasher(INTERNAL, seed, secret, null);
}

async function consumeStream(createHasher, stream) {
  const hasher = createHasher();
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher;
}

function buildDefaultHashFunction(name, byteLength, raw, newHasher) {
  const rawHash = raw.hash;
  const rawHashHex = raw.hashHex;
  const rawHashInto = raw.hashInto;

  function hash(input) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHash(scratch, scratch.write(input, 0, 'utf8'));
      }
      return rawHash(bufferFrom(input, 'utf8'));
    }
    return rawHash(input);
  }

  function hashHex(input) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashHex(scratch, scratch.write(input, 0, 'utf8'));
      }
      return rawHashHex(bufferFrom(input, 'utf8'));
    }
    return rawHashHex(input);
  }

  function hashInto(input, out, offset) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashInto(scratch, out, offset, scratch.write(input, 0, 'utf8'));
      }
      const buf = bufferFrom(input, 'utf8');
      return offset === undefined
        ? rawHashInto(buf, out)
        : rawHashInto(buf, out, offset);
    }
    return offset === undefined
      ? rawHashInto(input, out)
      : rawHashInto(input, out, offset);
  }

  function hashBytes(input) {
    const out = allocUnsafe(byteLength);
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashInto(scratch, out, 0, scratch.write(input, 0, 'utf8'));
      }
      return rawHashInto(bufferFrom(input, 'utf8'), out);
    }
    return rawHashInto(input, out);
  }

  function createHasher() {
    return newHasher(undefined, undefined);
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

function buildSeededHashFunction(name, byteLength, raw, newHasher, seed) {
  const rawHashSeeded = raw.hashSeeded;
  const rawHashHexSeeded = raw.hashHexSeeded;
  const rawHashIntoSeeded = raw.hashIntoSeeded;

  function hash(input) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashSeeded(scratch, seed, scratch.write(input, 0, 'utf8'));
      }
      return rawHashSeeded(bufferFrom(input, 'utf8'), seed);
    }
    return rawHashSeeded(input, seed);
  }

  function hashHex(input) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashHexSeeded(scratch, seed, scratch.write(input, 0, 'utf8'));
      }
      return rawHashHexSeeded(bufferFrom(input, 'utf8'), seed);
    }
    return rawHashHexSeeded(input, seed);
  }

  function hashInto(input, out, offset) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashIntoSeeded(scratch, seed, out, offset, scratch.write(input, 0, 'utf8'));
      }
      const buf = bufferFrom(input, 'utf8');
      return offset === undefined
        ? rawHashIntoSeeded(buf, seed, out)
        : rawHashIntoSeeded(buf, seed, out, offset);
    }
    return offset === undefined
      ? rawHashIntoSeeded(input, seed, out)
      : rawHashIntoSeeded(input, seed, out, offset);
  }

  function hashBytes(input) {
    const out = allocUnsafe(byteLength);
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashIntoSeeded(scratch, seed, out, 0, scratch.write(input, 0, 'utf8'));
      }
      return rawHashIntoSeeded(bufferFrom(input, 'utf8'), seed, out);
    }
    return rawHashIntoSeeded(input, seed, out);
  }

  function createHasher() {
    return newHasher(seed, undefined);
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

function buildSecretHashFunction(name, byteLength, raw, newHasher, secret, seed) {
  const rawHashSecret = raw.hashSecret;
  const rawHashHexSecret = raw.hashHexSecret;
  const rawHashIntoSecret = raw.hashIntoSecret;

  function hash(input) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashSecret(scratch, secret, seed, scratch.write(input, 0, 'utf8'));
      }
      return rawHashSecret(bufferFrom(input, 'utf8'), secret, seed);
    }
    return rawHashSecret(input, secret, seed);
  }

  function hashHex(input) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashHexSecret(scratch, secret, seed, scratch.write(input, 0, 'utf8'));
      }
      return rawHashHexSecret(bufferFrom(input, 'utf8'), secret, seed);
    }
    return rawHashHexSecret(input, secret, seed);
  }

  function hashInto(input, out, offset) {
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashIntoSecret(scratch, secret, seed, out, offset, scratch.write(input, 0, 'utf8'));
      }
      return rawHashIntoSecret(bufferFrom(input, 'utf8'), secret, seed, out, offset);
    }
    return rawHashIntoSecret(input, secret, seed, out, offset);
  }

  function hashBytes(input) {
    const out = allocUnsafe(byteLength);
    if (typeof input === 'string' && input.length > STR_NATIVE_THRESHOLD) {
      if (input.length <= STR_SCRATCH_MAX_UNITS) {
        const scratch = getStrScratch();
        return rawHashIntoSecret(scratch, secret, seed, out, 0, scratch.write(input, 0, 'utf8'));
      }
      return rawHashIntoSecret(bufferFrom(input, 'utf8'), secret, seed, out, 0);
    }
    return rawHashIntoSecret(input, secret, seed, out, 0);
  }

  function createHasher() {
    return newHasher(seed, secret);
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

function buildAlgorithm(name, byteLength, stateSize, raw, is32, supportsSecret) {
  const newHasher = makeHasherClass(byteLength, stateSize, raw, supportsSecret);
  const base = buildDefaultHashFunction(name, byteLength, raw, newHasher);

  function withSeed(seed) {
    const validated = is32 ? validateSeed32(seed) : validateSeed64(seed);
    return buildSeededHashFunction(name, byteLength, raw, newHasher, validated);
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

  function withSecret(secret, seed) {
    const secretCopy = copySecret(secret);
    const validatedSeed = seed === undefined ? undefined : validateSeed64(seed);
    return buildSecretHashFunction(name, byteLength, raw, newHasher, secretCopy, validatedSeed);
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

const xxh32 = buildAlgorithm('xxh32', 4, stateSize32, binding.xxh32, true, false);
const xxh64 = buildAlgorithm('xxh64', 8, stateSize64, binding.xxh64, false, false);
const xxh3 = buildAlgorithm('xxh3', 8, stateSize3, binding.xxh3, false, true);
const xxh128 = buildAlgorithm('xxh128', 16, stateSize3, binding.xxh128, false, true);

module.exports = Object.freeze({
  xxh32,
  xxh64,
  xxh3,
  xxh128,
});
