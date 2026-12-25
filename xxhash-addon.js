'use strict';

const { types } = require('util');

let binding;
try {
  binding = require('node-gyp-build')(__dirname);
} catch (err) {
  const loadError = new Error(
    `Failed to load native addon for ${process.platform}-${process.arch}: ${err && err.message ? err.message : err}\n` +
    'xxhash-addon ships prebuilt binaries for Linux (x64/arm64, glibc >= 2.28 and musl), macOS (x64/arm64), and Windows (x64/arm64).\n' +
    'If your platform is not yet supported, please open an issue at https://github.com/ktrongnhan/xxhash-addon/issues.'
  );
  loadError.cause = err;
  throw loadError;
}

const { isAnyArrayBuffer, isSharedArrayBuffer } = types;

const STATE_SIZE_32 = binding.stateSizes.xxh32;
const STATE_SIZE_64 = binding.stateSizes.xxh64;
const STATE_SIZE_3 = binding.stateSizes.xxh3;

const XXH3_MIDSIZE_MAX = 240;
const XXH3_SECRET_SIZE_MIN = 136;

const MAX_U32 = 0xffffffff;
const MAX_U64 = 0xffffffffffffffffn;
const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;

// Single fixed L1-resident scratch buffer (16 KiB = 50% of 32 KiB L1d on x64)
// and per-isolate reusable streaming states for zero-allocation UTF-8 string hashing.
const STR_SCRATCH_SIZE = 16384;
const STR_SCRATCH = Buffer.allocUnsafeSlow(STR_SCRATCH_SIZE);
const TEXT_ENCODER = new TextEncoder();
const SCRATCH_STATE_32 = new ArrayBuffer(STATE_SIZE_32);
const SCRATCH_STATE_64 = new ArrayBuffer(STATE_SIZE_64);
const SCRATCH_STATE_3 = new ArrayBuffer(STATE_SIZE_3);

function normalizeNonView(input) {
  return isSharedArrayBuffer(input) ? new Uint8Array(input) : input;
}

function encodeChunk(str, offset) {
  const len = str.length;
  if (offset === 0 && len <= STR_SCRATCH_SIZE) {
    return TEXT_ENCODER.encodeInto(str, STR_SCRATCH);
  }
  let end = offset + STR_SCRATCH_SIZE;
  if (end < len) {
    const last = str.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      end--;
    }
    return TEXT_ENCODER.encodeInto(str.slice(offset, end), STR_SCRATCH);
  }
  return TEXT_ENCODER.encodeInto(str.slice(offset), STR_SCRATCH);
}

function updateStateWithString(state, str, updateSliceFn, secret) {
  const len = str.length;
  if (len === 0) return;
  let offset = 0;
  while (offset < len) {
    const r = encodeChunk(str, offset);
    if (secret === null) {
      updateSliceFn(state, STR_SCRATCH, r.written);
    } else {
      updateSliceFn(state, STR_SCRATCH, r.written, secret);
    }
    offset += r.read;
  }
}

function streamStringTail(state, str, firstRead, firstWritten, updateSliceFn, secret) {
  if (secret === null) {
    updateSliceFn(state, STR_SCRATCH, firstWritten);
  } else {
    updateSliceFn(state, STR_SCRATCH, firstWritten, secret);
  }
  const len = str.length;
  let offset = firstRead;
  while (offset < len) {
    const r = encodeChunk(str, offset);
    if (secret === null) {
      updateSliceFn(state, STR_SCRATCH, r.written);
    } else {
      updateSliceFn(state, STR_SCRATCH, r.written, secret);
    }
    offset += r.read;
  }
}

function binaryByteLength(bin) {
  if (ArrayBuffer.isView(bin) || isAnyArrayBuffer(bin)) {
    return bin.byteLength;
  }
  return -1;
}

function noop() {}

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
    if (stream.destroyed || stream.closed) {
      return Promise.reject(new Error('Stream closed prematurely'));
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
            // Swallow any late/destroy error events so the stream cannot crash the process.
            stream.on('error', noop);
            if (typeof stream.destroy === 'function') {
              stream.destroy(err);
            } else if (typeof stream.pause === 'function') {
              stream.pause();
            }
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
      // Attach terminal listeners before 'data', which switches Readable into flowing mode.
      stream.on('error', onError);
      stream.on('end', onEnd);
      stream.on('close', onClose);
      stream.on('data', onData);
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
      } catch (err) {
        try {
          await reader.cancel(err);
        } catch (_) {
          // Ignore secondary cancel failures; propagate the original error.
        }
        throw err;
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
  xxh32HashInt, xxh32HashHex, xxh32HashBuf,
  xxh32HashSeedInt, xxh32HashSeedHex, xxh32HashSeedBuf,
  xxh32HashSliceInt, xxh32HashSliceHex, xxh32HashSliceBuf,
  xxh32HashSeedSliceInt, xxh32HashSeedSliceHex, xxh32HashSeedSliceBuf,
  xxh32StateReset, xxh32StateUpdate, xxh32StateUpdateSlice,
  xxh32StateDigestInt, xxh32StateDigestHex, xxh32StateDigestBuf, xxh32StateClone
} = binding;

function hashXXH32StringBuf(str, buf) {
  if (str.length === 0) {
    xxh32HashSliceBuf(STR_SCRATCH, 0, buf);
    return buf;
  }
  const r = encodeChunk(str, 0);
  if (r.read === str.length) {
    xxh32HashSliceBuf(STR_SCRATCH, r.written, buf);
    return buf;
  }
  xxh32StateReset(SCRATCH_STATE_32, 0);
  streamStringTail(SCRATCH_STATE_32, str, r.read, r.written, xxh32StateUpdateSlice, null);
  xxh32StateDigestBuf(SCRATCH_STATE_32, buf);
  return buf;
}

function hashXXH32StringInt(str) {
  if (str.length === 0) return xxh32HashSliceInt(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh32HashSliceInt(STR_SCRATCH, r.written);
  xxh32StateReset(SCRATCH_STATE_32, 0);
  streamStringTail(SCRATCH_STATE_32, str, r.read, r.written, xxh32StateUpdateSlice, null);
  return xxh32StateDigestInt(SCRATCH_STATE_32);
}

function hashXXH32StringHex(str) {
  if (str.length === 0) return xxh32HashSliceHex(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh32HashSliceHex(STR_SCRATCH, r.written);
  xxh32StateReset(SCRATCH_STATE_32, 0);
  streamStringTail(SCRATCH_STATE_32, str, r.read, r.written, xxh32StateUpdateSlice, null);
  return xxh32StateDigestHex(SCRATCH_STATE_32);
}

function hashXXH32SeedStringBuf(str, seed, buf) {
  if (str.length === 0) {
    xxh32HashSeedSliceBuf(STR_SCRATCH, 0, seed, buf);
    return buf;
  }
  const r = encodeChunk(str, 0);
  if (r.read === str.length) {
    xxh32HashSeedSliceBuf(STR_SCRATCH, r.written, seed, buf);
    return buf;
  }
  xxh32StateReset(SCRATCH_STATE_32, seed);
  streamStringTail(SCRATCH_STATE_32, str, r.read, r.written, xxh32StateUpdateSlice, null);
  xxh32StateDigestBuf(SCRATCH_STATE_32, buf);
  return buf;
}

function hashXXH32SeedStringInt(str, seed) {
  if (str.length === 0) return xxh32HashSeedSliceInt(STR_SCRATCH, 0, seed);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh32HashSeedSliceInt(STR_SCRATCH, r.written, seed);
  xxh32StateReset(SCRATCH_STATE_32, seed);
  streamStringTail(SCRATCH_STATE_32, str, r.read, r.written, xxh32StateUpdateSlice, null);
  return xxh32StateDigestInt(SCRATCH_STATE_32);
}

function hashXXH32SeedStringHex(str, seed) {
  if (str.length === 0) return xxh32HashSeedSliceHex(STR_SCRATCH, 0, seed);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh32HashSeedSliceHex(STR_SCRATCH, r.written, seed);
  xxh32StateReset(SCRATCH_STATE_32, seed);
  streamStringTail(SCRATCH_STATE_32, str, r.read, r.written, xxh32StateUpdateSlice, null);
  return xxh32StateDigestHex(SCRATCH_STATE_32);
}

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
    if (ArrayBuffer.isView(input)) {
      xxh32StateUpdate(this.#state, input);
    } else if (typeof input === 'string') {
      updateStateWithString(this.#state, input, xxh32StateUpdateSlice, null);
    } else {
      xxh32StateUpdate(this.#state, normalizeNonView(input));
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(4);
    xxh32StateDigestBuf(this.#state, buf);
    return buf;
  }

  digestInt() {
    return xxh32StateDigestInt(this.#state);
  }

  digestHex() {
    return xxh32StateDigestHex(this.#state);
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
    if (ArrayBuffer.isView(input)) {
      xxh32HashBuf(input, buf);
      return buf;
    }
    if (typeof input === 'string') {
      return hashXXH32StringBuf(input, buf);
    }
    xxh32HashBuf(normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (ArrayBuffer.isView(input)) return xxh32HashInt(input);
    if (typeof input === 'string') return hashXXH32StringInt(input);
    return xxh32HashInt(normalizeNonView(input));
  }

  static hashHex(input) {
    if (ArrayBuffer.isView(input)) return xxh32HashHex(input);
    if (typeof input === 'string') return hashXXH32StringHex(input);
    return xxh32HashHex(normalizeNonView(input));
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
        if (ArrayBuffer.isView(input)) {
          xxh32HashSeedBuf(input, s, buf);
          return buf;
        }
        if (typeof input === 'string') {
          return hashXXH32SeedStringBuf(input, s, buf);
        }
        xxh32HashSeedBuf(normalizeNonView(input), s, buf);
        return buf;
      },
      hashInt(input) {
        if (ArrayBuffer.isView(input)) return xxh32HashSeedInt(input, s);
        if (typeof input === 'string') return hashXXH32SeedStringInt(input, s);
        return xxh32HashSeedInt(normalizeNonView(input), s);
      },
      hashHex(input) {
        if (ArrayBuffer.isView(input)) return xxh32HashSeedHex(input, s);
        if (typeof input === 'string') return hashXXH32SeedStringHex(input, s);
        return xxh32HashSeedHex(normalizeNonView(input), s);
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
  xxh64HashInt, xxh64HashHex, xxh64HashBuf,
  xxh64HashSeedInt, xxh64HashSeedHex, xxh64HashSeedBuf,
  xxh64HashSliceInt, xxh64HashSliceHex, xxh64HashSliceBuf,
  xxh64HashSeedSliceInt, xxh64HashSeedSliceHex, xxh64HashSeedSliceBuf,
  xxh64StateReset, xxh64StateUpdate, xxh64StateUpdateSlice,
  xxh64StateDigestInt, xxh64StateDigestHex, xxh64StateDigestBuf, xxh64StateClone
} = binding;

function hashXXH64StringBuf(str, buf) {
  if (str.length === 0) {
    xxh64HashSliceBuf(STR_SCRATCH, 0, buf);
    return buf;
  }
  const r = encodeChunk(str, 0);
  if (r.read === str.length) {
    xxh64HashSliceBuf(STR_SCRATCH, r.written, buf);
    return buf;
  }
  xxh64StateReset(SCRATCH_STATE_64, 0n);
  streamStringTail(SCRATCH_STATE_64, str, r.read, r.written, xxh64StateUpdateSlice, null);
  xxh64StateDigestBuf(SCRATCH_STATE_64, buf);
  return buf;
}

function hashXXH64StringInt(str) {
  if (str.length === 0) return xxh64HashSliceInt(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh64HashSliceInt(STR_SCRATCH, r.written);
  xxh64StateReset(SCRATCH_STATE_64, 0n);
  streamStringTail(SCRATCH_STATE_64, str, r.read, r.written, xxh64StateUpdateSlice, null);
  return xxh64StateDigestInt(SCRATCH_STATE_64);
}

function hashXXH64StringHex(str) {
  if (str.length === 0) return xxh64HashSliceHex(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh64HashSliceHex(STR_SCRATCH, r.written);
  xxh64StateReset(SCRATCH_STATE_64, 0n);
  streamStringTail(SCRATCH_STATE_64, str, r.read, r.written, xxh64StateUpdateSlice, null);
  return xxh64StateDigestHex(SCRATCH_STATE_64);
}

function hashXXH64SeedStringBuf(str, seed, buf) {
  if (str.length === 0) {
    xxh64HashSeedSliceBuf(STR_SCRATCH, 0, seed, buf);
    return buf;
  }
  const r = encodeChunk(str, 0);
  if (r.read === str.length) {
    xxh64HashSeedSliceBuf(STR_SCRATCH, r.written, seed, buf);
    return buf;
  }
  xxh64StateReset(SCRATCH_STATE_64, seed);
  streamStringTail(SCRATCH_STATE_64, str, r.read, r.written, xxh64StateUpdateSlice, null);
  xxh64StateDigestBuf(SCRATCH_STATE_64, buf);
  return buf;
}

function hashXXH64SeedStringInt(str, seed) {
  if (str.length === 0) return xxh64HashSeedSliceInt(STR_SCRATCH, 0, seed);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh64HashSeedSliceInt(STR_SCRATCH, r.written, seed);
  xxh64StateReset(SCRATCH_STATE_64, seed);
  streamStringTail(SCRATCH_STATE_64, str, r.read, r.written, xxh64StateUpdateSlice, null);
  return xxh64StateDigestInt(SCRATCH_STATE_64);
}

function hashXXH64SeedStringHex(str, seed) {
  if (str.length === 0) return xxh64HashSeedSliceHex(STR_SCRATCH, 0, seed);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh64HashSeedSliceHex(STR_SCRATCH, r.written, seed);
  xxh64StateReset(SCRATCH_STATE_64, seed);
  streamStringTail(SCRATCH_STATE_64, str, r.read, r.written, xxh64StateUpdateSlice, null);
  return xxh64StateDigestHex(SCRATCH_STATE_64);
}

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
    if (ArrayBuffer.isView(input)) {
      xxh64StateUpdate(this.#state, input);
    } else if (typeof input === 'string') {
      updateStateWithString(this.#state, input, xxh64StateUpdateSlice, null);
    } else {
      xxh64StateUpdate(this.#state, normalizeNonView(input));
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(8);
    xxh64StateDigestBuf(this.#state, buf);
    return buf;
  }

  digestInt() {
    return xxh64StateDigestInt(this.#state);
  }

  digestHex() {
    return xxh64StateDigestHex(this.#state);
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
    if (ArrayBuffer.isView(input)) {
      xxh64HashBuf(input, buf);
      return buf;
    }
    if (typeof input === 'string') {
      return hashXXH64StringBuf(input, buf);
    }
    xxh64HashBuf(normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (ArrayBuffer.isView(input)) return xxh64HashInt(input);
    if (typeof input === 'string') return hashXXH64StringInt(input);
    return xxh64HashInt(normalizeNonView(input));
  }

  static hashHex(input) {
    if (ArrayBuffer.isView(input)) return xxh64HashHex(input);
    if (typeof input === 'string') return hashXXH64StringHex(input);
    return xxh64HashHex(normalizeNonView(input));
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
        if (ArrayBuffer.isView(input)) {
          xxh64HashSeedBuf(input, s, buf);
          return buf;
        }
        if (typeof input === 'string') {
          return hashXXH64SeedStringBuf(input, s, buf);
        }
        xxh64HashSeedBuf(normalizeNonView(input), s, buf);
        return buf;
      },
      hashInt(input) {
        if (ArrayBuffer.isView(input)) return xxh64HashSeedInt(input, s);
        if (typeof input === 'string') return hashXXH64SeedStringInt(input, s);
        return xxh64HashSeedInt(normalizeNonView(input), s);
      },
      hashHex(input) {
        if (ArrayBuffer.isView(input)) return xxh64HashSeedHex(input, s);
        if (typeof input === 'string') return hashXXH64SeedStringHex(input, s);
        return xxh64HashSeedHex(normalizeNonView(input), s);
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

  xxh3HashInt, xxh3HashHex, xxh3HashBuf,
  xxh3HashSeedInt, xxh3HashSeedHex, xxh3HashSeedBuf,
  xxh3HashSecretInt, xxh3HashSecretHex, xxh3HashSecretBuf,
  xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedBuf,
  xxh3HashSliceInt, xxh3HashSliceHex, xxh3HashSliceBuf,
  xxh3HashSeedSliceInt, xxh3HashSeedSliceHex, xxh3HashSeedSliceBuf,
  xxh3HashSecretSliceInt, xxh3HashSecretSliceHex, xxh3HashSecretSliceBuf,
  xxh3HashSecretAndSeedSliceInt, xxh3HashSecretAndSeedSliceHex, xxh3HashSecretAndSeedSliceBuf,
  xxh3StateUpdate, xxh3StateUpdateSlice,
  xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf,

  xxh128HashInt, xxh128HashHex, xxh128HashBuf,
  xxh128HashSeedInt, xxh128HashSeedHex, xxh128HashSeedBuf,
  xxh128HashSecretInt, xxh128HashSecretHex, xxh128HashSecretBuf,
  xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedBuf,
  xxh128HashSliceInt, xxh128HashSliceHex, xxh128HashSliceBuf,
  xxh128HashSeedSliceInt, xxh128HashSeedSliceHex, xxh128HashSeedSliceBuf,
  xxh128HashSecretSliceInt, xxh128HashSecretSliceHex, xxh128HashSecretSliceBuf,
  xxh128HashSecretAndSeedSliceInt, xxh128HashSecretAndSeedSliceHex, xxh128HashSecretAndSeedSliceBuf,
  xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestBuf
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

function hashXXH3StringBuf(str, buf) {
  if (str.length === 0) {
    xxh3HashSliceBuf(STR_SCRATCH, 0, buf);
    return buf;
  }
  const r = encodeChunk(str, 0);
  if (r.read === str.length) {
    xxh3HashSliceBuf(STR_SCRATCH, r.written, buf);
    return buf;
  }
  xxh3StateReset(SCRATCH_STATE_3);
  streamStringTail(SCRATCH_STATE_3, str, r.read, r.written, xxh3StateUpdateSlice, null);
  xxh3StateDigestBuf(SCRATCH_STATE_3, buf);
  return buf;
}

function hashXXH3StringInt(str) {
  if (str.length === 0) return xxh3HashSliceInt(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh3HashSliceInt(STR_SCRATCH, r.written);
  xxh3StateReset(SCRATCH_STATE_3);
  streamStringTail(SCRATCH_STATE_3, str, r.read, r.written, xxh3StateUpdateSlice, null);
  return xxh3StateDigestInt(SCRATCH_STATE_3);
}

function hashXXH3StringHex(str) {
  if (str.length === 0) return xxh3HashSliceHex(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh3HashSliceHex(STR_SCRATCH, r.written);
  xxh3StateReset(SCRATCH_STATE_3);
  streamStringTail(SCRATCH_STATE_3, str, r.read, r.written, xxh3StateUpdateSlice, null);
  return xxh3StateDigestHex(SCRATCH_STATE_3);
}

function hashXXH128StringBuf(str, buf) {
  if (str.length === 0) {
    xxh128HashSliceBuf(STR_SCRATCH, 0, buf);
    return buf;
  }
  const r = encodeChunk(str, 0);
  if (r.read === str.length) {
    xxh128HashSliceBuf(STR_SCRATCH, r.written, buf);
    return buf;
  }
  xxh3StateReset(SCRATCH_STATE_3);
  streamStringTail(SCRATCH_STATE_3, str, r.read, r.written, xxh3StateUpdateSlice, null);
  xxh128StateDigestBuf(SCRATCH_STATE_3, buf);
  return buf;
}

function hashXXH128StringInt(str) {
  if (str.length === 0) return xxh128HashSliceInt(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh128HashSliceInt(STR_SCRATCH, r.written);
  xxh3StateReset(SCRATCH_STATE_3);
  streamStringTail(SCRATCH_STATE_3, str, r.read, r.written, xxh3StateUpdateSlice, null);
  return xxh128StateDigestInt(SCRATCH_STATE_3);
}

function hashXXH128StringHex(str) {
  if (str.length === 0) return xxh128HashSliceHex(STR_SCRATCH, 0);
  const r = encodeChunk(str, 0);
  if (r.read === str.length) return xxh128HashSliceHex(STR_SCRATCH, r.written);
  xxh3StateReset(SCRATCH_STATE_3);
  streamStringTail(SCRATCH_STATE_3, str, r.read, r.written, xxh3StateUpdateSlice, null);
  return xxh128StateDigestHex(SCRATCH_STATE_3);
}

function makeXXH3WithSeed(
  Cls, width, seed,
  fnSeedInt, fnSeedHex, fnSeedBuf,
  fnSecSeedInt, fnSecSeedHex, fnSecSeedBuf,
  fnSeedSliceInt, fnSeedSliceHex, fnSeedSliceBuf,
  fnSecSeedSliceInt, fnSecSeedSliceHex, fnSecSeedSliceBuf,
  fnStateDigestInt, fnStateDigestHex, fnStateDigestBuf
) {
  let derivedSecret = null;
  function getDerived() {
    if (derivedSecret === null) {
      derivedSecret = deriveSecretFromSeed(seed);
    }
    return derivedSecret;
  }

  function hash(input) {
    const buf = Buffer.allocUnsafe(width);
    if (ArrayBuffer.isView(input)) {
      if (input.byteLength > XXH3_MIDSIZE_MAX) {
        fnSecSeedBuf(input, getDerived(), seed, buf);
      } else {
        fnSeedBuf(input, seed, buf);
      }
      return buf;
    }
    if (typeof input === 'string') {
      if (input.length === 0) {
        fnSeedSliceBuf(STR_SCRATCH, 0, seed, buf);
        return buf;
      }
      const r = encodeChunk(input, 0);
      if (r.read === input.length) {
        if (r.written > XXH3_MIDSIZE_MAX) {
          fnSecSeedSliceBuf(STR_SCRATCH, r.written, getDerived(), seed, buf);
        } else {
          fnSeedSliceBuf(STR_SCRATCH, r.written, seed, buf);
        }
        return buf;
      }
      const sec = getDerived();
      xxh3StateResetSecretAndSeed(SCRATCH_STATE_3, sec, seed);
      streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, sec);
      fnStateDigestBuf(SCRATCH_STATE_3, buf, sec);
      return buf;
    }
    const bin = normalizeNonView(input);
    if (binaryByteLength(bin) > XXH3_MIDSIZE_MAX) {
      fnSecSeedBuf(bin, getDerived(), seed, buf);
    } else {
      fnSeedBuf(bin, seed, buf);
    }
    return buf;
  }

  function hashInt(input) {
    if (ArrayBuffer.isView(input)) {
      if (input.byteLength > XXH3_MIDSIZE_MAX) {
        return fnSecSeedInt(input, getDerived(), seed);
      }
      return fnSeedInt(input, seed);
    }
    if (typeof input === 'string') {
      if (input.length === 0) return fnSeedSliceInt(STR_SCRATCH, 0, seed);
      const r = encodeChunk(input, 0);
      if (r.read === input.length) {
        if (r.written > XXH3_MIDSIZE_MAX) {
          return fnSecSeedSliceInt(STR_SCRATCH, r.written, getDerived(), seed);
        }
        return fnSeedSliceInt(STR_SCRATCH, r.written, seed);
      }
      const sec = getDerived();
      xxh3StateResetSecretAndSeed(SCRATCH_STATE_3, sec, seed);
      streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, sec);
      return fnStateDigestInt(SCRATCH_STATE_3, sec);
    }
    const bin = normalizeNonView(input);
    if (binaryByteLength(bin) > XXH3_MIDSIZE_MAX) {
      return fnSecSeedInt(bin, getDerived(), seed);
    }
    return fnSeedInt(bin, seed);
  }

  function hashHex(input) {
    if (ArrayBuffer.isView(input)) {
      if (input.byteLength > XXH3_MIDSIZE_MAX) {
        return fnSecSeedHex(input, getDerived(), seed);
      }
      return fnSeedHex(input, seed);
    }
    if (typeof input === 'string') {
      if (input.length === 0) return fnSeedSliceHex(STR_SCRATCH, 0, seed);
      const r = encodeChunk(input, 0);
      if (r.read === input.length) {
        if (r.written > XXH3_MIDSIZE_MAX) {
          return fnSecSeedSliceHex(STR_SCRATCH, r.written, getDerived(), seed);
        }
        return fnSeedSliceHex(STR_SCRATCH, r.written, seed);
      }
      const sec = getDerived();
      xxh3StateResetSecretAndSeed(SCRATCH_STATE_3, sec, seed);
      streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, sec);
      return fnStateDigestHex(SCRATCH_STATE_3, sec);
    }
    const bin = normalizeNonView(input);
    if (binaryByteLength(bin) > XXH3_MIDSIZE_MAX) {
      return fnSecSeedHex(bin, getDerived(), seed);
    }
    return fnSeedHex(bin, seed);
  }

  return {
    byteLength: width,
    hash,
    hashInt,
    hashHex,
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
  fnSecInt, fnSecHex, fnSecBuf,
  fnSecSliceInt, fnSecSliceHex, fnSecSliceBuf,
  fnStateDigestInt, fnStateDigestHex, fnStateDigestBuf
) {
  function createHasher() {
    const state = new ArrayBuffer(STATE_SIZE_3);
    xxh3StateResetSecret(state, secretCopy);
    return new Cls(INTERNAL_INIT, state, MODE_SECRET, 0n, secretCopy);
  }

  return {
    byteLength: width,
    hash(input) {
      const buf = Buffer.allocUnsafe(width);
      if (ArrayBuffer.isView(input)) {
        fnSecBuf(input, secretCopy, buf);
        return buf;
      }
      if (typeof input === 'string') {
        if (input.length === 0) {
          fnSecSliceBuf(STR_SCRATCH, 0, secretCopy, buf);
          return buf;
        }
        const r = encodeChunk(input, 0);
        if (r.read === input.length) {
          fnSecSliceBuf(STR_SCRATCH, r.written, secretCopy, buf);
          return buf;
        }
        xxh3StateResetSecret(SCRATCH_STATE_3, secretCopy);
        streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, secretCopy);
        fnStateDigestBuf(SCRATCH_STATE_3, buf, secretCopy);
        return buf;
      }
      fnSecBuf(normalizeNonView(input), secretCopy, buf);
      return buf;
    },
    hashInt(input) {
      if (ArrayBuffer.isView(input)) return fnSecInt(input, secretCopy);
      if (typeof input === 'string') {
        if (input.length === 0) return fnSecSliceInt(STR_SCRATCH, 0, secretCopy);
        const r = encodeChunk(input, 0);
        if (r.read === input.length) return fnSecSliceInt(STR_SCRATCH, r.written, secretCopy);
        xxh3StateResetSecret(SCRATCH_STATE_3, secretCopy);
        streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, secretCopy);
        return fnStateDigestInt(SCRATCH_STATE_3, secretCopy);
      }
      return fnSecInt(normalizeNonView(input), secretCopy);
    },
    hashHex(input) {
      if (ArrayBuffer.isView(input)) return fnSecHex(input, secretCopy);
      if (typeof input === 'string') {
        if (input.length === 0) return fnSecSliceHex(STR_SCRATCH, 0, secretCopy);
        const r = encodeChunk(input, 0);
        if (r.read === input.length) return fnSecSliceHex(STR_SCRATCH, r.written, secretCopy);
        xxh3StateResetSecret(SCRATCH_STATE_3, secretCopy);
        streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, secretCopy);
        return fnStateDigestHex(SCRATCH_STATE_3, secretCopy);
      }
      return fnSecHex(normalizeNonView(input), secretCopy);
    },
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
  fnSecSeedInt, fnSecSeedHex, fnSecSeedBuf,
  fnSecSeedSliceInt, fnSecSeedSliceHex, fnSecSeedSliceBuf,
  fnStateDigestInt, fnStateDigestHex, fnStateDigestBuf
) {
  function createHasher() {
    const state = new ArrayBuffer(STATE_SIZE_3);
    xxh3StateResetSecretAndSeed(state, secretCopy, seed);
    return new Cls(INTERNAL_INIT, state, MODE_SECRET_AND_SEED, seed, secretCopy);
  }

  return {
    byteLength: width,
    hash(input) {
      const buf = Buffer.allocUnsafe(width);
      if (ArrayBuffer.isView(input)) {
        fnSecSeedBuf(input, secretCopy, seed, buf);
        return buf;
      }
      if (typeof input === 'string') {
        if (input.length === 0) {
          fnSecSeedSliceBuf(STR_SCRATCH, 0, secretCopy, seed, buf);
          return buf;
        }
        const r = encodeChunk(input, 0);
        if (r.read === input.length) {
          fnSecSeedSliceBuf(STR_SCRATCH, r.written, secretCopy, seed, buf);
          return buf;
        }
        xxh3StateResetSecretAndSeed(SCRATCH_STATE_3, secretCopy, seed);
        streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, secretCopy);
        fnStateDigestBuf(SCRATCH_STATE_3, buf, secretCopy);
        return buf;
      }
      fnSecSeedBuf(normalizeNonView(input), secretCopy, seed, buf);
      return buf;
    },
    hashInt(input) {
      if (ArrayBuffer.isView(input)) return fnSecSeedInt(input, secretCopy, seed);
      if (typeof input === 'string') {
        if (input.length === 0) return fnSecSeedSliceInt(STR_SCRATCH, 0, secretCopy, seed);
        const r = encodeChunk(input, 0);
        if (r.read === input.length) return fnSecSeedSliceInt(STR_SCRATCH, r.written, secretCopy, seed);
        xxh3StateResetSecretAndSeed(SCRATCH_STATE_3, secretCopy, seed);
        streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, secretCopy);
        return fnStateDigestInt(SCRATCH_STATE_3, secretCopy);
      }
      return fnSecSeedInt(normalizeNonView(input), secretCopy, seed);
    },
    hashHex(input) {
      if (ArrayBuffer.isView(input)) return fnSecSeedHex(input, secretCopy, seed);
      if (typeof input === 'string') {
        if (input.length === 0) return fnSecSeedSliceHex(STR_SCRATCH, 0, secretCopy, seed);
        const r = encodeChunk(input, 0);
        if (r.read === input.length) return fnSecSeedSliceHex(STR_SCRATCH, r.written, secretCopy, seed);
        xxh3StateResetSecretAndSeed(SCRATCH_STATE_3, secretCopy, seed);
        streamStringTail(SCRATCH_STATE_3, input, r.read, r.written, xxh3StateUpdateSlice, secretCopy);
        return fnStateDigestHex(SCRATCH_STATE_3, secretCopy);
      }
      return fnSecSeedHex(normalizeNonView(input), secretCopy, seed);
    },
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
    if (ArrayBuffer.isView(input)) {
      if (this.#secret === null) {
        xxh3StateUpdate(this.#state, input);
      } else {
        xxh3StateUpdate(this.#state, input, this.#secret);
      }
    } else if (typeof input === 'string') {
      updateStateWithString(this.#state, input, xxh3StateUpdateSlice, this.#secret);
    } else {
      const bin = normalizeNonView(input);
      if (this.#secret === null) {
        xxh3StateUpdate(this.#state, bin);
      } else {
        xxh3StateUpdate(this.#state, bin, this.#secret);
      }
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(8);
    if (this.#secret === null) {
      xxh3StateDigestBuf(this.#state, buf);
    } else {
      xxh3StateDigestBuf(this.#state, buf, this.#secret);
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
    if (ArrayBuffer.isView(input)) {
      xxh3HashBuf(input, buf);
      return buf;
    }
    if (typeof input === 'string') {
      return hashXXH3StringBuf(input, buf);
    }
    xxh3HashBuf(normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (ArrayBuffer.isView(input)) return xxh3HashInt(input);
    if (typeof input === 'string') return hashXXH3StringInt(input);
    return xxh3HashInt(normalizeNonView(input));
  }

  static hashHex(input) {
    if (ArrayBuffer.isView(input)) return xxh3HashHex(input);
    if (typeof input === 'string') return hashXXH3StringHex(input);
    return xxh3HashHex(normalizeNonView(input));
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
      xxh3HashSeedInt, xxh3HashSeedHex, xxh3HashSeedBuf,
      xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedBuf,
      xxh3HashSeedSliceInt, xxh3HashSeedSliceHex, xxh3HashSeedSliceBuf,
      xxh3HashSecretAndSeedSliceInt, xxh3HashSecretAndSeedSliceHex, xxh3HashSecretAndSeedSliceBuf,
      xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf
    );
  }

  static withSecret(secret) {
    const secretCopy = copySecret(secret);
    return makeXXH3WithSecret(
      XXHash3, 8, secretCopy,
      xxh3HashSecretInt, xxh3HashSecretHex, xxh3HashSecretBuf,
      xxh3HashSecretSliceInt, xxh3HashSecretSliceHex, xxh3HashSecretSliceBuf,
      xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf
    );
  }

  static withSecretAndSeed(secret, seed) {
    const secretCopy = copySecret(secret);
    const s = parseSeed64(seed);
    return makeXXH3WithSecretAndSeed(
      XXHash3, 8, secretCopy, s,
      xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedBuf,
      xxh3HashSecretAndSeedSliceInt, xxh3HashSecretAndSeedSliceHex, xxh3HashSecretAndSeedSliceBuf,
      xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf
    );
  }
}

const XXH3_SEED0 = Object.freeze({
  byteLength: 8,
  hash: XXHash3.hash,
  hashInt: XXHash3.hashInt,
  hashHex: XXHash3.hashHex,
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
    if (ArrayBuffer.isView(input)) {
      if (this.#secret === null) {
        xxh3StateUpdate(this.#state, input);
      } else {
        xxh3StateUpdate(this.#state, input, this.#secret);
      }
    } else if (typeof input === 'string') {
      updateStateWithString(this.#state, input, xxh3StateUpdateSlice, this.#secret);
    } else {
      const bin = normalizeNonView(input);
      if (this.#secret === null) {
        xxh3StateUpdate(this.#state, bin);
      } else {
        xxh3StateUpdate(this.#state, bin, this.#secret);
      }
    }
    return this;
  }

  digest() {
    const buf = Buffer.allocUnsafe(16);
    if (this.#secret === null) {
      xxh128StateDigestBuf(this.#state, buf);
    } else {
      xxh128StateDigestBuf(this.#state, buf, this.#secret);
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
    if (ArrayBuffer.isView(input)) {
      xxh128HashBuf(input, buf);
      return buf;
    }
    if (typeof input === 'string') {
      return hashXXH128StringBuf(input, buf);
    }
    xxh128HashBuf(normalizeNonView(input), buf);
    return buf;
  }

  static hashInt(input) {
    if (ArrayBuffer.isView(input)) return xxh128HashInt(input);
    if (typeof input === 'string') return hashXXH128StringInt(input);
    return xxh128HashInt(normalizeNonView(input));
  }

  static hashHex(input) {
    if (ArrayBuffer.isView(input)) return xxh128HashHex(input);
    if (typeof input === 'string') return hashXXH128StringHex(input);
    return xxh128HashHex(normalizeNonView(input));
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
      xxh128HashSeedInt, xxh128HashSeedHex, xxh128HashSeedBuf,
      xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedBuf,
      xxh128HashSeedSliceInt, xxh128HashSeedSliceHex, xxh128HashSeedSliceBuf,
      xxh128HashSecretAndSeedSliceInt, xxh128HashSecretAndSeedSliceHex, xxh128HashSecretAndSeedSliceBuf,
      xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestBuf
    );
  }

  static withSecret(secret) {
    const secretCopy = copySecret(secret);
    return makeXXH3WithSecret(
      XXHash128, 16, secretCopy,
      xxh128HashSecretInt, xxh128HashSecretHex, xxh128HashSecretBuf,
      xxh128HashSecretSliceInt, xxh128HashSecretSliceHex, xxh128HashSecretSliceBuf,
      xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestBuf
    );
  }

  static withSecretAndSeed(secret, seed) {
    const secretCopy = copySecret(secret);
    const s = parseSeed64(seed);
    return makeXXH3WithSecretAndSeed(
      XXHash128, 16, secretCopy, s,
      xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedBuf,
      xxh128HashSecretAndSeedSliceInt, xxh128HashSecretAndSeedSliceHex, xxh128HashSecretAndSeedSliceBuf,
      xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestBuf
    );
  }
}

const XXH128_SEED0 = Object.freeze({
  byteLength: 16,
  hash: XXHash128.hash,
  hashInt: XXHash128.hashInt,
  hashHex: XXHash128.hashHex,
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
