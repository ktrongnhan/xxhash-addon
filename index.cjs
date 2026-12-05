'use strict';

const loadBinding = require('./lib/load-binding.cjs');
const binding = loadBinding();
const { allocUnsafe, from: bufferFrom } = Buffer;
const isView = ArrayBuffer.isView;

const IS_V8_ENGINE = binding.engine === 'v8';
const V8_U64_VIA_OUT = IS_V8_ENGINE && binding.u64ViaOut === true;
const xxh128Out = IS_V8_ENGINE ? binding.xxh128Out : null;

// Algorithm IDs matching AddonAlgo enum in src/common/xxh_common.h
const ALGO_XXH32 = 0;
const ALGO_XXH64 = 1;
const ALGO_XXH3 = 2;
const ALGO_XXH128 = 3;

const MAX_U32 = 0xffffffff;
const MAX_U64 = 0xffffffffffffffffn;

// Shared 8 KiB output slab pinned once in native for hashBytes() / digestBytes()
const BYTES_POOL_SIZE = 8192;
let bytesPool = allocUnsafe(BYTES_POOL_SIZE);
let bytesPoolOffset = 0;
binding.setBytesPool(bytesPool);

function allocPoolOffset(width) {
  let off = bytesPoolOffset;
  if (off + width > BYTES_POOL_SIZE) {
    bytesPool = allocUnsafe(BYTES_POOL_SIZE);
    binding.setBytesPool(bytesPool);
    off = 0;
  }
  bytesPoolOffset = off + width;
  return off;
}

// Growable UTF-8 scratch buffer used ONLY by the pure N-API fallback engine
const NAPI_STR_SHORT_MAX = 24;
const NAPI_STR_SCRATCH_MAX_UNITS = 65536;
const NAPI_STR_SCRATCH_MAX_BYTES = NAPI_STR_SCRATCH_MAX_UNITS * 3;
let strScratch = null;
let strScratchCap = 0;

function writeStrToScratch(str) {
  const needed = str.length * 3;
  if (needed > strScratchCap) {
    let nextCap = strScratchCap || 4096;
    while (nextCap < needed) nextCap *= 2;
    if (nextCap > NAPI_STR_SCRATCH_MAX_BYTES) nextCap = NAPI_STR_SCRATCH_MAX_BYTES;
    strScratch = allocUnsafe(nextCap);
    strScratchCap = nextCap;
    binding.setStrScratch(strScratch);
  }
  return strScratch.write(str, 0, 'utf8');
}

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

function validateOffset(offset) {
  if (typeof offset !== 'number') {
    throw new TypeError('offset must be a non-negative integer');
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError('offset must be a non-negative integer');
  }
}

// =========================================================================
// Single monomorphic Hasher class shared across all 4 algorithms
// Avoids 4-class megamorphic IC degradation in V8.
// =========================================================================
const HASHER_TOKEN = Symbol('xxhash.hasher.token');
const HASHER_STATE = Symbol('xxhash.hasher.state');
const HASHER_ALGO = Symbol('xxhash.hasher.algo');
const HASHER_BYTE_LEN = Symbol('xxhash.hasher.byteLength');

const hasherOps = binding.hasher;
const hasherUpdateBin = hasherOps.updateBin;
const hasherUpdateStr = hasherOps.updateStr;
const hasherUpdateStrShort = hasherOps.updateStrShort;
const hasherUpdateScratch = hasherOps.updateScratch;
const hasherUpdateStrLong = hasherOps.updateStrLong;
const hasherDigest32 = hasherOps.digest32;
const hasherDigest64 = hasherOps.digest64;
const hasherDigest128 = hasherOps.digest128;
const hasherDigestHex = hasherOps.digestHex;
const hasherDigestInto = hasherOps.digestInto;
const hasherDigestToPool = hasherOps.digestToPool;
const hasherReset = hasherOps.reset;
const hasherClone = hasherOps.clone;

class Hasher {
  constructor(token, state, algo, byteLength) {
    if (token !== HASHER_TOKEN) {
      throw new TypeError('Illegal constructor; use createHasher()');
    }
    this[HASHER_STATE] = state;
    this[HASHER_ALGO] = algo;
    this[HASHER_BYTE_LEN] = byteLength;
  }

  get byteLength() {
    const len = this[HASHER_BYTE_LEN];
    if (len === undefined) throw new TypeError('Invalid Hasher receiver');
    return len;
  }

  update(input) {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    if (IS_V8_ENGINE) {
      if (typeof input === 'string') {
        hasherUpdateStr(state, input);
      } else {
        hasherUpdateBin(state, input);
      }
    } else if (typeof input === 'string') {
      const slen = input.length;
      if (slen <= NAPI_STR_SHORT_MAX) {
        hasherUpdateStrShort(state, input);
      } else if (slen <= NAPI_STR_SCRATCH_MAX_UNITS) {
        hasherUpdateScratch(state, writeStrToScratch(input));
      } else {
        hasherUpdateBin(state, bufferFrom(input, 'utf8'));
      }
    } else {
      hasherUpdateBin(state, input);
    }
    return this;
  }

  digest() {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    const algo = this[HASHER_ALGO];
    if (algo === ALGO_XXH3 || algo === ALGO_XXH64) {
      if (V8_U64_VIA_OUT) {
        hasherDigest64(state);
        return xxh128Out[0];
      }
      return hasherDigest64(state);
    }
    if (algo === ALGO_XXH32) return hasherDigest32(state);
    if (IS_V8_ENGINE) {
      hasherDigest128(state);
      return (xxh128Out[1] << 64n) | xxh128Out[0];
    }
    return hasherDigest128(state);
  }

  digestHex() {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    return hasherDigestHex(state);
  }

  digestBytes() {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    const width = this[HASHER_BYTE_LEN];
    const off = allocPoolOffset(width);
    const pool = bytesPool;
    hasherDigestToPool(state, off);
    return pool.subarray(off, off + width);
  }

  digestInto(out, offset = 0) {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    validateOffset(offset);
    hasherDigestInto(state, out, offset);
    return out;
  }

  reset() {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    hasherReset(state);
    return this;
  }

  clone() {
    const state = this[HASHER_STATE];
    if (state === undefined) throw new TypeError('Invalid Hasher receiver');
    return new Hasher(HASHER_TOKEN, hasherClone(state), this[HASHER_ALGO], this[HASHER_BYTE_LEN]);
  }
}

Object.freeze(Hasher.prototype);

async function consumeStream(createHasher, stream) {
  if (stream == null || typeof stream === 'string') {
    throw new TypeError('Stream must be an iterable or async iterable of chunks, not a string');
  }
  const hasher = createHasher();
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher;
}

// =========================================================================
// Unified HashFunction builder (supports both V8 Fast API and N-API bundles)
// =========================================================================
function buildHashFunctionV8(name, algoId, byteLength, bundle, isDefault) {
  const {
    hashView,
    hashBin,
    hashStr,
    hashHex,
    hashIntoBin,
    hashIntoStr,
    hashToPoolBin,
    hashToPoolStr,
    createHasher: rawCreateHasher,
  } = bundle;

  let hash;
  if (algoId === ALGO_XXH128) {
    hash = function hash(input) {
      if (typeof input === 'string') {
        hashStr(input);
      } else {
        hashBin(input);
      }
      return (xxh128Out[1] << 64n) | xxh128Out[0];
    };
  } else if (V8_U64_VIA_OUT && (algoId === ALGO_XXH3 || algoId === ALGO_XXH64)) {
    hash = function hash(input) {
      if (typeof input === 'string') {
        hashStr(input);
      } else {
        hashBin(input);
      }
      return xxh128Out[0];
    };
  } else if (hashView) {
    hash = function hash(input) {
      if (isView(input) && input.byteLength > 0) {
        return hashView(input);
      }
      if (typeof input === 'string') {
        return hashStr(input);
      }
      return hashBin(input);
    };
  } else {
    hash = function hash(input) {
      if (typeof input === 'string') {
        return hashStr(input);
      }
      return hashBin(input);
    };
  }

  function hashHexFn(input) {
    return hashHex(input);
  }

  function hashBytes(input) {
    const off = allocPoolOffset(byteLength);
    const pool = bytesPool;
    if (typeof input === 'string') {
      hashToPoolStr(input, off);
    } else {
      hashToPoolBin(input, off);
    }
    return pool.subarray(off, off + byteLength);
  }

  function hashInto(input, out, offset = 0) {
    validateOffset(offset);
    if (typeof input === 'string') {
      hashIntoStr(input, out, offset);
    } else {
      hashIntoBin(input, out, offset);
    }
    return out;
  }

  const createHasher = isDefault
    ? function createHasher() {
        return new Hasher(HASHER_TOKEN, rawCreateHasher(algoId), algoId, byteLength);
      }
    : function createHasher() {
        return new Hasher(HASHER_TOKEN, rawCreateHasher(), algoId, byteLength);
      };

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
    hashHex: hashHexFn,
    hashBytes,
    hashInto,
    hashStream,
    hashStreamHex,
    hashStreamBytes,
    createHasher,
  });
}

function buildHashFunctionNapi(name, algoId, byteLength, bundle, isDefault) {
  const {
    hashBin,
    hashStrShort,
    hashScratch,
    hashStrLong,
    hashHexBin,
    hashHexStrShort,
    hashHexScratch,
    hashHexStrLong,
    hashIntoBin,
    hashIntoStrShort,
    hashIntoScratch,
    hashIntoStrLong,
    hashToPoolBin,
    hashToPoolStrShort,
    hashToPoolScratch,
    hashToPoolStrLong,
    createHasher: rawCreateHasher,
  } = bundle;

  function hash(input) {
    if (typeof input === 'string') {
      const slen = input.length;
      if (slen <= NAPI_STR_SHORT_MAX) return hashStrShort(input);
      if (slen <= NAPI_STR_SCRATCH_MAX_UNITS) return hashScratch(writeStrToScratch(input));
      return hashBin(bufferFrom(input, 'utf8'));
    }
    return hashBin(input);
  }

  function hashHex(input) {
    if (typeof input === 'string') {
      const slen = input.length;
      if (slen <= NAPI_STR_SHORT_MAX) return hashHexStrShort(input);
      if (slen <= NAPI_STR_SCRATCH_MAX_UNITS) return hashHexScratch(writeStrToScratch(input));
      return hashHexBin(bufferFrom(input, 'utf8'));
    }
    return hashHexBin(input);
  }

  function hashBytes(input) {
    const off = allocPoolOffset(byteLength);
    const pool = bytesPool;
    if (typeof input === 'string') {
      const slen = input.length;
      if (slen <= NAPI_STR_SHORT_MAX) {
        hashToPoolStrShort(input, off);
      } else if (slen <= NAPI_STR_SCRATCH_MAX_UNITS) {
        hashToPoolScratch(writeStrToScratch(input), off);
      } else {
        hashToPoolBin(bufferFrom(input, 'utf8'), off);
      }
    } else {
      hashToPoolBin(input, off);
    }
    return pool.subarray(off, off + byteLength);
  }

  function hashInto(input, out, offset = 0) {
    validateOffset(offset);
    if (typeof input === 'string') {
      const slen = input.length;
      if (slen <= NAPI_STR_SHORT_MAX) {
        hashIntoStrShort(input, out, offset);
      } else if (slen <= NAPI_STR_SCRATCH_MAX_UNITS) {
        hashIntoScratch(writeStrToScratch(input), out, offset);
      } else {
        hashIntoBin(bufferFrom(input, 'utf8'), out, offset);
      }
    } else {
      hashIntoBin(input, out, offset);
    }
    return out;
  }

  const createHasher = isDefault
    ? function createHasher() {
        return new Hasher(HASHER_TOKEN, rawCreateHasher(algoId), algoId, byteLength);
      }
    : function createHasher() {
        return new Hasher(HASHER_TOKEN, rawCreateHasher(), algoId, byteLength);
      };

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

const buildHashFunction = IS_V8_ENGINE ? buildHashFunctionV8 : buildHashFunctionNapi;

function buildAlgorithm(name, algoId, byteLength, defaultBundle, is32, supportsSecret) {
  const base = buildHashFunction(name, algoId, byteLength, defaultBundle, true);

  function withSeed(seed) {
    const validated = is32 ? validateSeed32(seed) : validateSeed64(seed);
    if (is32 ? validated === 0 : validated === 0n) {
      // Zero seed is mathematically identical to unseeded default; reuse default fast path
      return buildHashFunction(name, algoId, byteLength, defaultBundle, true);
    }
    const boundBundle = binding.bindSeed(algoId, validated);
    return buildHashFunction(name, algoId, byteLength, boundBundle, false);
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

  function withSecret(secret) {
    const boundBundle = binding.bindSecret(algoId, secret);
    return buildHashFunction(name, algoId, byteLength, boundBundle, false);
  }

  function withSecretAndSeed(secret, seed) {
    const validatedSeed = validateSeed64(seed);
    const boundBundle = binding.bindSecretAndSeed(algoId, secret, validatedSeed);
    return buildHashFunction(name, algoId, byteLength, boundBundle, false);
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
    withSecretAndSeed,
  });
}

const xxh32 = buildAlgorithm('xxh32', ALGO_XXH32, 4, binding.xxh32, true, false);
const xxh64 = buildAlgorithm('xxh64', ALGO_XXH64, 8, binding.xxh64, false, false);
const xxh3 = buildAlgorithm('xxh3', ALGO_XXH3, 8, binding.xxh3, false, true);
const xxh128 = buildAlgorithm('xxh128', ALGO_XXH128, 16, binding.xxh128, false, true);

module.exports = Object.freeze({
  xxh32,
  xxh64,
  xxh3,
  xxh128,
});
