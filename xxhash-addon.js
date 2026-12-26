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

const STR_SCRATCH_CAP = 32768;
const STR_SCRATCH_MAX_CHARS = (STR_SCRATCH_CAP / 3) | 0;
const strScratchToken = new ArrayBuffer(64);
const strScratchLen = new Uint32Array(strScratchToken, 0, 1);
const strScratch = Buffer.allocUnsafeSlow(STR_SCRATCH_CAP);
binding.bindStrScratch(strScratch, strScratchToken);

const strState32 = new ArrayBuffer(STATE_SIZE_32);
const strState64 = new ArrayBuffer(STATE_SIZE_64);
const strState3 = new ArrayBuffer(STATE_SIZE_3);

const UTF8_PROBE_1 = '\uD800';
const UTF8_PROBE_2 = '\uD800x\uDFFF\0\uD83D\uDE80';
const UTF8_PROBE_EXP_1 = Buffer.from(UTF8_PROBE_1, 'utf8');
const UTF8_PROBE_EXP_2 = Buffer.from(UTF8_PROBE_2, 'utf8');

function probeUtf8Write() {
  if (typeof strScratch.utf8Write !== 'function') return false;
  const n1 = strScratch.utf8Write(UTF8_PROBE_1, 0, STR_SCRATCH_CAP);
  if (n1 !== UTF8_PROBE_EXP_1.length || !strScratch.subarray(0, n1).equals(UTF8_PROBE_EXP_1)) {
    return false;
  }
  const n2 = strScratch.utf8Write(UTF8_PROBE_2, 0, STR_SCRATCH_CAP);
  return n2 === UTF8_PROBE_EXP_2.length && strScratch.subarray(0, n2).equals(UTF8_PROBE_EXP_2);
}

const USE_UTF8_WRITE = probeUtf8Write();
const TEXT_ENCODER = USE_UTF8_WRITE ? null : new TextEncoder();

function encodeShortString(str) {
  const len = str.length;
  if (len === 0) {
    strScratchLen[0] = 0;
    return strScratchToken;
  }
  if (len > STR_SCRATCH_MAX_CHARS) {
    return str;
  }
  if (USE_UTF8_WRITE) {
    strScratchLen[0] = strScratch.utf8Write(str, 0, STR_SCRATCH_CAP);
    return strScratchToken;
  }
  const res = TEXT_ENCODER.encodeInto(str, strScratch);
  if (res.read === len) {
    strScratchLen[0] = res.written;
    return strScratchToken;
  }
  return Buffer.from(str, 'utf8');
}

function feedLongString(state, updateFn, str) {
  const len = str.length;
  let pos = 0;
  while (pos < len) {
    let end = pos + STR_SCRATCH_MAX_CHARS;
    if (end >= len) {
      end = len;
    } else {
      const c = str.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--;
    }
    const slice = str.slice(pos, end);
    if (USE_UTF8_WRITE) {
      strScratchLen[0] = strScratch.utf8Write(slice, 0, STR_SCRATCH_CAP);
      updateFn(state, strScratchToken);
    } else {
      const res = TEXT_ENCODER.encodeInto(slice, strScratch);
      if (res.read === slice.length) {
        strScratchLen[0] = res.written;
        updateFn(state, strScratchToken);
      } else {
        updateFn(state, Buffer.from(slice, 'utf8'));
      }
    }
    pos = end;
  }
}

function feedLongString3(state, secret, str) {
  const len = str.length;
  let pos = 0;
  while (pos < len) {
    let end = pos + STR_SCRATCH_MAX_CHARS;
    if (end >= len) {
      end = len;
    } else {
      const c = str.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--;
    }
    const slice = str.slice(pos, end);
    let chunk;
    if (USE_UTF8_WRITE) {
      strScratchLen[0] = strScratch.utf8Write(slice, 0, STR_SCRATCH_CAP);
      chunk = strScratchToken;
    } else {
      const res = TEXT_ENCODER.encodeInto(slice, strScratch);
      if (res.read === slice.length) {
        strScratchLen[0] = res.written;
        chunk = strScratchToken;
      } else {
        chunk = Buffer.from(slice, 'utf8');
      }
    }
    if (secret === null) {
      xxh3StateUpdate(state, chunk);
    } else {
      xxh3StateUpdate(state, chunk, secret);
    }
    pos = end;
  }
}

function normalizeInput(input) {
  if (ArrayBuffer.isView(input)) return input;
  if (typeof input === 'string') return encodeShortString(input);
  return isSharedArrayBuffer(input) ? new Uint8Array(input) : input;
}

function binaryByteLength(bin) {
  if (ArrayBuffer.isView(bin)) {
    return bin.byteLength;
  }
  if (bin === strScratchToken) {
    return strScratchLen[0];
  }
  if (isAnyArrayBuffer(bin)) {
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
  xxh32StateReset, xxh32StateUpdate,
  xxh32StateDigestInt, xxh32StateDigestHex, xxh32StateDigestBuf, xxh32StateClone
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      feedLongString(this.#state, xxh32StateUpdate, bin);
    } else {
      xxh32StateUpdate(this.#state, bin);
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh32StateReset(strState32, 0);
      feedLongString(strState32, xxh32StateUpdate, bin);
      xxh32StateDigestBuf(strState32, buf);
    } else {
      xxh32HashBuf(bin, buf);
    }
    return buf;
  }

  static hashInt(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh32StateReset(strState32, 0);
      feedLongString(strState32, xxh32StateUpdate, bin);
      return xxh32StateDigestInt(strState32);
    }
    return xxh32HashInt(bin);
  }

  static hashHex(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh32StateReset(strState32, 0);
      feedLongString(strState32, xxh32StateUpdate, bin);
      return xxh32StateDigestHex(strState32);
    }
    return xxh32HashHex(bin);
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
        const bin = normalizeInput(input);
        if (typeof bin === 'string') {
          xxh32StateReset(strState32, s);
          feedLongString(strState32, xxh32StateUpdate, bin);
          xxh32StateDigestBuf(strState32, buf);
        } else {
          xxh32HashSeedBuf(bin, s, buf);
        }
        return buf;
      },
      hashInt(input) {
        const bin = normalizeInput(input);
        if (typeof bin === 'string') {
          xxh32StateReset(strState32, s);
          feedLongString(strState32, xxh32StateUpdate, bin);
          return xxh32StateDigestInt(strState32);
        }
        return xxh32HashSeedInt(bin, s);
      },
      hashHex(input) {
        const bin = normalizeInput(input);
        if (typeof bin === 'string') {
          xxh32StateReset(strState32, s);
          feedLongString(strState32, xxh32StateUpdate, bin);
          return xxh32StateDigestHex(strState32);
        }
        return xxh32HashSeedHex(bin, s);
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
  xxh64StateReset, xxh64StateUpdate,
  xxh64StateDigestInt, xxh64StateDigestHex, xxh64StateDigestBuf, xxh64StateClone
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      feedLongString(this.#state, xxh64StateUpdate, bin);
    } else {
      xxh64StateUpdate(this.#state, bin);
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh64StateReset(strState64, 0n);
      feedLongString(strState64, xxh64StateUpdate, bin);
      xxh64StateDigestBuf(strState64, buf);
    } else {
      xxh64HashBuf(bin, buf);
    }
    return buf;
  }

  static hashInt(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh64StateReset(strState64, 0n);
      feedLongString(strState64, xxh64StateUpdate, bin);
      return xxh64StateDigestInt(strState64);
    }
    return xxh64HashInt(bin);
  }

  static hashHex(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh64StateReset(strState64, 0n);
      feedLongString(strState64, xxh64StateUpdate, bin);
      return xxh64StateDigestHex(strState64);
    }
    return xxh64HashHex(bin);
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
        const bin = normalizeInput(input);
        if (typeof bin === 'string') {
          xxh64StateReset(strState64, s);
          feedLongString(strState64, xxh64StateUpdate, bin);
          xxh64StateDigestBuf(strState64, buf);
        } else {
          xxh64HashSeedBuf(bin, s, buf);
        }
        return buf;
      },
      hashInt(input) {
        const bin = normalizeInput(input);
        if (typeof bin === 'string') {
          xxh64StateReset(strState64, s);
          feedLongString(strState64, xxh64StateUpdate, bin);
          return xxh64StateDigestInt(strState64);
        }
        return xxh64HashSeedInt(bin, s);
      },
      hashHex(input) {
        const bin = normalizeInput(input);
        if (typeof bin === 'string') {
          xxh64StateReset(strState64, s);
          feedLongString(strState64, xxh64StateUpdate, bin);
          return xxh64StateDigestHex(strState64);
        }
        return xxh64HashSeedHex(bin, s);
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
  xxh3StateUpdate, xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf,

  xxh128HashInt, xxh128HashHex, xxh128HashBuf,
  xxh128HashSeedInt, xxh128HashSeedHex, xxh128HashSeedBuf,
  xxh128HashSecretInt, xxh128HashSecretHex, xxh128HashSecretBuf,
  xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedBuf,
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

function makeXXH3WithSeed(
  Cls, width, seed,
  fnSeedInt, fnSeedHex, fnSeedBuf,
  fnSecSeedInt, fnSecSeedHex, fnSecSeedBuf,
  fnStateInt, fnStateHex, fnStateBuf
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      const sec = getDerived();
      xxh3StateResetSecretAndSeed(strState3, sec, seed);
      feedLongString3(strState3, sec, bin);
      fnStateBuf(strState3, buf, sec);
    } else if (binaryByteLength(bin) > XXH3_MIDSIZE_MAX) {
      fnSecSeedBuf(bin, getDerived(), seed, buf);
    } else {
      fnSeedBuf(bin, seed, buf);
    }
    return buf;
  }

  function hashInt(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      const sec = getDerived();
      xxh3StateResetSecretAndSeed(strState3, sec, seed);
      feedLongString3(strState3, sec, bin);
      return fnStateInt(strState3, sec);
    }
    if (binaryByteLength(bin) > XXH3_MIDSIZE_MAX) {
      return fnSecSeedInt(bin, getDerived(), seed);
    }
    return fnSeedInt(bin, seed);
  }

  function hashHex(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      const sec = getDerived();
      xxh3StateResetSecretAndSeed(strState3, sec, seed);
      feedLongString3(strState3, sec, bin);
      return fnStateHex(strState3, sec);
    }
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
  fnStateInt, fnStateHex, fnStateBuf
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
      const bin = normalizeInput(input);
      if (typeof bin === 'string') {
        xxh3StateResetSecret(strState3, secretCopy);
        feedLongString3(strState3, secretCopy, bin);
        fnStateBuf(strState3, buf, secretCopy);
      } else {
        fnSecBuf(bin, secretCopy, buf);
      }
      return buf;
    },
    hashInt(input) {
      const bin = normalizeInput(input);
      if (typeof bin === 'string') {
        xxh3StateResetSecret(strState3, secretCopy);
        feedLongString3(strState3, secretCopy, bin);
        return fnStateInt(strState3, secretCopy);
      }
      return fnSecInt(bin, secretCopy);
    },
    hashHex(input) {
      const bin = normalizeInput(input);
      if (typeof bin === 'string') {
        xxh3StateResetSecret(strState3, secretCopy);
        feedLongString3(strState3, secretCopy, bin);
        return fnStateHex(strState3, secretCopy);
      }
      return fnSecHex(bin, secretCopy);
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
  fnStateInt, fnStateHex, fnStateBuf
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
      const bin = normalizeInput(input);
      if (typeof bin === 'string') {
        xxh3StateResetSecretAndSeed(strState3, secretCopy, seed);
        feedLongString3(strState3, secretCopy, bin);
        fnStateBuf(strState3, buf, secretCopy);
      } else {
        fnSecSeedBuf(bin, secretCopy, seed, buf);
      }
      return buf;
    },
    hashInt(input) {
      const bin = normalizeInput(input);
      if (typeof bin === 'string') {
        xxh3StateResetSecretAndSeed(strState3, secretCopy, seed);
        feedLongString3(strState3, secretCopy, bin);
        return fnStateInt(strState3, secretCopy);
      }
      return fnSecSeedInt(bin, secretCopy, seed);
    },
    hashHex(input) {
      const bin = normalizeInput(input);
      if (typeof bin === 'string') {
        xxh3StateResetSecretAndSeed(strState3, secretCopy, seed);
        feedLongString3(strState3, secretCopy, bin);
        return fnStateHex(strState3, secretCopy);
      }
      return fnSecSeedHex(bin, secretCopy, seed);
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      feedLongString3(this.#state, this.#secret, bin);
    } else if (this.#secret === null) {
      xxh3StateUpdate(this.#state, bin);
    } else {
      xxh3StateUpdate(this.#state, bin, this.#secret);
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh3StateReset(strState3);
      feedLongString3(strState3, null, bin);
      xxh3StateDigestBuf(strState3, buf);
    } else {
      xxh3HashBuf(bin, buf);
    }
    return buf;
  }

  static hashInt(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh3StateReset(strState3);
      feedLongString3(strState3, null, bin);
      return xxh3StateDigestInt(strState3);
    }
    return xxh3HashInt(bin);
  }

  static hashHex(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh3StateReset(strState3);
      feedLongString3(strState3, null, bin);
      return xxh3StateDigestHex(strState3);
    }
    return xxh3HashHex(bin);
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
      xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf
    );
  }

  static withSecret(secret) {
    const secretCopy = copySecret(secret);
    return makeXXH3WithSecret(
      XXHash3, 8, secretCopy,
      xxh3HashSecretInt, xxh3HashSecretHex, xxh3HashSecretBuf,
      xxh3StateDigestInt, xxh3StateDigestHex, xxh3StateDigestBuf
    );
  }

  static withSecretAndSeed(secret, seed) {
    const secretCopy = copySecret(secret);
    const s = parseSeed64(seed);
    return makeXXH3WithSecretAndSeed(
      XXHash3, 8, secretCopy, s,
      xxh3HashSecretAndSeedInt, xxh3HashSecretAndSeedHex, xxh3HashSecretAndSeedBuf,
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      feedLongString3(this.#state, this.#secret, bin);
    } else if (this.#secret === null) {
      xxh3StateUpdate(this.#state, bin);
    } else {
      xxh3StateUpdate(this.#state, bin, this.#secret);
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
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh3StateReset(strState3);
      feedLongString3(strState3, null, bin);
      xxh128StateDigestBuf(strState3, buf);
    } else {
      xxh128HashBuf(bin, buf);
    }
    return buf;
  }

  static hashInt(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh3StateReset(strState3);
      feedLongString3(strState3, null, bin);
      return xxh128StateDigestInt(strState3);
    }
    return xxh128HashInt(bin);
  }

  static hashHex(input) {
    const bin = normalizeInput(input);
    if (typeof bin === 'string') {
      xxh3StateReset(strState3);
      feedLongString3(strState3, null, bin);
      return xxh128StateDigestHex(strState3);
    }
    return xxh128HashHex(bin);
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
      xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestBuf
    );
  }

  static withSecret(secret) {
    const secretCopy = copySecret(secret);
    return makeXXH3WithSecret(
      XXHash128, 16, secretCopy,
      xxh128HashSecretInt, xxh128HashSecretHex, xxh128HashSecretBuf,
      xxh128StateDigestInt, xxh128StateDigestHex, xxh128StateDigestBuf
    );
  }

  static withSecretAndSeed(secret, seed) {
    const secretCopy = copySecret(secret);
    const s = parseSeed64(seed);
    return makeXXH3WithSecretAndSeed(
      XXHash128, 16, secretCopy, s,
      xxh128HashSecretAndSeedInt, xxh128HashSecretAndSeedHex, xxh128HashSecretAndSeedBuf,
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
