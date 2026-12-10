'use strict';

const { types } = require('util');
const binding = require('node-gyp-build')(__dirname);

const { isAnyArrayBuffer, isSharedArrayBuffer } = types;

const STATE_SIZE_32 = binding.stateSizes.xxh32;
const STATE_SIZE_64 = binding.stateSizes.xxh64;
const STATE_SIZE_3 = binding.stateSizes.xxh3;

const STR_SHORT_MAX = 31;
const STR_SCRATCH_MAX_UNITS = 65536;
const STR_SCRATCH_MAX_BYTES = STR_SCRATCH_MAX_UNITS * 3;
const XXH3_MIDSIZE_MAX = 240;
const XXH3_SECRET_SIZE_MIN = 136;

const MAX_U32 = 0xffffffff;
const MAX_U64 = 0xffffffffffffffffn;
const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;

// ── Module-private growable UTF-8 scratch Buffer (never exposed to callers) ──
let strScratchCap = 4096;
let strScratch = Buffer.allocUnsafeSlow(strScratchCap);
const HAS_UTF8_WRITE = typeof strScratch.utf8Write === 'function';
binding.setStrScratch(strScratch);

function growStrScratch(needed) {
  let next = strScratchCap;
  while (next < needed && next < STR_SCRATCH_MAX_BYTES) {
    next *= 2;
  }
  if (next > STR_SCRATCH_MAX_BYTES) {
    next = STR_SCRATCH_MAX_BYTES;
  }
  strScratchCap = next;
  strScratch = Buffer.allocUnsafeSlow(strScratchCap);
  binding.setStrScratch(strScratch);
}

function encodeToScratch(str) {
  const maxBytes = str.length * 3;
  if (maxBytes > strScratchCap) {
    growStrScratch(maxBytes);
  }
  return HAS_UTF8_WRITE
    ? strScratch.utf8Write(str, 0, strScratchCap)
    : strScratch.write(str, 0, strScratchCap, 'utf8');
}

function normalizeNonView(input) {
  return isSharedArrayBuffer(input) ? new Uint8Array(input) : input;
}

// ── Seed & secret validation / parsing (100% compatible with v2.1.2) ──

function toByteView(input) {
  if (ArrayBuffer.isView(input)) {
    return input instanceof Uint8Array
      ? input
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (isAnyArrayBuffer(input)) {
    return new Uint8Array(input);
  }
  return null;
}

function readBE32(u8) {
  return ((u8[0] << 24) | (u8[1] << 16) | (u8[2] << 8) | u8[3]) >>> 0;
}

function readBE64(u8) {
  const hi = ((u8[0] << 24) | (u8[1] << 16) | (u8[2] << 8) | u8[3]) >>> 0;
  const lo = ((u8[4] << 24) | (u8[5] << 16) | (u8[6] << 8) | u8[7]) >>> 0;
  return (BigInt(hi) << 32n) | BigInt(lo);
}

function parseSeed32(seed) {
  if (seed === undefined) {
    return 0;
  }
  if (typeof seed === 'number') {
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_U32) {
      throw new RangeError('Seed must be an unsigned 32-bit integer (0 .. 4294967295)');
    }
    return seed >>> 0;
  }
  if (typeof seed === 'bigint') {
    if (seed < 0n || seed > 0xffffffffn) {
      throw new RangeError('Seed must be an unsigned 32-bit BigInt (0n .. 0xffffffffn)');
    }
    return Number(seed);
  }
  const u8 = toByteView(seed);
  if (u8 !== null) {
    if (u8.byteLength !== 4) {
      throw new RangeError('Seed must be 4 bytes');
    }
    return readBE32(u8);
  }
  throw new TypeError('Seed must be a 4-byte binary buffer, unsigned 32-bit number, or BigInt');
}

function parseSeed64(seed) {
  if (seed === undefined) {
    return 0n;
  }
  if (typeof seed === 'bigint') {
    if (seed < 0n || seed > MAX_U64) {
      throw new RangeError('Seed must be an unsigned 64-bit BigInt (0n .. 0xffffffffffffffffn)');
    }
    return seed;
  }
  if (typeof seed === 'number') {
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SAFE_INT) {
      throw new RangeError('Seed number must be a non-negative safe integer');
    }
    return BigInt(seed);
  }
  const u8 = toByteView(seed);
  if (u8 !== null) {
    if (u8.byteLength === 4) {
      return BigInt(readBE32(u8));
    }
    if (u8.byteLength === 8) {
      return readBE64(u8);
    }
    throw new RangeError('Seed must be 4 or 8 bytes');
  }
  throw new TypeError('Seed must be a 4- or 8-byte binary buffer, non-negative safe integer, or 64-bit BigInt');
}

function copySecret(secret) {
  const u8 = toByteView(secret);
  if (u8 === null) {
    throw new TypeError('Secret must be a Buffer, TypedArray, DataView, ArrayBuffer, or SharedArrayBuffer');
  }
  if (u8.byteLength < XXH3_SECRET_SIZE_MIN) {
    throw new RangeError('Secret must be >= 136 bytes');
  }
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy;
}

const MODE_DEFAULT = 0;
const MODE_SEED = 1;
const MODE_SECRET = 2;
const MODE_SECRET_AND_SEED = 3;

// Module-private token so clone() and withSecretAndSeed().createHasher() construct real instances without exposing state.
const INTERNAL_INIT = Symbol('INTERNAL_INIT');

function parseXXH3CtorArg(seedOrSecret) {
  if (seedOrSecret === undefined) {
    return { mode: MODE_DEFAULT, seed: 0n, secret: null };
  }
  if (typeof seedOrSecret === 'bigint' || typeof seedOrSecret === 'number') {
    const s = parseSeed64(seedOrSecret);
    return { mode: s === 0n ? MODE_DEFAULT : MODE_SEED, seed: s, secret: null };
  }
  const u8 = toByteView(seedOrSecret);
  if (u8 !== null) {
    if (u8.byteLength === 4) {
      const s = BigInt(readBE32(u8));
      return { mode: s === 0n ? MODE_DEFAULT : MODE_SEED, seed: s, secret: null };
    }
    if (u8.byteLength === 8) {
      const s = readBE64(u8);
      return { mode: s === 0n ? MODE_DEFAULT : MODE_SEED, seed: s, secret: null };
    }
    if (u8.byteLength >= XXH3_SECRET_SIZE_MIN) {
      const copy = new Uint8Array(u8.byteLength);
      copy.set(u8);
      return { mode: MODE_SECRET, seed: 0n, secret: copy };
    }
    throw new RangeError('Secret must be >= 136 bytes');
  }
  throw new TypeError(
    'Expected a 4- or 8-byte seed buffer, >= 136-byte secret buffer, non-negative safe integer, or 64-bit BigInt'
  );
}

// ── Stream consumer (fast Node Readable path + AsyncIterable / Web ReadableStream + sync Iterable) ──

function consumeStream(hasher, stream) {
  if (
    stream == null ||
    typeof stream === 'string' ||
    ArrayBuffer.isView(stream) ||
    isAnyArrayBuffer(stream)
  ) {
    return Promise.reject(
      new TypeError('Expected a Readable, ReadableStream, AsyncIterable, or Iterable of chunks (not a string or binary buffer)')
    );
  }

  // Fast path 1: Node.js Readable stream (direct 'data' event listener)
  if (typeof stream.on === 'function' && typeof stream.read === 'function') {
    if (stream.errored) {
      return Promise.reject(stream.errored);
    }
    if (stream.readableEnded) {
      return Promise.resolve(hasher);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      function cleanup() {
        stream.removeListener('data', onData);
        stream.removeListener('end', onEnd);
        stream.removeListener('error', onError);
        stream.removeListener('close', onClose);
      }
      function onData(chunk) {
        try {
          hasher.update(chunk);
        } catch (err) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          }
        }
      }
      function onEnd() {
        if (!settled) {
          settled = true;
          cleanup();
          resolve(hasher);
        }
      }
      function onError(err) {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      }
      function onClose() {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error('Stream closed prematurely'));
        }
      }
      stream.on('data', onData);
      stream.on('end', onEnd);
      stream.on('error', onError);
      stream.on('close', onClose);
    });
  }

  // Fast path 2: AsyncIterable (includes Web ReadableStream on Node 18+)
  if (typeof stream[Symbol.asyncIterator] === 'function') {
    return (async () => {
      for await (const chunk of stream) {
        hasher.update(chunk);
      }
      return hasher;
    })();
  }

  // Fast path 3: Web ReadableStream without Symbol.asyncIterator (Node 16)
  if (typeof stream.getReader === 'function') {
    return (async () => {
      const reader = stream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          hasher.update(value);
        }
      } finally {
        reader.releaseLock();
      }
      return hasher;
    })();
  }

  // Fast path 4: Synchronous Iterable
  if (typeof stream[Symbol.iterator] === 'function') {
    try {
      for (const chunk of stream) {
        hasher.update(chunk);
      }
      return Promise.resolve(hasher);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  return Promise.reject(
    new TypeError('Expected a Readable, ReadableStream, AsyncIterable, or Iterable of chunks')
  );
}

// ══════════════════════════════════════════════════════════════════════
// XXHash32
// ══════════════════════════════════════════════════════════════════════

const {
  xxh32HashInt, xxh32HashHex, xxh32HashInto,
  xxh32HashIntStrShort, xxh32HashHexStrShort, xxh32HashIntoStrShort,
  xxh32HashIntScratch, xxh32HashHexScratch, xxh32HashIntoScratch,
  xxh32HashIntStrLong, xxh32HashHexStrLong, xxh32HashIntoStrLong,
  xxh32HashSeedInt, xxh32HashSeedHex, xxh32HashSeedInto,
  xxh32HashSeedIntStrShort, xxh32HashSeedHexStrShort, xxh32HashSeedIntoStrShort,
  xxh32HashSeedIntScratch, xxh32HashSeedHexScratch, xxh32HashSeedIntoScratch,
  xxh32HashSeedIntStrLong, xxh32HashSeedHexStrLong, xxh32HashSeedIntoStrLong,
  xxh32StateReset, xxh32StateUpdate, xxh32StateUpdateStrShort,
  xxh32StateUpdateScratch, xxh32StateUpdateStrLong,
  xxh32StateDigestInt, xxh32StateDigestHex, xxh32StateDigestInto, xxh32StateClone
} = binding;

class XXHash32 {
  #state;
  #seed;

  constructor(seed) {
    if (seed === INTERNAL_INIT) {
      this.#state = arguments[1];
      this.#seed = arguments[2];
      return;
    }
    const s = parseSeed32(seed);
    const state = new ArrayBuffer(STATE_SIZE_32);
    xxh32StateReset(state, s);
    this.#state = state;
    this.#seed = s;
  }

  get byteLength() {
    return 4;
  }

  update(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) xxh32StateUpdateStrShort(this.#state, input);
      else if (len <= STR_SCRATCH_MAX_UNITS) xxh32StateUpdateScratch(this.#state, encodeToScratch(input));
      else xxh32StateUpdateStrLong(this.#state, input);
    } else {
      xxh32StateUpdate(this.#state, ArrayBuffer.isView(input) ? input : normalizeNonView(input));
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(4);
    xxh32StateDigestInto(this.#state, buf);
    return buf;
  }

  digestInt() {
    return xxh32StateDigestInt(this.#state);
  }

  digestHex() {
    return xxh32StateDigestHex(this.#state);
  }

  digestInto(out, offset) {
    return offset === undefined
      ? xxh32StateDigestInto(this.#state, out)
      : xxh32StateDigestInto(this.#state, out, offset);
  }

  reset() {
    xxh32StateReset(this.#state, this.#seed);
    return this;
  }

  clone() {
    const nextState = new ArrayBuffer(STATE_SIZE_32);
    xxh32StateClone(this.#state, nextState);
    return new XXHash32(INTERNAL_INIT, nextState, this.#seed);
  }

  static get byteLength() {
    return 4;
  }

  static hash(input) {
    const buf = Buffer.allocUnsafe(4);
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) xxh32HashIntoStrShort(input, buf);
      else if (len <= STR_SCRATCH_MAX_UNITS) xxh32HashIntoScratch(encodeToScratch(input), buf);
      else xxh32HashIntoStrLong(input, buf);
      return buf;
    }
    xxh32HashInto(ArrayBuffer.isView(input) ? input : normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh32HashIntStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashIntScratch(encodeToScratch(input));
      return xxh32HashIntStrLong(input);
    }
    return xxh32HashInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashHex(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh32HashHexStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashHexScratch(encodeToScratch(input));
      return xxh32HashHexStrLong(input);
    }
    return xxh32HashHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return xxh32HashIntoStrShort(input, out);
        if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashIntoScratch(encodeToScratch(input), out);
        return xxh32HashIntoStrLong(input, out);
      }
      if (len <= STR_SHORT_MAX) return xxh32HashIntoStrShort(input, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashIntoScratch(encodeToScratch(input), out, offset);
      return xxh32HashIntoStrLong(input, out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return offset === undefined ? xxh32HashInto(bin, out) : xxh32HashInto(bin, out, offset);
  }

  static hashStream(stream) {
    return consumeStream(new XXHash32(), stream).then((h) => h.digest());
  }

  static hashStreamInt(stream) {
    return consumeStream(new XXHash32(), stream).then((h) => h.digestInt());
  }

  static hashStreamHex(stream) {
    return consumeStream(new XXHash32(), stream).then((h) => h.digestHex());
  }

  static createHasher(seed) {
    return new XXHash32(seed);
  }

  static withSeed(seed) {
    const s = parseSeed32(seed);
    if (s === 0) return XXH32_SEED0;
    return {
      byteLength: 4,
      hash(input) {
        const buf = Buffer.allocUnsafe(4);
        if (typeof input === 'string') {
          const len = input.length;
          if (len <= STR_SHORT_MAX) xxh32HashSeedIntoStrShort(input, s, buf);
          else if (len <= STR_SCRATCH_MAX_UNITS) xxh32HashSeedIntoScratch(encodeToScratch(input), s, buf);
          else xxh32HashSeedIntoStrLong(input, s, buf);
          return buf;
        }
        xxh32HashSeedInto(ArrayBuffer.isView(input) ? input : normalizeNonView(input), s, buf);
        return buf;
      },
      hashInt(input) {
        if (typeof input === 'string') {
          const len = input.length;
          if (len <= STR_SHORT_MAX) return xxh32HashSeedIntStrShort(input, s);
          if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashSeedIntScratch(encodeToScratch(input), s);
          return xxh32HashSeedIntStrLong(input, s);
        }
        return xxh32HashSeedInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input), s);
      },
      hashHex(input) {
        if (typeof input === 'string') {
          const len = input.length;
          if (len <= STR_SHORT_MAX) return xxh32HashSeedHexStrShort(input, s);
          if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashSeedHexScratch(encodeToScratch(input), s);
          return xxh32HashSeedHexStrLong(input, s);
        }
        return xxh32HashSeedHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input), s);
      },
      hashInto(input, out, offset) {
        if (typeof input === 'string') {
          const len = input.length;
          if (offset === undefined) {
            if (len <= STR_SHORT_MAX) return xxh32HashSeedIntoStrShort(input, s, out);
            if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashSeedIntoScratch(encodeToScratch(input), s, out);
            return xxh32HashSeedIntoStrLong(input, s, out);
          }
          if (len <= STR_SHORT_MAX) return xxh32HashSeedIntoStrShort(input, s, out, offset);
          if (len <= STR_SCRATCH_MAX_UNITS) return xxh32HashSeedIntoScratch(encodeToScratch(input), s, out, offset);
          return xxh32HashSeedIntoStrLong(input, s, out, offset);
        }
        const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
        return offset === undefined ? xxh32HashSeedInto(bin, s, out) : xxh32HashSeedInto(bin, s, out, offset);
      },
      hashStream(stream) {
        return consumeStream(new XXHash32(s), stream).then((h) => h.digest());
      },
      hashStreamInt(stream) {
        return consumeStream(new XXHash32(s), stream).then((h) => h.digestInt());
      },
      hashStreamHex(stream) {
        return consumeStream(new XXHash32(s), stream).then((h) => h.digestHex());
      },
      createHasher() {
        return new XXHash32(s);
      }
    };
  }
}

const XXH32_SEED0 = Object.freeze({
  byteLength: 4,
  hash: XXHash32.hash,
  hashInt: XXHash32.hashInt,
  hashHex: XXHash32.hashHex,
  hashInto: XXHash32.hashInto,
  hashStream: XXHash32.hashStream,
  hashStreamInt: XXHash32.hashStreamInt,
  hashStreamHex: XXHash32.hashStreamHex,
  createHasher() {
    return new XXHash32();
  }
});

// ══════════════════════════════════════════════════════════════════════
// XXHash64
// ══════════════════════════════════════════════════════════════════════

const {
  xxh64HashInt, xxh64HashHex, xxh64HashInto,
  xxh64HashIntStrShort, xxh64HashHexStrShort, xxh64HashIntoStrShort,
  xxh64HashIntScratch, xxh64HashHexScratch, xxh64HashIntoScratch,
  xxh64HashIntStrLong, xxh64HashHexStrLong, xxh64HashIntoStrLong,
  xxh64HashSeedInt, xxh64HashSeedHex, xxh64HashSeedInto,
  xxh64HashSeedIntStrShort, xxh64HashSeedHexStrShort, xxh64HashSeedIntoStrShort,
  xxh64HashSeedIntScratch, xxh64HashSeedHexScratch, xxh64HashSeedIntoScratch,
  xxh64HashSeedIntStrLong, xxh64HashSeedHexStrLong, xxh64HashSeedIntoStrLong,
  xxh64StateReset, xxh64StateUpdate, xxh64StateUpdateStrShort,
  xxh64StateUpdateScratch, xxh64StateUpdateStrLong,
  xxh64StateDigestInt, xxh64StateDigestHex, xxh64StateDigestInto, xxh64StateClone
} = binding;

class XXHash64 {
  #state;
  #seed;

  constructor(seed) {
    if (seed === INTERNAL_INIT) {
      this.#state = arguments[1];
      this.#seed = arguments[2];
      return;
    }
    const s = parseSeed64(seed);
    const state = new ArrayBuffer(STATE_SIZE_64);
    xxh64StateReset(state, s);
    this.#state = state;
    this.#seed = s;
  }

  get byteLength() {
    return 8;
  }

  update(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) xxh64StateUpdateStrShort(this.#state, input);
      else if (len <= STR_SCRATCH_MAX_UNITS) xxh64StateUpdateScratch(this.#state, encodeToScratch(input));
      else xxh64StateUpdateStrLong(this.#state, input);
    } else {
      xxh64StateUpdate(this.#state, ArrayBuffer.isView(input) ? input : normalizeNonView(input));
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(8);
    xxh64StateDigestInto(this.#state, buf);
    return buf;
  }

  digestInt() {
    return xxh64StateDigestInt(this.#state);
  }

  digestHex() {
    return xxh64StateDigestHex(this.#state);
  }

  digestInto(out, offset) {
    return offset === undefined
      ? xxh64StateDigestInto(this.#state, out)
      : xxh64StateDigestInto(this.#state, out, offset);
  }

  reset() {
    xxh64StateReset(this.#state, this.#seed);
    return this;
  }

  clone() {
    const nextState = new ArrayBuffer(STATE_SIZE_64);
    xxh64StateClone(this.#state, nextState);
    return new XXHash64(INTERNAL_INIT, nextState, this.#seed);
  }

  static get byteLength() {
    return 8;
  }

  static hash(input) {
    const buf = Buffer.allocUnsafe(8);
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) xxh64HashIntoStrShort(input, buf);
      else if (len <= STR_SCRATCH_MAX_UNITS) xxh64HashIntoScratch(encodeToScratch(input), buf);
      else xxh64HashIntoStrLong(input, buf);
      return buf;
    }
    xxh64HashInto(ArrayBuffer.isView(input) ? input : normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh64HashIntStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashIntScratch(encodeToScratch(input));
      return xxh64HashIntStrLong(input);
    }
    return xxh64HashInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashHex(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh64HashHexStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashHexScratch(encodeToScratch(input));
      return xxh64HashHexStrLong(input);
    }
    return xxh64HashHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return xxh64HashIntoStrShort(input, out);
        if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashIntoScratch(encodeToScratch(input), out);
        return xxh64HashIntoStrLong(input, out);
      }
      if (len <= STR_SHORT_MAX) return xxh64HashIntoStrShort(input, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashIntoScratch(encodeToScratch(input), out, offset);
      return xxh64HashIntoStrLong(input, out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return offset === undefined ? xxh64HashInto(bin, out) : xxh64HashInto(bin, out, offset);
  }

  static hashStream(stream) {
    return consumeStream(new XXHash64(), stream).then((h) => h.digest());
  }

  static hashStreamInt(stream) {
    return consumeStream(new XXHash64(), stream).then((h) => h.digestInt());
  }

  static hashStreamHex(stream) {
    return consumeStream(new XXHash64(), stream).then((h) => h.digestHex());
  }

  static createHasher(seed) {
    return new XXHash64(seed);
  }

  static withSeed(seed) {
    const s = parseSeed64(seed);
    if (s === 0n) return XXH64_SEED0;
    return {
      byteLength: 8,
      hash(input) {
        const buf = Buffer.allocUnsafe(8);
        if (typeof input === 'string') {
          const len = input.length;
          if (len <= STR_SHORT_MAX) xxh64HashSeedIntoStrShort(input, s, buf);
          else if (len <= STR_SCRATCH_MAX_UNITS) xxh64HashSeedIntoScratch(encodeToScratch(input), s, buf);
          else xxh64HashSeedIntoStrLong(input, s, buf);
          return buf;
        }
        xxh64HashSeedInto(ArrayBuffer.isView(input) ? input : normalizeNonView(input), s, buf);
        return buf;
      },
      hashInt(input) {
        if (typeof input === 'string') {
          const len = input.length;
          if (len <= STR_SHORT_MAX) return xxh64HashSeedIntStrShort(input, s);
          if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashSeedIntScratch(encodeToScratch(input), s);
          return xxh64HashSeedIntStrLong(input, s);
        }
        return xxh64HashSeedInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input), s);
      },
      hashHex(input) {
        if (typeof input === 'string') {
          const len = input.length;
          if (len <= STR_SHORT_MAX) return xxh64HashSeedHexStrShort(input, s);
          if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashSeedHexScratch(encodeToScratch(input), s);
          return xxh64HashSeedHexStrLong(input, s);
        }
        return xxh64HashSeedHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input), s);
      },
      hashInto(input, out, offset) {
        if (typeof input === 'string') {
          const len = input.length;
          if (offset === undefined) {
            if (len <= STR_SHORT_MAX) return xxh64HashSeedIntoStrShort(input, s, out);
            if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashSeedIntoScratch(encodeToScratch(input), s, out);
            return xxh64HashSeedIntoStrLong(input, s, out);
          }
          if (len <= STR_SHORT_MAX) return xxh64HashSeedIntoStrShort(input, s, out, offset);
          if (len <= STR_SCRATCH_MAX_UNITS) return xxh64HashSeedIntoScratch(encodeToScratch(input), s, out, offset);
          return xxh64HashSeedIntoStrLong(input, s, out, offset);
        }
        const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
        return offset === undefined ? xxh64HashSeedInto(bin, s, out) : xxh64HashSeedInto(bin, s, out, offset);
      },
      hashStream(stream) {
        return consumeStream(new XXHash64(s), stream).then((h) => h.digest());
      },
      hashStreamInt(stream) {
        return consumeStream(new XXHash64(s), stream).then((h) => h.digestInt());
      },
      hashStreamHex(stream) {
        return consumeStream(new XXHash64(s), stream).then((h) => h.digestHex());
      },
      createHasher() {
        return new XXHash64(s);
      }
    };
  }
}

const XXH64_SEED0 = Object.freeze({
  byteLength: 8,
  hash: XXHash64.hash,
  hashInt: XXHash64.hashInt,
  hashHex: XXHash64.hashHex,
  hashInto: XXHash64.hashInto,
  hashStream: XXHash64.hashStream,
  hashStreamInt: XXHash64.hashStreamInt,
  hashStreamHex: XXHash64.hashStreamHex,
  createHasher() {
    return new XXHash64();
  }
});

// ══════════════════════════════════════════════════════════════════════
// XXHash3 & XXHash128 shared helpers
// ══════════════════════════════════════════════════════════════════════

const {
  deriveSecretFromSeed,
  xxh3StateReset, xxh3StateResetSeed, xxh3StateResetSecret,
  xxh3StateResetSecretAndSeed, xxh3StateClone,

  xxh3HashInt, xxh3HashHex, xxh3HashInto,
  xxh3HashIntStrShort, xxh3HashHexStrShort, xxh3HashIntoStrShort,
  xxh3HashIntScratch, xxh3HashHexScratch, xxh3HashIntoScratch,
  xxh3HashIntStrLong, xxh3HashHexStrLong, xxh3HashIntoStrLong,
  xxh3HashSeedInt, xxh3HashSeedHex, xxh3HashSeedInto,
  xxh3HashSeedIntStrShort, xxh3HashSeedHexStrShort, xxh3HashSeedIntoStrShort,
  xxh3HashSeedIntScratch, xxh3HashSeedHexScratch, xxh3HashSeedIntoScratch,
  xxh3HashSecretInt, xxh3HashSecretHex, xxh3HashSecretInto,
  xxh3HashSecretIntStrShort, xxh3HashSecretHexStrShort, xxh3HashSecretIntoStrShort,
  xxh3HashSecretIntScratch, xxh3HashSecretHexScratch, xxh3HashSecretIntoScratch,
  xxh3HashSecretIntStrLong, xxh3HashSecretHexStrLong, xxh3HashSecretIntoStrLong,
  xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedInto,
  xxh3StateUpdate, xxh3StateUpdateStrShort, xxh3StateUpdateScratch, xxh3StateUpdateStrLong,
  xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestInto,

  xxh128HashInt, xxh128HashHex, xxh128HashInto,
  xxh128HashIntStrShort, xxh128HashHexStrShort, xxh128HashIntoStrShort,
  xxh128HashIntScratch, xxh128HashHexScratch, xxh128HashIntoScratch,
  xxh128HashIntStrLong, xxh128HashHexStrLong, xxh128HashIntoStrLong,
  xxh128HashSeedInt, xxh128HashSeedHex, xxh128HashSeedInto,
  xxh128HashSeedIntStrShort, xxh128HashSeedHexStrShort, xxh128HashSeedIntoStrShort,
  xxh128HashSeedIntScratch, xxh128HashSeedHexScratch, xxh128HashSeedIntoScratch,
  xxh128HashSecretInt, xxh128HashSecretHex, xxh128HashSecretInto,
  xxh128HashSecretIntStrShort, xxh128HashSecretHexStrShort, xxh128HashSecretIntoStrShort,
  xxh128HashSecretIntScratch, xxh128HashSecretHexScratch, xxh128HashSecretIntoScratch,
  xxh128HashSecretIntStrLong, xxh128HashSecretHexStrLong, xxh128HashSecretIntoStrLong,
  xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedInto,
  xxh128StateUpdate, xxh128StateUpdateStrShort, xxh128StateUpdateScratch, xxh128StateUpdateStrLong,
  xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestInto
} = binding;

function initXXH3State(state, mode, seed, secret) {
  if (mode === MODE_DEFAULT) {
    xxh3StateReset(state);
  } else if (mode === MODE_SEED) {
    xxh3StateResetSeed(state, seed);
  } else if (mode === MODE_SECRET) {
    xxh3StateResetSecret(state, secret);
  } else {
    xxh3StateResetSecretAndSeed(state, secret, seed);
  }
}

function makeXXH3WithSeed(
  Cls, width, seed,
  fnSeedBinInt, fnSeedBinHex, fnSeedBinInto,
  fnSeedShortInt, fnSeedShortHex, fnSeedShortInto,
  fnSeedScratchInt, fnSeedScratchHex, fnSeedScratchInto,
  fnSecScratchInt, fnSecScratchHex, fnSecScratchInto,
  fnSecLongInt, fnSecLongHex, fnSecLongInto,
  fnSecSeedBinInt, fnSecSeedBinHex, fnSecSeedBinInto
) {
  let derivedSecret = null;
  function getDerived() {
    if (derivedSecret === null) {
      derivedSecret = deriveSecretFromSeed(seed);
    }
    return derivedSecret;
  }

  function hashInt(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return fnSeedShortInt(input, seed);
      if (len <= STR_SCRATCH_MAX_UNITS) {
        const n = encodeToScratch(input);
        return n <= XXH3_MIDSIZE_MAX
          ? fnSeedScratchInt(n, seed)
          : fnSecScratchInt(n, getDerived());
      }
      return fnSecLongInt(input, getDerived());
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    const bl = bin != null ? bin.byteLength : -1;
    if (bl >= 0 && bl <= XXH3_MIDSIZE_MAX) {
      return fnSeedBinInt(bin, seed);
    }
    if (bl > XXH3_MIDSIZE_MAX) {
      return fnSecSeedBinInt(bin, getDerived(), seed);
    }
    return fnSeedBinInt(bin, seed);
  }

  function hashHex(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return fnSeedShortHex(input, seed);
      if (len <= STR_SCRATCH_MAX_UNITS) {
        const n = encodeToScratch(input);
        return n <= XXH3_MIDSIZE_MAX
          ? fnSeedScratchHex(n, seed)
          : fnSecScratchHex(n, getDerived());
      }
      return fnSecLongHex(input, getDerived());
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    const bl = bin != null ? bin.byteLength : -1;
    if (bl >= 0 && bl <= XXH3_MIDSIZE_MAX) {
      return fnSeedBinHex(bin, seed);
    }
    if (bl > XXH3_MIDSIZE_MAX) {
      return fnSecSeedBinHex(bin, getDerived(), seed);
    }
    return fnSeedBinHex(bin, seed);
  }

  function hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return fnSeedShortInto(input, seed, out);
        if (len <= STR_SCRATCH_MAX_UNITS) {
          const n = encodeToScratch(input);
          return n <= XXH3_MIDSIZE_MAX
            ? fnSeedScratchInto(n, seed, out)
            : fnSecScratchInto(n, getDerived(), out);
        }
        return fnSecLongInto(input, getDerived(), out);
      }
      if (len <= STR_SHORT_MAX) return fnSeedShortInto(input, seed, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) {
        const n = encodeToScratch(input);
        return n <= XXH3_MIDSIZE_MAX
          ? fnSeedScratchInto(n, seed, out, offset)
          : fnSecScratchInto(n, getDerived(), out, offset);
      }
      return fnSecLongInto(input, getDerived(), out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    const bl = bin != null ? bin.byteLength : -1;
    if (offset === undefined) {
      if (bl >= 0 && bl <= XXH3_MIDSIZE_MAX) return fnSeedBinInto(bin, seed, out);
      if (bl > XXH3_MIDSIZE_MAX) return fnSecSeedBinInto(bin, getDerived(), seed, out);
      return fnSeedBinInto(bin, seed, out);
    }
    if (bl >= 0 && bl <= XXH3_MIDSIZE_MAX) return fnSeedBinInto(bin, seed, out, offset);
    if (bl > XXH3_MIDSIZE_MAX) return fnSecSeedBinInto(bin, getDerived(), seed, out, offset);
    return fnSeedBinInto(bin, seed, out, offset);
  }

  return {
    byteLength: width,
    hash(input) {
      const buf = Buffer.allocUnsafe(width);
      hashInto(input, buf, undefined);
      return buf;
    },
    hashInt,
    hashHex,
    hashInto,
    hashStream(stream) {
      return consumeStream(new Cls(seed), stream).then((h) => h.digest());
    },
    hashStreamInt(stream) {
      return consumeStream(new Cls(seed), stream).then((h) => h.digestInt());
    },
    hashStreamHex(stream) {
      return consumeStream(new Cls(seed), stream).then((h) => h.digestHex());
    },
    createHasher() {
      return new Cls(seed);
    }
  };
}

function makeXXH3WithSecret(
  Cls, width, secretCopy,
  fnSecBinInt, fnSecBinHex, fnSecBinInto,
  fnSecShortInt, fnSecShortHex, fnSecShortInto,
  fnSecScratchInt, fnSecScratchHex, fnSecScratchInto,
  fnSecLongInt, fnSecLongHex, fnSecLongInto
) {
  function createHasher() {
    const state = new ArrayBuffer(STATE_SIZE_3);
    xxh3StateResetSecret(state, secretCopy);
    return new Cls(INTERNAL_INIT, state, MODE_SECRET, 0n, secretCopy);
  }

  function hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return fnSecShortInto(input, secretCopy, out);
        if (len <= STR_SCRATCH_MAX_UNITS) return fnSecScratchInto(encodeToScratch(input), secretCopy, out);
        return fnSecLongInto(input, secretCopy, out);
      }
      if (len <= STR_SHORT_MAX) return fnSecShortInto(input, secretCopy, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) return fnSecScratchInto(encodeToScratch(input), secretCopy, out, offset);
      return fnSecLongInto(input, secretCopy, out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return offset === undefined
      ? fnSecBinInto(bin, secretCopy, out)
      : fnSecBinInto(bin, secretCopy, out, offset);
  }

  return {
    byteLength: width,
    hash(input) {
      const buf = Buffer.allocUnsafe(width);
      hashInto(input, buf, undefined);
      return buf;
    },
    hashInt(input) {
      if (typeof input === 'string') {
        const len = input.length;
        if (len <= STR_SHORT_MAX) return fnSecShortInt(input, secretCopy);
        if (len <= STR_SCRATCH_MAX_UNITS) return fnSecScratchInt(encodeToScratch(input), secretCopy);
        return fnSecLongInt(input, secretCopy);
      }
      return fnSecBinInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input), secretCopy);
    },
    hashHex(input) {
      if (typeof input === 'string') {
        const len = input.length;
        if (len <= STR_SHORT_MAX) return fnSecShortHex(input, secretCopy);
        if (len <= STR_SCRATCH_MAX_UNITS) return fnSecScratchHex(encodeToScratch(input), secretCopy);
        return fnSecLongHex(input, secretCopy);
      }
      return fnSecBinHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input), secretCopy);
    },
    hashInto,
    hashStream(stream) {
      return consumeStream(createHasher(), stream).then((h) => h.digest());
    },
    hashStreamInt(stream) {
      return consumeStream(createHasher(), stream).then((h) => h.digestInt());
    },
    hashStreamHex(stream) {
      return consumeStream(createHasher(), stream).then((h) => h.digestHex());
    },
    createHasher
  };
}

function makeXXH3WithSecretAndSeed(
  Cls, width, secretCopy, seed,
  fnSeedShortInt, fnSeedShortHex, fnSeedShortInto,
  fnSeedScratchInt, fnSeedScratchHex, fnSeedScratchInto,
  fnSecScratchInt, fnSecScratchHex, fnSecScratchInto,
  fnSecLongInt, fnSecLongHex, fnSecLongInto,
  fnSecSeedBinInt, fnSecSeedBinHex, fnSecSeedBinInto
) {
  function createHasher() {
    const state = new ArrayBuffer(STATE_SIZE_3);
    xxh3StateResetSecretAndSeed(state, secretCopy, seed);
    return new Cls(INTERNAL_INIT, state, MODE_SECRET_AND_SEED, seed, secretCopy);
  }

  function hashInt(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return fnSeedShortInt(input, seed);
      if (len <= STR_SCRATCH_MAX_UNITS) {
        const n = encodeToScratch(input);
        return n <= XXH3_MIDSIZE_MAX
          ? fnSeedScratchInt(n, seed)
          : fnSecScratchInt(n, secretCopy);
      }
      return fnSecLongInt(input, secretCopy);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return fnSecSeedBinInt(bin, secretCopy, seed);
  }

  function hashHex(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return fnSeedShortHex(input, seed);
      if (len <= STR_SCRATCH_MAX_UNITS) {
        const n = encodeToScratch(input);
        return n <= XXH3_MIDSIZE_MAX
          ? fnSeedScratchHex(n, seed)
          : fnSecScratchHex(n, secretCopy);
      }
      return fnSecLongHex(input, secretCopy);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return fnSecSeedBinHex(bin, secretCopy, seed);
  }

  function hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return fnSeedShortInto(input, seed, out);
        if (len <= STR_SCRATCH_MAX_UNITS) {
          const n = encodeToScratch(input);
          return n <= XXH3_MIDSIZE_MAX
            ? fnSeedScratchInto(n, seed, out)
            : fnSecScratchInto(n, secretCopy, out);
        }
        return fnSecLongInto(input, secretCopy, out);
      }
      if (len <= STR_SHORT_MAX) return fnSeedShortInto(input, seed, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) {
        const n = encodeToScratch(input);
        return n <= XXH3_MIDSIZE_MAX
          ? fnSeedScratchInto(n, seed, out, offset)
          : fnSecScratchInto(n, secretCopy, out, offset);
      }
      return fnSecLongInto(input, secretCopy, out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return offset === undefined
      ? fnSecSeedBinInto(bin, secretCopy, seed, out)
      : fnSecSeedBinInto(bin, secretCopy, seed, out, offset);
  }

  return {
    byteLength: width,
    hash(input) {
      const buf = Buffer.allocUnsafe(width);
      hashInto(input, buf, undefined);
      return buf;
    },
    hashInt,
    hashHex,
    hashInto,
    hashStream(stream) {
      return consumeStream(createHasher(), stream).then((h) => h.digest());
    },
    hashStreamInt(stream) {
      return consumeStream(createHasher(), stream).then((h) => h.digestInt());
    },
    hashStreamHex(stream) {
      return consumeStream(createHasher(), stream).then((h) => h.digestHex());
    },
    createHasher
  };
}

// ══════════════════════════════════════════════════════════════════════
// XXHash3
// ══════════════════════════════════════════════════════════════════════

class XXHash3 {
  #state;
  #mode;
  #seed;
  #secret;

  constructor(seedOrSecret) {
    if (seedOrSecret === INTERNAL_INIT) {
      this.#state = arguments[1];
      this.#mode = arguments[2];
      this.#seed = arguments[3];
      this.#secret = arguments[4];
      return;
    }
    const cfg = parseXXH3CtorArg(seedOrSecret);
    const state = new ArrayBuffer(STATE_SIZE_3);
    initXXH3State(state, cfg.mode, cfg.seed, cfg.secret);
    this.#state = state;
    this.#mode = cfg.mode;
    this.#seed = cfg.seed;
    this.#secret = cfg.secret;
  }

  get byteLength() {
    return 8;
  }

  update(input) {
    const sec = this.#secret;
    if (typeof input === 'string') {
      const len = input.length;
      if (sec === null) {
        if (len <= STR_SHORT_MAX) xxh3StateUpdateStrShort(this.#state, input);
        else if (len <= STR_SCRATCH_MAX_UNITS) xxh3StateUpdateScratch(this.#state, encodeToScratch(input));
        else xxh3StateUpdateStrLong(this.#state, input);
      } else {
        if (len <= STR_SHORT_MAX) xxh3StateUpdateStrShort(this.#state, input, sec);
        else if (len <= STR_SCRATCH_MAX_UNITS) xxh3StateUpdateScratch(this.#state, encodeToScratch(input), sec);
        else xxh3StateUpdateStrLong(this.#state, input, sec);
      }
    } else {
      const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
      if (sec === null) {
        xxh3StateUpdate(this.#state, bin);
      } else {
        xxh3StateUpdate(this.#state, bin, sec);
      }
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(8);
    if (this.#secret === null) {
      xxh3StateDigestInto(this.#state, buf);
    } else {
      xxh3StateDigestInto(this.#state, buf, undefined, this.#secret);
    }
    return buf;
  }

  digestInt() {
    return this.#secret === null
      ? xxh3StateDigestInt(this.#state)
      : xxh3StateDigestInt(this.#state, this.#secret);
  }

  digestHex() {
    return this.#secret === null
      ? xxh3StateDigestHex(this.#state)
      : xxh3StateDigestHex(this.#state, this.#secret);
  }

  digestInto(out, offset) {
    if (this.#secret === null) {
      return offset === undefined
        ? xxh3StateDigestInto(this.#state, out)
        : xxh3StateDigestInto(this.#state, out, offset);
    }
    return xxh3StateDigestInto(this.#state, out, offset, this.#secret);
  }

  reset() {
    initXXH3State(this.#state, this.#mode, this.#seed, this.#secret);
    return this;
  }

  clone() {
    const nextState = new ArrayBuffer(STATE_SIZE_3);
    if (this.#secret === null) {
      xxh3StateClone(this.#state, nextState);
    } else {
      xxh3StateClone(this.#state, nextState, this.#secret);
    }
    return new XXHash3(INTERNAL_INIT, nextState, this.#mode, this.#seed, this.#secret);
  }

  static get byteLength() {
    return 8;
  }

  static hash(input) {
    const buf = Buffer.allocUnsafe(8);
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) xxh3HashIntoStrShort(input, buf);
      else if (len <= STR_SCRATCH_MAX_UNITS) xxh3HashIntoScratch(encodeToScratch(input), buf);
      else xxh3HashIntoStrLong(input, buf);
      return buf;
    }
    xxh3HashInto(ArrayBuffer.isView(input) ? input : normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh3HashIntStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh3HashIntScratch(encodeToScratch(input));
      return xxh3HashIntStrLong(input);
    }
    return xxh3HashInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashHex(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh3HashHexStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh3HashHexScratch(encodeToScratch(input));
      return xxh3HashHexStrLong(input);
    }
    return xxh3HashHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return xxh3HashIntoStrShort(input, out);
        if (len <= STR_SCRATCH_MAX_UNITS) return xxh3HashIntoScratch(encodeToScratch(input), out);
        return xxh3HashIntoStrLong(input, out);
      }
      if (len <= STR_SHORT_MAX) return xxh3HashIntoStrShort(input, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh3HashIntoScratch(encodeToScratch(input), out, offset);
      return xxh3HashIntoStrLong(input, out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return offset === undefined ? xxh3HashInto(bin, out) : xxh3HashInto(bin, out, offset);
  }

  static hashStream(stream) {
    return consumeStream(new XXHash3(), stream).then((h) => h.digest());
  }

  static hashStreamInt(stream) {
    return consumeStream(new XXHash3(), stream).then((h) => h.digestInt());
  }

  static hashStreamHex(stream) {
    return consumeStream(new XXHash3(), stream).then((h) => h.digestHex());
  }

  static createHasher(seedOrSecret) {
    return new XXHash3(seedOrSecret);
  }

  static withSeed(seed) {
    const s = parseSeed64(seed);
    if (s === 0n) return XXH3_SEED0;
    return makeXXH3WithSeed(
      XXHash3, 8, s,
      xxh3HashSeedInt, xxh3HashSeedHex, xxh3HashSeedInto,
      xxh3HashSeedIntStrShort, xxh3HashSeedHexStrShort, xxh3HashSeedIntoStrShort,
      xxh3HashSeedIntScratch, xxh3HashSeedHexScratch, xxh3HashSeedIntoScratch,
      xxh3HashSecretIntScratch, xxh3HashSecretHexScratch, xxh3HashSecretIntoScratch,
      xxh3HashSecretIntStrLong, xxh3HashSecretHexStrLong, xxh3HashSecretIntoStrLong,
      xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedInto
    );
  }

  static withSecret(secret) {
    const secretCopy = copySecret(secret);
    return makeXXH3WithSecret(
      XXHash3, 8, secretCopy,
      xxh3HashSecretInt, xxh3HashSecretHex, xxh3HashSecretInto,
      xxh3HashSecretIntStrShort, xxh3HashSecretHexStrShort, xxh3HashSecretIntoStrShort,
      xxh3HashSecretIntScratch, xxh3HashSecretHexScratch, xxh3HashSecretIntoScratch,
      xxh3HashSecretIntStrLong, xxh3HashSecretHexStrLong, xxh3HashSecretIntoStrLong
    );
  }

  static withSecretAndSeed(secret, seed) {
    const secretCopy = copySecret(secret);
    const s = parseSeed64(seed);
    return makeXXH3WithSecretAndSeed(
      XXHash3, 8, secretCopy, s,
      xxh3HashSeedIntStrShort, xxh3HashSeedHexStrShort, xxh3HashSeedIntoStrShort,
      xxh3HashSeedIntScratch, xxh3HashSeedHexScratch, xxh3HashSeedIntoScratch,
      xxh3HashSecretIntScratch, xxh3HashSecretHexScratch, xxh3HashSecretIntoScratch,
      xxh3HashSecretIntStrLong, xxh3HashSecretHexStrLong, xxh3HashSecretIntoStrLong,
      xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedInto
    );
  }
}

const XXH3_SEED0 = Object.freeze({
  byteLength: 8,
  hash: XXHash3.hash,
  hashInt: XXHash3.hashInt,
  hashHex: XXHash3.hashHex,
  hashInto: XXHash3.hashInto,
  hashStream: XXHash3.hashStream,
  hashStreamInt: XXHash3.hashStreamInt,
  hashStreamHex: XXHash3.hashStreamHex,
  createHasher() {
    return new XXHash3();
  }
});

// ══════════════════════════════════════════════════════════════════════
// XXHash128
// ══════════════════════════════════════════════════════════════════════

class XXHash128 {
  #state;
  #mode;
  #seed;
  #secret;

  constructor(seedOrSecret) {
    if (seedOrSecret === INTERNAL_INIT) {
      this.#state = arguments[1];
      this.#mode = arguments[2];
      this.#seed = arguments[3];
      this.#secret = arguments[4];
      return;
    }
    const cfg = parseXXH3CtorArg(seedOrSecret);
    const state = new ArrayBuffer(STATE_SIZE_3);
    initXXH3State(state, cfg.mode, cfg.seed, cfg.secret);
    this.#state = state;
    this.#mode = cfg.mode;
    this.#seed = cfg.seed;
    this.#secret = cfg.secret;
  }

  get byteLength() {
    return 16;
  }

  update(input) {
    const sec = this.#secret;
    if (typeof input === 'string') {
      const len = input.length;
      if (sec === null) {
        if (len <= STR_SHORT_MAX) xxh128StateUpdateStrShort(this.#state, input);
        else if (len <= STR_SCRATCH_MAX_UNITS) xxh128StateUpdateScratch(this.#state, encodeToScratch(input));
        else xxh128StateUpdateStrLong(this.#state, input);
      } else {
        if (len <= STR_SHORT_MAX) xxh128StateUpdateStrShort(this.#state, input, sec);
        else if (len <= STR_SCRATCH_MAX_UNITS) xxh128StateUpdateScratch(this.#state, encodeToScratch(input), sec);
        else xxh128StateUpdateStrLong(this.#state, input, sec);
      }
    } else {
      const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
      if (sec === null) {
        xxh128StateUpdate(this.#state, bin);
      } else {
        xxh128StateUpdate(this.#state, bin, sec);
      }
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(16);
    if (this.#secret === null) {
      xxh128StateDigestInto(this.#state, buf);
    } else {
      xxh128StateDigestInto(this.#state, buf, undefined, this.#secret);
    }
    return buf;
  }

  digestInt() {
    return this.#secret === null
      ? xxh128StateDigestInt(this.#state)
      : xxh128StateDigestInt(this.#state, this.#secret);
  }

  digestHex() {
    return this.#secret === null
      ? xxh128StateDigestHex(this.#state)
      : xxh128StateDigestHex(this.#state, this.#secret);
  }

  digestInto(out, offset) {
    if (this.#secret === null) {
      return offset === undefined
        ? xxh128StateDigestInto(this.#state, out)
        : xxh128StateDigestInto(this.#state, out, offset);
    }
    return xxh128StateDigestInto(this.#state, out, offset, this.#secret);
  }

  reset() {
    initXXH3State(this.#state, this.#mode, this.#seed, this.#secret);
    return this;
  }

  clone() {
    const nextState = new ArrayBuffer(STATE_SIZE_3);
    if (this.#secret === null) {
      xxh3StateClone(this.#state, nextState);
    } else {
      xxh3StateClone(this.#state, nextState, this.#secret);
    }
    return new XXHash128(INTERNAL_INIT, nextState, this.#mode, this.#seed, this.#secret);
  }

  static get byteLength() {
    return 16;
  }

  static hash(input) {
    const buf = Buffer.allocUnsafe(16);
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) xxh128HashIntoStrShort(input, buf);
      else if (len <= STR_SCRATCH_MAX_UNITS) xxh128HashIntoScratch(encodeToScratch(input), buf);
      else xxh128HashIntoStrLong(input, buf);
      return buf;
    }
    xxh128HashInto(ArrayBuffer.isView(input) ? input : normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh128HashIntStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh128HashIntScratch(encodeToScratch(input));
      return xxh128HashIntStrLong(input);
    }
    return xxh128HashInt(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashHex(input) {
    if (typeof input === 'string') {
      const len = input.length;
      if (len <= STR_SHORT_MAX) return xxh128HashHexStrShort(input);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh128HashHexScratch(encodeToScratch(input));
      return xxh128HashHexStrLong(input);
    }
    return xxh128HashHex(ArrayBuffer.isView(input) ? input : normalizeNonView(input));
  }

  static hashInto(input, out, offset) {
    if (typeof input === 'string') {
      const len = input.length;
      if (offset === undefined) {
        if (len <= STR_SHORT_MAX) return xxh128HashIntoStrShort(input, out);
        if (len <= STR_SCRATCH_MAX_UNITS) return xxh128HashIntoScratch(encodeToScratch(input), out);
        return xxh128HashIntoStrLong(input, out);
      }
      if (len <= STR_SHORT_MAX) return xxh128HashIntoStrShort(input, out, offset);
      if (len <= STR_SCRATCH_MAX_UNITS) return xxh128HashIntoScratch(encodeToScratch(input), out, offset);
      return xxh128HashIntoStrLong(input, out, offset);
    }
    const bin = ArrayBuffer.isView(input) ? input : normalizeNonView(input);
    return offset === undefined ? xxh128HashInto(bin, out) : xxh128HashInto(bin, out, offset);
  }

  static hashStream(stream) {
    return consumeStream(new XXHash128(), stream).then((h) => h.digest());
  }

  static hashStreamInt(stream) {
    return consumeStream(new XXHash128(), stream).then((h) => h.digestInt());
  }

  static hashStreamHex(stream) {
    return consumeStream(new XXHash128(), stream).then((h) => h.digestHex());
  }

  static createHasher(seedOrSecret) {
    return new XXHash128(seedOrSecret);
  }

  static withSeed(seed) {
    const s = parseSeed64(seed);
    if (s === 0n) return XXH128_SEED0;
    return makeXXH3WithSeed(
      XXHash128, 16, s,
      xxh128HashSeedInt, xxh128HashSeedHex, xxh128HashSeedInto,
      xxh128HashSeedIntStrShort, xxh128HashSeedHexStrShort, xxh128HashSeedIntoStrShort,
      xxh128HashSeedIntScratch, xxh128HashSeedHexScratch, xxh128HashSeedIntoScratch,
      xxh128HashSecretIntScratch, xxh128HashSecretHexScratch, xxh128HashSecretIntoScratch,
      xxh128HashSecretIntStrLong, xxh128HashSecretHexStrLong, xxh128HashSecretIntoStrLong,
      xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedInto
    );
  }

  static withSecret(secret) {
    const secretCopy = copySecret(secret);
    return makeXXH3WithSecret(
      XXHash128, 16, secretCopy,
      xxh128HashSecretInt, xxh128HashSecretHex, xxh128HashSecretInto,
      xxh128HashSecretIntStrShort, xxh128HashSecretHexStrShort, xxh128HashSecretIntoStrShort,
      xxh128HashSecretIntScratch, xxh128HashSecretHexScratch, xxh128HashSecretIntoScratch,
      xxh128HashSecretIntStrLong, xxh128HashSecretHexStrLong, xxh128HashSecretIntoStrLong
    );
  }

  static withSecretAndSeed(secret, seed) {
    const secretCopy = copySecret(secret);
    const s = parseSeed64(seed);
    return makeXXH3WithSecretAndSeed(
      XXHash128, 16, secretCopy, s,
      xxh128HashSeedIntStrShort, xxh128HashSeedHexStrShort, xxh128HashSeedIntoStrShort,
      xxh128HashSeedIntScratch, xxh128HashSeedHexScratch, xxh128HashSeedIntoScratch,
      xxh128HashSecretIntScratch, xxh128HashSecretHexScratch, xxh128HashSecretIntoScratch,
      xxh128HashSecretIntStrLong, xxh128HashSecretHexStrLong, xxh128HashSecretIntoStrLong,
      xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedInto
    );
  }
}

const XXH128_SEED0 = Object.freeze({
  byteLength: 16,
  hash: XXHash128.hash,
  hashInt: XXHash128.hashInt,
  hashHex: XXHash128.hashHex,
  hashInto: XXHash128.hashInto,
  hashStream: XXHash128.hashStream,
  hashStreamInt: XXHash128.hashStreamInt,
  hashStreamHex: XXHash128.hashStreamHex,
  createHasher() {
    return new XXHash128();
  }
});

exports.XXHash32 = XXHash32;
exports.XXHash64 = XXHash64;
exports.XXHash3 = XXHash3;
exports.XXHash128 = XXHash128;
