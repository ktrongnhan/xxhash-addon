# `xxhash-addon` v3.0 API & Distribution Specification

> **Status:** Draft (API-first design lock-in for v3.0)  
> **Target Runtime:** Node.js `>=18.0.0`  
> **Underlying Library:** Upstream C [`xxHash`](https://github.com/Cyan4973/xxHash) (`XXH32`, `XXH64`, `XXH3_64bits`, `XXH3_128bits`)

---

## 1. Goals & Design Principles

`xxhash-addon` v3 is a breaking, API-first redesign focused on **ergonomics**, **peak implementable performance**, and **additive extensibility**:

1. **Monomorphic hot paths:** Separate fixed-arity methods per output type (`hash`, `hashHex`, `hashBytes`, `hashInto`) eliminate runtime encoding checks, polymorphic return types, and V8 call-site deoptimizations.
2. **Numeric default:** `hash()` and `digest()` return unsigned integers (`number` for 32-bit, `bigint` for 64/128-bit) — the fastest native return path with zero `Buffer` allocation and zero canonicalization overhead.
3. **Bind configuration once:** Seeds and XXH3 secrets are validated and captured once via `withSeed()` / `withSecret()`, returning a bound `HashFunction` whose hot-path methods take strictly 1 input argument (`hash(input)`).
4. **Canonical interoperability:** Byte and hex outputs use `xxHash` canonical big-endian order (`XXH*_canonicalFromHash`), matching `xxhsum`, `xxhash-addon` v2, .NET `System.IO.Hashing`, Python `xxhash`, and Redis `DIGEST`.
5. **Lightweight streaming:** `Hasher` wraps native streaming state directly (non-destructive `digest*()`, reusable `reset()`, prefix-forking `clone()`) without paying `stream.Transform` inheritance overhead. Async Node/Web streams are supported via `hashStream*()`.
6. **Additive evolution:** v3.0 stays minimal while preserving clean extension slots for v3.1+ (composite/primitive key hashing, `generateSecret`, `base64url`, `crypto.Hash` compat adapter, batching, async worker hashing) without breaking changes.

---

## 2. Runtime, Module & Binary Distribution

- **Node.js floor:** `>=18.0.0` (LTS coverage with `BigInt`, Web `ReadableStream` `AsyncIterable`, dual package `exports`, modern Node-API).
- **Module format:** Dual **ESM + CJS** via `package.json` `"exports"` with bundled TypeScript declarations (`.d.ts` and `.d.mts`).
- **Native ABI:** **Node-API (N-API)** — ABI-stable across Node.js 18, 20, 22, 24, 26+ with a single binary per platform.
- **Prebuilt binary delivery:** Platform-scoped `optionalDependencies` with **zero `install` / `postinstall` scripts** (compatible with `--ignore-scripts` and pnpm v10+):
  - `@xxhash-addon/linux-x64-gnu`
  - `@xxhash-addon/linux-x64-musl`
  - `@xxhash-addon/linux-arm64-gnu`
  - `@xxhash-addon/linux-arm64-musl`
  - `@xxhash-addon/darwin-arm64`
  - `@xxhash-addon/darwin-x64`
  - `@xxhash-addon/win32-x64-msvc`
  - `@xxhash-addon/win32-arm64-msvc`

---

## 3. Public TypeScript API

The v3.0 root entrypoint exports exactly four algorithm objects (`xxh32`, `xxh64`, `xxh3`, `xxh128`) and their TypeScript types:

```ts
export type BinaryInput = ArrayBufferView | ArrayBufferLike;
export type HashInput = BinaryInput | string;
export type StreamInput = AsyncIterable<HashInput> | Iterable<HashInput>;
export type Seed32 = number;
export type Seed64 = bigint | number;

export interface HashFunction<T extends number | bigint = number | bigint> {
  readonly name: 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128';
  readonly byteLength: 4 | 8 | 16;

  // Strictly 1-arg monomorphic one-shots (unbound; safe as callbacks)
  hash(input: HashInput): T;
  hashHex(input: HashInput): string;
  hashBytes(input: HashInput): Buffer;
  hashInto<B extends Uint8Array>(input: HashInput, out: B, offset?: number): B;

  // Async stream helpers (Node Readable, Web ReadableStream, iterables)
  hashStream(stream: StreamInput): Promise<T>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  hashStreamBytes(stream: StreamInput): Promise<Buffer>;

  // Lightweight reusable streaming state
  createHasher(): Hasher<T>;
}

export interface Hasher<T extends number | bigint = number | bigint> {
  readonly byteLength: 4 | 8 | 16;

  update(input: HashInput): this;
  digest(): T;
  digestHex(): string;
  digestBytes(): Buffer;
  digestInto<B extends Uint8Array>(out: B, offset?: number): B;

  reset(): this;
  clone(): Hasher<T>;
}

export interface XXH32Algorithm extends HashFunction<number> {
  readonly name: 'xxh32';
  readonly byteLength: 4;
  withSeed(seed: Seed32): HashFunction<number>;
}

export interface XXH64Algorithm extends HashFunction<bigint> {
  readonly name: 'xxh64';
  readonly byteLength: 8;
  withSeed(seed: Seed64): HashFunction<bigint>;
}

export interface XXH3Algorithm extends HashFunction<bigint> {
  readonly name: 'xxh3';
  readonly byteLength: 8;
  withSeed(seed: Seed64): HashFunction<bigint>;
  withSecret(secret: BinaryInput, seed?: Seed64): HashFunction<bigint>;
}

export interface XXH128Algorithm extends HashFunction<bigint> {
  readonly name: 'xxh128';
  readonly byteLength: 16;
  withSeed(seed: Seed64): HashFunction<bigint>;
  withSecret(secret: BinaryInput, seed?: Seed64): HashFunction<bigint>;
}

export declare const xxh32: XXH32Algorithm;
export declare const xxh64: XXH64Algorithm;
export declare const xxh3: XXH3Algorithm;
export declare const xxh128: XXH128Algorithm;
```

---

## 4. Behavioral & Edge-Case Contracts

### 4.1 `HashFunction` Guarantees
- **Unbound methods:** Every method on `HashFunction` (`hash`, `hashHex`, `hashBytes`, `hashInto`, `hashStream`, `hashStreamHex`, `hashStreamBytes`, `createHasher`) MUST work without a `this` receiver. Passing `{ hashFn: xxh3.hashHex }`, `keys.map(xxh3.hash)`, or `const { hash } = xxh3.withSeed(42n)` MUST work identically.
- **Immutability:** Root algorithm objects and objects returned by `withSeed()` / `withSecret()` are frozen (`Object.freeze`).
- **Strictly 1-arg one-shots:** `hash`, `hashHex`, and `hashBytes` ignore extra arguments and never accept an optional seed parameter; seeding is exclusively configured via `withSeed()` / `withSecret()`. This guarantees `keys.map(xxh3.hash)` cannot accidentally pass array indices as seeds.
- **No chained re-seeding:** Objects returned by `withSeed()` / `withSecret()` implement `HashFunction<T>` only (not `withSeed` / `withSecret`). New configurations are always derived from the root algorithm export.

### 4.2 Input Semantics (`HashInput`)
Accepted inputs for `hash*()` and `Hasher.prototype.update()`:
- **`Uint8Array`** (including Node.js **`Buffer`**): hashes `[byteOffset, byteOffset + byteLength)`.
- **Other `ArrayBufferView`** (`DataView`, `Int8Array`, `Uint16Array`, `Int32Array`, `Float64Array`, `BigUint64Array`, etc.): hashes its raw `[byteOffset, byteOffset + byteLength)` byte slice, matching `node:crypto` and `zlib.crc32`. *(Note: multi-byte TypedArrays reflect host endianness.)*
- **`ArrayBuffer`** and **`SharedArrayBuffer`**: hashes `[0, byteLength)`.
  - `SharedArrayBuffer` and `SharedArrayBuffer`-backed views are accepted (matching `node:crypto` / `zlib.crc32`). Callers are responsible for ensuring no concurrent writes race with hashing.
- **`string`**: encoded as **UTF-8** before hashing (matching `node:crypto.hash` and `zlib.crc32`).
- **Empty inputs** (0-length buffer or `""`): valid; produce the standard `xxHash` digest for empty input with the bound seed/secret.
- **Invalid inputs:** Any other value (`null`, `undefined`, `number`, plain object, etc.) throws `TypeError`. Detached `ArrayBuffer` (or view backed by one) throws `TypeError`.

### 4.3 Output Semantics & Canonical Endianness
- **Numeric (`hash()`, `digest()`, `hashStream()`):**
  - `xxh32`: unsigned 32-bit `number` (`0` to `4294967295` / `0xFFFFFFFF`).
  - `xxh64` and `xxh3`: unsigned 64-bit `bigint` (`0n` to `0xFFFFFFFFFFFFFFFFn`).
  - `xxh128`: unsigned 128-bit `bigint` defined as `(BigInt(high64) << 64n) | BigInt(low64)` (`0n` to `(1n << 128n) - 1n`).
- **Canonical bytes (`hashBytes()`, `digestBytes()`, `hashStreamBytes()`):**
  - Returns a newly allocated, caller-owned `Buffer` of length `byteLength` (`4`, `8`, or `16`).
  - Bytes are in **`xxHash` canonical big-endian order** (`XXH32_canonicalFromHash`, `XXH64_canonicalFromHash`, `XXH128_canonicalFromHash`).
  - Subsequent calls NEVER alias or overwrite previously returned `Buffer` instances.
- **Canonical hex (`hashHex()`, `digestHex()`, `hashStreamHex()`):**
  - Returns a zero-padded lowercase ASCII hex `string` of length `2 * byteLength` (`8`, `16`, or `32`).
  - Invariant for all algorithms and inputs:
    - `buf.toString('hex') === hex`
    - For `xxh32`: `Number.parseInt(hex, 16) === int`
    - For `xxh64`, `xxh3`, `xxh128`: `BigInt('0x' + hex) === int`
- **Caller-buffer write (`hashInto(input, out, offset = 0)`, `digestInto(out, offset = 0)`):**
  - Writes `byteLength` canonical big-endian bytes into `out` starting at byte index `offset` with **zero output allocation**, and returns `out`.
  - For binary inputs (`Buffer`, `Uint8Array`, `ArrayBufferView`, `ArrayBuffer`, `SharedArrayBuffer`) and strings up to `65,536` UTF-16 code units, `hashInto()` performs zero heap allocations total (using the C stack buffer for `<= 48` units and a reused scratch buffer up to `65,536` units). Very large strings (`> 65,536` UTF-16 code units) allocate a temporary UTF-8 `Buffer` internally.
  - Validation:
    - `out` must be a `Uint8Array` (which includes `Buffer`); otherwise throws `TypeError`.
    - Detached backing buffer throws `TypeError`.
    - `offset` defaults to `0`. If provided and not a `number`, throws `TypeError`. If non-integer, negative, or `offset + byteLength > out.byteLength`, throws `RangeError`.

### 4.4 Seeding & Secrets
- **Default root algorithms (`xxh32`, `xxh64`, `xxh3`, `xxh128`):** Bound to seed `0` / `0n` (standard `XXH32(..., 0)`, `XXH64(..., 0)`, `XXH3_64bits(...)`, `XXH3_128bits(...)`).
- **`xxh32.withSeed(seed)`:**
  - `seed` must be a `number` (`TypeError` otherwise) and an integer in `[0, 0xFFFFFFFF]` (`RangeError` otherwise).
- **`xxh64.withSeed(seed)`, `xxh3.withSeed(seed)`, `xxh128.withSeed(seed)`:**
  - If `typeof seed === 'bigint'`: must be in `[0n, 0xFFFFFFFFFFFFFFFFn]` (`RangeError` otherwise).
  - If `typeof seed === 'number'`: must satisfy `Number.isSafeInteger(seed) && seed >= 0` (`RangeError` otherwise; rejects floats, `NaN`, `Infinity`, negative numbers, and unsafe integers `> 2^53 - 1`).
  - Any other type throws `TypeError`.
- **`xxh3.withSecret(secret, seed?)` and `xxh128.withSecret(secret, seed?)`:**
  - `secret` must be a `BinaryInput` (`TypeError` otherwise; strings are NOT accepted as secrets) with `byteLength >= 136` (`XXH3_SECRET_SIZE_MIN`; `RangeError` otherwise).
  - Secret bytes are **copied** into native memory owned by the returned `HashFunction` (and ref-counted into any `Hasher` it creates). Mutating the caller's `secret` buffer afterwards has no effect.
  - When `seed === undefined`: uses `XXH3_64bits_withSecret` / `XXH3_128bits_withSecret` (and `XXH3_*_reset_withSecret`). The custom `secret` affects all input lengths.
  - When `seed !== undefined`: validates `seed` with the `Seed64` rules above and uses `XXH3_64bits_withSecretandSeed` / `XXH3_128bits_withSecretandSeed` (and `XXH3_*_reset_withSecretandSeed`).
    - **Important upstream XXH3 behavior:** per `xxHash`'s `withSecretandSeed` contract, inputs `<= 240` bytes use **only `seed`** (with the default secret — changing `secret` has no effect on inputs `<= 240` bytes), while inputs `> 240` bytes use **only `secret`** (changing `seed` has no effect on inputs `> 240` bytes). If you want `secret` to affect short inputs (`<= 240` bytes), omit `seed` (`withSecret(secret)`).
  - Note: `xxHash` is a **non-cryptographic** hash function; custom secrets are intended for domain separation / hash-flooding mitigation, not cryptographic authentication (MAC/HMAC).

### 4.5 Streaming `Hasher<T>`
- `createHasher()` allocates a native `XXH*_state_t` initialized with the parent `HashFunction`'s bound seed/secret.
- `update(input)` feeds bytes into the state and returns `this` for chaining.
- `digest()`, `digestHex()`, `digestBytes()`, and `digestInto(out, offset?)` are **non-destructive**: they compute the digest of all bytes fed so far without mutating or invalidating the internal state. Rolling/prefix digests (`update(a); d1 = digest(); update(b); d2 = digest();`) are fully supported.
- `reset()` resets the native state to the `HashFunction`'s initial bound seed/secret without reallocating the state struct, and returns `this`.
- `clone()` returns a new, independent `Hasher<T>` whose native state is deep-copied via `XXH*_copyState` (preserving bound seed/secret ownership). Updating or resetting the clone does not affect the original and vice versa.

### 4.6 Async Stream Helpers (`hashStream*`)
- `hashStream(stream)`, `hashStreamHex(stream)`, and `hashStreamBytes(stream)` accept any `AsyncIterable<HashInput> | Iterable<HashInput>` (including Node.js `fs.createReadStream()` / `stream.Readable`, Web `ReadableStream`, and sync/async generators).
- Behaviorally equivalent to:
  ```js
  const hasher = hf.createHasher();
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher.digest(); // or digestHex() / digestBytes()
  ```
- Rejects with `TypeError` if `stream` is not iterable/async-iterable or yields an invalid `HashInput`.

---

## 5. Usage Examples

```ts
import fs from 'node:fs';
import { xxh32, xxh64, xxh3, xxh128 } from 'xxhash-addon';

// 1. Hash table / sharding (short keys, 1 native call, 0 Buffer allocations)
const bucket = xxh32.hash('user:42') & 0xfff;
const key64 = xxh3.hash('session:abc'); // bigint

// 2. Seeded or secret-keyed hashing (validate once, bind natively)
const bloomHash = xxh64.withSeed(1337);
const h = bloomHash.hash('item-1');

const keyed = xxh3.withSecret(secretBytes);
const keyedDigest = keyed.hashHex(payload); // non-cryptographic keyed digest

// 3. Zero-output-allocation canonical bytes into a reusable slab
const slab = new Uint8Array(1024);
xxh128.hashInto(chunk, slab, 16);

// 4. Streaming, state reuse & prefix forking
const prefix = xxh3.createHasher().update('v1:').update(tenantId);
const msgA = prefix.clone().update(bodyA).digestHex();
const msgB = prefix.clone().update(bodyB).digestHex();

const hasher = xxh3.createHasher();
for (const chunks of batches) {
  hasher.reset();
  for (const c of chunks) hasher.update(c);
  digests.push(hasher.digest());
}

// 5. Node Readable or Web ReadableStream
const fileHex = await xxh3.hashStreamHex(fs.createReadStream('archive.tar'));
const webHex = await xxh3.hashStreamHex(response.body);

// 6. Callback-style plugin hook (e.g., @fastify/etag)
app.register(fastifyEtag, { hashFn: xxh3.hashHex });
```

---

## 6. Migration Guide (v2 → v3)

> **Seed `Buffer` conversion:** In v2.x, 4- and 8-byte seed `Buffer`s were decoded in **big-endian** order (`XXH32_hashFromCanonical` / `XXH64_hashFromCanonical`). Convert existing seed buffers with `seedBuf.readUInt32BE(0)` (4-byte) or `seedBuf.readBigUInt64BE(0)` (8-byte).
>
> **Transferring digest buffers to `worker_threads`:** For speed, `hashBytes()` and `digestBytes()` allocate from Node's shared `Buffer` pool (`Buffer.allocUnsafe`), so transferring `buf.buffer` via `postMessage(..., [buf.buffer])` throws `DataCloneError`. If you need an independently transferable backing `ArrayBuffer`, write into a dedicated `Uint8Array` instead: `xxh3.hashInto(input, new Uint8Array(8))` or `hasher.digestInto(new Uint8Array(8))`.

| v2 (`xxhash-addon@2.1.2`) | v3 (`xxhash-addon@3.x`) |
|---|---|
| `XXHash32.hash(buf)` → `Buffer` | `xxh32.hashBytes(buf)` → `Buffer` (or `xxh32.hash(buf)` → `number`) |
| `XXHash32.hash(buf).toString('hex')` → `string` | `xxh32.hashHex(buf)` → `string` |
| `XXHash64.hash(buf)` → `Buffer` | `xxh64.hashBytes(buf)` → `Buffer` (or `xxh64.hash(buf)` → `bigint`) |
| `XXHash3.hash(buf).toString('hex')` → `string` | `xxh3.hashHex(buf)` → `string` |
| `XXHash128.hash(buf)` → `Buffer` | `xxh128.hashBytes(buf)` → `Buffer` (or `xxh128.hash(buf)` → `bigint`) |
| `new XXHash32(Buffer.alloc(4))` | `xxh32.createHasher()` |
| `new XXHash32(seed4Buf)` | `xxh32.withSeed(seed4Buf.readUInt32BE(0)).createHasher()` |
| `new XXHash64(seed8Buf)` | `xxh64.withSeed(seed8Buf.readBigUInt64BE(0)).createHasher()` |
| `new XXHash3(seed8Buf)` | `xxh3.withSeed(seed8Buf.readBigUInt64BE(0)).createHasher()` |
| `new XXHash3(secretBuf)` (`>= 136 B`) | `xxh3.withSecret(secretBuf).createHasher()` |
| `h.update(buf)` (`void`) | `h.update(buf)` (returns `this`, accepts `string` & `ArrayBufferView`/`ArrayBuffer`) |
| `h.digest()` → `Buffer` | `h.digestBytes()` → `Buffer` (or `h.digest()` → `number` / `bigint`, `h.digestHex()` → `string`) |
| `h.reset()` (`void`) | `h.reset()` (returns `this`) |

---

## 7. Implementation Guidance (Non-Normative)

To ensure the implementation realizes the API's performance potential under Node-API:
- **Input extraction order:** Check `napi_is_buffer` / `napi_is_typedarray` (fast path) and `string` before falling back to `DataView` / `ArrayBuffer` / `SharedArrayBuffer`.
- **Short-string stack buffer:** For `string` inputs, write UTF-8 directly into a fixed stack buffer (e.g., 512–1024 bytes via `napi_get_value_string_utf8`) before falling back to heap allocation for long strings, avoiding `Buffer.from()` overhead on hash-table keys.
- **Bound native context:** Store the validated seed / owned secret copy in a small native struct attached as the `data` pointer of `napi_create_function` for each bound `HashFunction` method, eliminating per-call seed/secret validation and making methods naturally unbound.
- **Fast `hashBytes` / `digestBytes`:** Allocate via Node's slab-pooled `Buffer.allocUnsafe(width)` (overwriting all `width` bytes immediately) or measure against direct `napi_create_buffer` vs. scratch+copy to choose the fastest safe path per Node LTS.
- **Ref-counted secrets:** Share the native secret buffer (ref-counted or immutable shared storage) between a `withSecret()` `HashFunction`, its `Hasher` instances, and `clone()`d hashers so `createHasher()` and `clone()` never copy 136+ byte secrets repeatedly.

---

## 8. Additive Roadmap (v3.1+, Semver-Minor)

All of the following fit cleanly onto v3.0 without breaking changes:

- **v3.1 — Secrets, Encodings & Hash-Table Ergonomics:**
  - `generateSecret(seed: HashInput): Buffer` (`XXH3_generateSecret`) and `generateSecretFromSeed(seed: Seed64): Buffer` (`XXH3_generateSecret_fromSeed`).
  - `hashBase64url(input)` / `digestBase64url()` / `hashStreamBase64url(stream)` for compact HTTP ETags and cache keys.
  - `Hasher.prototype.digestAndReset()` (single native crossing for finalize+reuse loops).
  - Typed primitive writers on `Hasher` (`updateUint32`, `updateInt32`, `updateFloat64`, `updateBigUint64`) and/or structured composite key hashing (`hashKey(...values)`, `createKeyHasher()`) with length-delimiting and `-0`/`NaN` canonicalization.
  - `hashBatch(inputs, out?)` to amortize N-API call overhead over arrays of short keys.
- **v3.2 — Ecosystem Adapters & Async Offloading:**
  - `xxhash-addon/compat` (`node:crypto.Hash`-compatible adapter class for Webpack `output.hashFunction` and similar tools).
  - `HashFunction.prototype.createTransform()` (`stream.Transform` adapter for `stream.pipeline`).
  - `HashFunction.prototype.hashAsync(input)` (libuv worker-thread hashing for very large single buffers).
