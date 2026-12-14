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

function normalizeInput(input) {
  if (ArrayBuffer.isView(input)) return input;
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  return isSharedArrayBuffer(input) ? new Uint8Array(input) : input;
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

function cloneBytes(u8) {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy;
}

function copySecret(secret) {
  const u8 = toByteView(secret);
  if (u8 === null) {
    throw new TypeError('Secret must be a Buffer, TypedArray, DataView, ArrayBuffer, or SharedArrayBuffer');
  }
  if (u8.byteLength < XXH3_SECRET_SIZE_MIN) {
    throw new RangeError('Secret must be >= 136 bytes');
  }
  return cloneBytes(u8);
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
      return { mode: MODE_SECRET, seed: 0n, secret: cloneBytes(u8) };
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

// ── Shared bound-facade builder ──

function makeBoundFacade(width, hash, hashInt, hashHex, createHasher) {
  return {
    byteLength: width,
    hash,
    hashInt,
    hashHex,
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

function makeDefaultFacade(Cls) {
  return Object.freeze({
    byteLength: Cls.byteLength,
    hash: Cls.hash,
    hashInt: Cls.hashInt,
    hashHex: Cls.hashHex,
    hashStream: Cls.hashStream,
    hashStreamInt: Cls.hashStreamInt,
    hashStreamHex: Cls.hashStreamHex,
    createHasher() {
      return new Cls();
    }
  });
}

// ══════════════════════════════════════════════════════════════════════
// Classic Hasher Factory (XXHash32 & XXHash64)
// ══════════════════════════════════════════════════════════════════════

function createClassicHasher({ name, width, stateSize, parseSeed, zeroSeed, ops }) {
  const {
    hashInt, hashHex, hashBuf,
    hashSeedInt, hashSeedHex, hashSeedBuf,
    stateReset, stateUpdate,
    stateDigestInt, stateDigestHex, stateDigestBuf, stateClone
  } = ops;

  class ClassicHasher {
    #state;
    #seed;

    constructor(seed) {
      if (seed === INTERNAL_INIT) {
        this.#state = arguments[1];
        this.#seed = arguments[2];
        return;
      }
      const s = parseSeed(seed);
      const state = new ArrayBuffer(stateSize);
      stateReset(state, s);
      this.#state = state;
      this.#seed = s;
    }

    get byteLength() {
      return width;
    }

    update(input) {
      stateUpdate(this.#state, normalizeInput(input));
      return this;
    }

    digest() {
      const buf = Buffer.allocUnsafe(width);
      stateDigestBuf(this.#state, buf);
      return buf;
    }

    digestInt() {
      return stateDigestInt(this.#state);
    }

    digestHex() {
      return stateDigestHex(this.#state);
    }

    reset() {
      stateReset(this.#state, this.#seed);
      return this;
    }

    clone() {
      const nextState = new ArrayBuffer(stateSize);
      stateClone(this.#state, nextState);
      return new ClassicHasher(INTERNAL_INIT, nextState, this.#seed);
    }

    static get byteLength() {
      return width;
    }

    static hash(input) {
      const buf = Buffer.allocUnsafe(width);
      hashBuf(normalizeInput(input), buf);
      return buf;
    }

    static hashInt(input) {
      return hashInt(normalizeInput(input));
    }

    static hashHex(input) {
      return hashHex(normalizeInput(input));
    }

    static hashStream(stream) {
      return consumeStream(new ClassicHasher(), stream).then((h) => h.digest());
    }

    static hashStreamInt(stream) {
      return consumeStream(new ClassicHasher(), stream).then((h) => h.digestInt());
    }

    static hashStreamHex(stream) {
      return consumeStream(new ClassicHasher(), stream).then((h) => h.digestHex());
    }

    static createHasher(seed) {
      return new ClassicHasher(seed);
    }

    static withSeed(seed) {
      const s = parseSeed(seed);
      if (s === zeroSeed) return seed0;
      return makeBoundFacade(
        width,
        (input) => {
          const buf = Buffer.allocUnsafe(width);
          hashSeedBuf(normalizeInput(input), s, buf);
          return buf;
        },
        (input) => hashSeedInt(normalizeInput(input), s),
        (input) => hashSeedHex(normalizeInput(input), s),
        () => new ClassicHasher(s)
      );
    }
  }

  Object.defineProperty(ClassicHasher, 'name', { value: name });
  const seed0 = makeDefaultFacade(ClassicHasher);
  return ClassicHasher;
}

const XXHash32 = createClassicHasher({
  name: 'XXHash32',
  width: 4,
  stateSize: STATE_SIZE_32,
  parseSeed: parseSeed32,
  zeroSeed: 0,
  ops: {
    hashInt: binding.xxh32HashInt,
    hashHex: binding.xxh32HashHex,
    hashBuf: binding.xxh32HashBuf,
    hashSeedInt: binding.xxh32HashSeedInt,
    hashSeedHex: binding.xxh32HashSeedHex,
    hashSeedBuf: binding.xxh32HashSeedBuf,
    stateReset: binding.xxh32StateReset,
    stateUpdate: binding.xxh32StateUpdate,
    stateDigestInt: binding.xxh32StateDigestInt,
    stateDigestHex: binding.xxh32StateDigestHex,
    stateDigestBuf: binding.xxh32StateDigestBuf,
    stateClone: binding.xxh32StateClone
  }
});

const XXHash64 = createClassicHasher({
  name: 'XXHash64',
  width: 8,
  stateSize: STATE_SIZE_64,
  parseSeed: parseSeed64,
  zeroSeed: 0n,
  ops: {
    hashInt: binding.xxh64HashInt,
    hashHex: binding.xxh64HashHex,
    hashBuf: binding.xxh64HashBuf,
    hashSeedInt: binding.xxh64HashSeedInt,
    hashSeedHex: binding.xxh64HashSeedHex,
    hashSeedBuf: binding.xxh64HashSeedBuf,
    stateReset: binding.xxh64StateReset,
    stateUpdate: binding.xxh64StateUpdate,
    stateDigestInt: binding.xxh64StateDigestInt,
    stateDigestHex: binding.xxh64StateDigestHex,
    stateDigestBuf: binding.xxh64StateDigestBuf,
    stateClone: binding.xxh64StateClone
  }
});

// ══════════════════════════════════════════════════════════════════════
// XXH3 Family Factory (XXHash3 & XXHash128)
// ══════════════════════════════════════════════════════════════════════

const {
  deriveSecretFromSeed,
  xxh3StateReset,
  xxh3StateResetSeed,
  xxh3StateResetSecret,
  xxh3StateResetSecretAndSeed,
  xxh3StateClone,
  xxh3StateUpdate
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

function createXXH3Hasher({ name, width, ops }) {
  const {
    hashInt, hashHex, hashBuf,
    hashSeedInt, hashSeedHex, hashSeedBuf,
    hashSecretInt, hashSecretHex, hashSecretBuf,
    hashSecSeedInt, hashSecSeedHex, hashSecSeedBuf,
    stateDigestInt, stateDigestHex, stateDigestBuf
  } = ops;

  class XXH3Hasher {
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
      return width;
    }

    update(input) {
      const bin = normalizeInput(input);
      if (this.#secret === null) {
        xxh3StateUpdate(this.#state, bin);
      } else {
        xxh3StateUpdate(this.#state, bin, this.#secret);
      }
      return this;
    }

    digest() {
      const buf = Buffer.allocUnsafe(width);
      if (this.#secret === null) {
        stateDigestBuf(this.#state, buf);
      } else {
        stateDigestBuf(this.#state, buf, this.#secret);
      }
      return buf;
    }

    digestInt() {
      return this.#secret === null
        ? stateDigestInt(this.#state)
        : stateDigestInt(this.#state, this.#secret);
    }

    digestHex() {
      return this.#secret === null
        ? stateDigestHex(this.#state)
        : stateDigestHex(this.#state, this.#secret);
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
      return new XXH3Hasher(INTERNAL_INIT, nextState, this.#mode, this.#seed, this.#secret);
    }

    static get byteLength() {
      return width;
    }

    static hash(input) {
      const buf = Buffer.allocUnsafe(width);
      hashBuf(normalizeInput(input), buf);
      return buf;
    }

    static hashInt(input) {
      return hashInt(normalizeInput(input));
    }

    static hashHex(input) {
      return hashHex(normalizeInput(input));
    }

    static hashStream(stream) {
      return consumeStream(new XXH3Hasher(), stream).then((h) => h.digest());
    }

    static hashStreamInt(stream) {
      return consumeStream(new XXH3Hasher(), stream).then((h) => h.digestInt());
    }

    static hashStreamHex(stream) {
      return consumeStream(new XXH3Hasher(), stream).then((h) => h.digestHex());
    }

    static createHasher(seedOrSecret) {
      return new XXH3Hasher(seedOrSecret);
    }

    static withSeed(seed) {
      const s = parseSeed64(seed);
      if (s === 0n) return seed0;
      let derivedSecret = null;
      function getDerived() {
        if (derivedSecret === null) {
          derivedSecret = deriveSecretFromSeed(s);
        }
        return derivedSecret;
      }
      return makeBoundFacade(
        width,
        (input) => {
          const buf = Buffer.allocUnsafe(width);
          const bin = normalizeInput(input);
          if (binaryByteLength(bin) > XXH3_MIDSIZE_MAX) {
            hashSecSeedBuf(bin, getDerived(), s, buf);
          } else {
            hashSeedBuf(bin, s, buf);
          }
          return buf;
        },
        (input) => {
          const bin = normalizeInput(input);
          return binaryByteLength(bin) > XXH3_MIDSIZE_MAX
            ? hashSecSeedInt(bin, getDerived(), s)
            : hashSeedInt(bin, s);
        },
        (input) => {
          const bin = normalizeInput(input);
          return binaryByteLength(bin) > XXH3_MIDSIZE_MAX
            ? hashSecSeedHex(bin, getDerived(), s)
            : hashSeedHex(bin, s);
        },
        () => new XXH3Hasher(s)
      );
    }

    static withSecret(secret) {
      const secretCopy = copySecret(secret);
      return makeBoundFacade(
        width,
        (input) => {
          const buf = Buffer.allocUnsafe(width);
          hashSecretBuf(normalizeInput(input), secretCopy, buf);
          return buf;
        },
        (input) => hashSecretInt(normalizeInput(input), secretCopy),
        (input) => hashSecretHex(normalizeInput(input), secretCopy),
        () => {
          const state = new ArrayBuffer(STATE_SIZE_3);
          xxh3StateResetSecret(state, secretCopy);
          return new XXH3Hasher(INTERNAL_INIT, state, MODE_SECRET, 0n, secretCopy);
        }
      );
    }

    static withSecretAndSeed(secret, seed) {
      const secretCopy = copySecret(secret);
      const s = parseSeed64(seed);
      return makeBoundFacade(
        width,
        (input) => {
          const buf = Buffer.allocUnsafe(width);
          hashSecSeedBuf(normalizeInput(input), secretCopy, s, buf);
          return buf;
        },
        (input) => hashSecSeedInt(normalizeInput(input), secretCopy, s),
        (input) => hashSecSeedHex(normalizeInput(input), secretCopy, s),
        () => {
          const state = new ArrayBuffer(STATE_SIZE_3);
          xxh3StateResetSecretAndSeed(state, secretCopy, s);
          return new XXH3Hasher(INTERNAL_INIT, state, MODE_SECRET_AND_SEED, s, secretCopy);
        }
      );
    }
  }

  Object.defineProperty(XXH3Hasher, 'name', { value: name });
  const seed0 = makeDefaultFacade(XXH3Hasher);
  return XXH3Hasher;
}

const XXHash3 = createXXH3Hasher({
  name: 'XXHash3',
  width: 8,
  ops: {
    hashInt: binding.xxh3HashInt,
    hashHex: binding.xxh3HashHex,
    hashBuf: binding.xxh3HashBuf,
    hashSeedInt: binding.xxh3HashSeedInt,
    hashSeedHex: binding.xxh3HashSeedHex,
    hashSeedBuf: binding.xxh3HashSeedBuf,
    hashSecretInt: binding.xxh3HashSecretInt,
    hashSecretHex: binding.xxh3HashSecretHex,
    hashSecretBuf: binding.xxh3HashSecretBuf,
    hashSecSeedInt: binding.xxh3HashSecretAndSeedInt,
    hashSecSeedHex: binding.xxh3HashSecretAndSeedHex,
    hashSecSeedBuf: binding.xxh3HashSecretAndSeedBuf,
    stateDigestInt: binding.xxh3StateDigestInt,
    stateDigestHex: binding.xxh3StateDigestHex,
    stateDigestBuf: binding.xxh3StateDigestBuf
  }
});

const XXHash128 = createXXH3Hasher({
  name: 'XXHash128',
  width: 16,
  ops: {
    hashInt: binding.xxh128HashInt,
    hashHex: binding.xxh128HashHex,
    hashBuf: binding.xxh128HashBuf,
    hashSeedInt: binding.xxh128HashSeedInt,
    hashSeedHex: binding.xxh128HashSeedHex,
    hashSeedBuf: binding.xxh128HashSeedBuf,
    hashSecretInt: binding.xxh128HashSecretInt,
    hashSecretHex: binding.xxh128HashSecretHex,
    hashSecretBuf: binding.xxh128HashSecretBuf,
    hashSecSeedInt: binding.xxh128HashSecretAndSeedInt,
    hashSecSeedHex: binding.xxh128HashSecretAndSeedHex,
    hashSecSeedBuf: binding.xxh128HashSecretAndSeedBuf,
    stateDigestInt: binding.xxh128StateDigestInt,
    stateDigestHex: binding.xxh128StateDigestHex,
    stateDigestBuf: binding.xxh128StateDigestBuf
  }
});

exports.XXHash32 = XXHash32;
exports.XXHash64 = XXHash64;
exports.XXHash3 = XXHash3;
exports.XXHash128 = XXHash128;
