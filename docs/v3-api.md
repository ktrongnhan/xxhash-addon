# `xxhash-addon` v3.0 API & Distribution Specification

> **Status:** Final (v3.0)  
> **Target Runtime:** Node.js `>=20.0.0`  
> **Underlying Library:** Upstream C [`xxHash`](https://github.com/Cyan4973/xxHash) `v0.8.4` (`XXH32`, `XXH64`, `XXH3_64bits`, `XXH3_128bits`)

---

## 1. Goals & Design Principles

`xxhash-addon` v3 is a breaking, API-first redesign focused on **ergonomics**, **peak implementable performance** (beating Node.js's built-in `zlib.crc32` across all payload sizes `0 B`–`16 MB`), and **additive extensibility**:

1. **Monomorphic hot paths:** Separate fixed-arity methods per output type (`hash`, `hashHex`, `hashBytes`, `hashInto`) and a single monomorphic `Hasher` class eliminate runtime encoding checks, polymorphic return types, and V8 call-site deoptimizations.
2. **Numeric default:** `hash()` and `digest()` return unsigned integers (`number` for 32-bit, `bigint` for 64/128-bit) with zero `Buffer` allocation. For `xxh128` on the V8 Fast API engine, the native fast call writes `[low64, high64]` into a shared `BigUint64Array(2)` combined in JS (`(hi << 64n) | lo`); if you need raw 16-byte output with minimal latency (~22 ns), prefer `xxh128.hashInto()`.
3. **Bind configuration once:** Seeds and XXH3 secrets are validated, pre-derived (192-byte custom secret for `XXH3`/`XXH128` `withSeed()`), and bound natively once via `withSeed()`, `withSecret()`, or `withSecretAndSeed()`, returning a frozen `HashFunction` whose hot-path methods take strictly 1 input argument (`hash(input)`).
4. **Canonical interoperability:** Byte and hex outputs use `xxHash` canonical big-endian order (`XXH*_canonicalFromHash`), matching `xxhsum`, `xxhash-addon` v2, .NET `System.IO.Hashing`, Python `xxhash`, and Redis `DIGEST`.
5. **Lightweight streaming:** `Hasher` wraps 64-byte-aligned native streaming state directly (non-destructive `digest*()`, reusable `reset()`, prefix-forking `clone()`) without paying `stream.Transform` inheritance overhead. Async Node/Web streams are supported via `hashStream*()`.
6. **Additive evolution:** v3.0 stays minimal while preserving clean extension slots for v3.1+ (composite/primitive key hashing, `generateSecret`, `base64url`, `crypto.Hash` compat adapter, batching, async worker hashing) without breaking changes.

---

## 2. Runtime, Module & Binary Distribution

- **Node.js floor:** `>=20.0.0` (LTS coverage with `BigInt`, Web `ReadableStream` `AsyncIterable`, dual package `exports`, V8 Fast API, and Node-API v8).
- **Module format:** Dual **ESM + CJS** via `package.json` `"exports"` with bundled TypeScript declarations (`.d.ts` and `.d.mts`).
- **Dual-engine native distribution:** Each platform package ships both:
  - **V8 Fast API binaries (`addon-v8-115.node`, `addon-v8-127.node`, `addon-v8-137.node`)** for Node.js 20, 22, and 24 — using `v8::CFunction` and `v8::FastOneByteString` + SIMD ASCII scanning to achieve ~11–13 ns `xxh3.hash(32 B)` and zero-copy flat ASCII string hashing (~7–9 ns).
  - **Universal pure-C99 Node-API v8 fallback (`addon-napi.node`)** — automatically selected on Node.js 26+, Bun, Deno, Electron, or when `XXHASH_FORCE_NAPI=1` is set.
- **Prebuilt binary delivery:** Platform-scoped `optionalDependencies` with **zero `install` / `postinstall` scripts** (compatible with `--ignore-scripts`, pnpm v10+, and static bundler tracing such as `@vercel/nft`):
  - `@xxhash-addon/linux-x64-gnu`
  - `@xxhash-addon/linux-x64-musl`
  - `@xxhash-addon/linux-arm64-gnu`
  - `@xxhash-addon/linux-arm64-musl`
  - `@xxhash-addon/darwin-arm64`
  - `@xxhash-addon/darwin-x64`
  - `@xxhash-addon/win32-x64-msvc` (built with `ClangCL` for LLVM AVX2/AVX-512 codegen, 100% MSVC-ABI compatible)
  - `@xxhash-addon/win32-arm64-msvc` (built with `ClangCL` for LLVM ARM64 NEON codegen, 100% MSVC-ABI compatible)

---

## 3. Public TypeScript API

The v3.0 root entrypoint exports exactly four algorithm objects (`xxh32`, `xxh64`, `xxh3`, `xxh128`) and their TypeScript types:

```ts
export type BinaryInput = ArrayBufferView | ArrayBufferLike;
export type HashInput = BinaryInput | string;
export type StreamInput = AsyncIterable<HashInput> | Iterable<HashInput>;
export type Seed32 = number;
export type Seed64 = bigint | number;

export interface HashFunction<
  T extends number | bigint = number | bigint,
  Name extends 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128' = 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128',
  ByteLength extends 4 | 8 | 16 = 4 | 8 | 16,
> {
  readonly name: Name;
  readonly byteLength: ByteLength;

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
  createHasher(): Hasher<T, ByteLength>;
}

export interface Hasher<
  T extends number | bigint = number | bigint,
  ByteLength extends 4 | 8 | 16 = 4 | 8 | 16,
> {
  readonly byteLength: ByteLength;

  update(input: HashInput): this;
  digest(): T;
  digestHex(): string;
  digestBytes(): Buffer;
  digestInto<B extends Uint8Array>(out: B, offset?: number): B;

  reset(): this;
  clone(): Hasher<T, ByteLength>;
}

export interface XXH32Algorithm extends HashFunction<number, 'xxh32', 4> {
  withSeed(seed: Seed32): HashFunction<number, 'xxh32', 4>;
}

export interface XXH64Algorithm extends HashFunction<bigint, 'xxh64', 8> {
  withSeed(seed: Seed64): HashFunction<bigint, 'xxh64', 8>;
}

export interface XXH3Algorithm extends HashFunction<bigint, 'xxh3', 8> {
  withSeed(seed: Seed64): HashFunction<bigint, 'xxh3', 8>;
  withSecret(secret: BinaryInput): HashFunction<bigint, 'xxh3', 8>;
  withSecretAndSeed(secret: BinaryInput, seed: Seed64): HashFunction<bigint, 'xxh3', 8>;
}

export interface XXH128Algorithm extends HashFunction<bigint, 'xxh128', 16> {
  withSeed(seed: Seed64): HashFunction<bigint, 'xxh128', 16>;
  withSecret(secret: BinaryInput): HashFunction<bigint, 'xxh128', 16>;
  withSecretAndSeed(secret: BinaryInput, seed: Seed64): HashFunction<bigint, 'xxh128', 16>;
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
- **Immutability:** Root algorithm objects and objects returned by `withSeed()` / `withSecret()` / `withSecretAndSeed()` are frozen (`Object.freeze`).
- **Strictly 1-arg one-shots:** `hash`, `hashHex`, and `hashBytes` ignore extra arguments and never accept an optional seed parameter; seeding is exclusively configured via `withSeed()` / `withSecret()` / `withSecretAndSeed()`. This guarantees `keys.map(xxh3.hash)` cannot accidentally pass array indices as seeds.
- **No chained re-seeding:** Objects returned by `withSeed()`, `withSecret()`, and `withSecretAndSeed()` implement `HashFunction<T>` only (not `withSeed` / `withSecret` / `withSecretAndSeed`). New configurations are always derived from the root algorithm export.

### 4.2 Input Semantics (`HashInput`)
Accepted inputs for `hash*()` and `Hasher.prototype.update()`:
- **`Uint8Array`** (including Node.js **`Buffer`**): hashes `[byteOffset, byteOffset + byteLength)`.
- **Other `ArrayBufferView`** (`DataView`, `Int8Array`, `Uint16Array`, `Int32Array`, `Float16Array`, `Float64Array`, `BigUint64Array`, etc.): hashes its raw `[byteOffset, byteOffset + byteLength)` byte slice, matching `node:crypto` and `zlib.crc32`. *(Note: multi-byte TypedArrays reflect host endianness.)*
- **`ArrayBuffer`** and **`SharedArrayBuffer`**: hashes `[0, byteLength)`.
  - `SharedArrayBuffer` and `SharedArrayBuffer`-backed views are accepted (matching `node:crypto` / `zlib.crc32`). Callers are responsible for ensuring no concurrent writes race with hashing.
- **`string`**: encoded as **UTF-8** before hashing (matching `node:crypto.hash` and `zlib.crc32`). On the V8 Fast API engine, flat ASCII strings are hashed **zero-copy** directly from V8 string memory.
- **Empty inputs** (0-length buffer or `""`): valid; produce the standard `xxHash` digest for empty input with the bound seed/secret.
- **Invalid inputs:** Any other value (`null`, `undefined`, `number`, plain object, etc.) throws `TypeError`. Detached `ArrayBuffer` (or view backed by one) throws `TypeError`.

### 4.3 Output Semantics & Canonical Endianness
- **Numeric (`hash()`, `digest()`, `hashStream()`):**
  - `xxh32`: unsigned 32-bit `number` (`0` to `4294967295` / `0xFFFFFFFF`).
  - `xxh64` and `xxh3`: unsigned 64-bit `bigint` (`0n` to `0xFFFFFFFFFFFFFFFFn`).
  - `xxh128`: unsigned 128-bit `bigint` defined as `(BigInt(high64) << 64n) | BigInt(low64)` (`0n` to `(1n << 128n) - 1n`).
- **Canonical bytes (`hashBytes()`, `digestBytes()`, `hashStreamBytes()`):**
  - Returns a newly allocated, caller-owned `Buffer` of length `byteLength` (`4`, `8`, or `16`) sliced from an internal 8 KiB output slab pool.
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
  - Safe for in-place overlapping buffers (`hashInto(buf, buf)` and `hashInto(buf, buf, offset)`): input is completely hashed before the digest is written into `out`.
  - Validation happens **before** hashing `input` (fail-fast):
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
  - For `xxh3.withSeed(seed)` / `xxh128.withSeed(seed)` with non-zero seed, the 192-byte custom secret is pre-derived once at bind time (`XXH3_generateSecret_fromSeed`) and reused across all `> 240 B` one-shot calls and streaming `Hasher` instances. Seed `0` / `0n` fast-paths to the unseeded default.
- **`xxh3.withSecret(secret)` and `xxh128.withSecret(secret)`:**
  - Strictly 1 argument (extra arguments are ignored).
  - `secret` must be a `BinaryInput` (`TypeError` otherwise; strings are NOT accepted as secrets) with `byteLength >= 136` (`XXH3_SECRET_SIZE_MIN`; `RangeError` otherwise).
  - Secret bytes are **copied** into 64-byte-aligned native memory owned by a ref-counted `BoundContext` (shared with any `Hasher` it creates). Mutating the caller's `secret` buffer afterwards has no effect.
  - Uses `XXH3_64bits_withSecret` / `XXH3_128bits_withSecret` (and `XXH3_*_reset_withSecret`). The custom `secret` affects inputs of **all** lengths.
- **`xxh3.withSecretAndSeed(secret, seed)` and `xxh128.withSecretAndSeed(secret, seed)`:**
  - Both arguments are required (`secret` validated as `BinaryInput` `>= 136 B`, `seed` validated as `Seed64`; missing/`undefined` `seed` throws `TypeError`).
  - Uses `XXH3_64bits_withSecretandSeed` / `XXH3_128bits_withSecretandSeed` (and `XXH3_*_reset_withSecretandSeed`).
  - **Important upstream XXH3 behavior:** per `xxHash`'s `withSecretandSeed` contract, inputs `<= 240` bytes use **only `seed`** (with the default secret — changing `secret` has no effect on inputs `<= 240` bytes), while inputs `> 240` bytes use **only `secret`** (changing `seed` has no effect on inputs `> 240` bytes). Use `withSecret(secret)` if you want `secret` to affect short inputs (`<= 240` bytes).
- Note: `xxHash` is a **non-cryptographic** hash function; custom secrets are intended for domain separation / hash-flooding mitigation, not cryptographic authentication (MAC/HMAC).

### 4.5 Streaming `Hasher<T>`
- `createHasher()` allocates a 64-byte-aligned native `HasherImpl` (`XXH*_state_t`) initialized with the parent `HashFunction`'s bound seed/secret.
- `update(input)` feeds bytes into the state and returns `this` for chaining.
- `digest()`, `digestHex()`, `digestBytes()`, and `digestInto(out, offset?)` are **non-destructive**: they compute the digest of all bytes fed so far without mutating or invalidating the internal state. Rolling/prefix digests (`update(a); d1 = digest(); update(b); d2 = digest();`) are fully supported.
- `reset()` resets the native state to the `HashFunction`'s initial bound seed/secret without reallocating the state struct, and returns `this`.
- `clone()` returns a new, independent `Hasher<T>` whose native state is deep-copied via `XXH*_copyState` (bumping the bound `BoundContext` refcount with zero secret re-copy). Updating or resetting the clone does not affect the original and vice versa.

### 4.6 Async Stream Helpers (`hashStream*`)
- `hashStream(stream)`, `hashStreamHex(stream)`, and `hashStreamBytes(stream)` accept any `AsyncIterable<HashInput> | Iterable<HashInput>` (including Node.js `fs.createReadStream()` / `stream.Readable`, Web `ReadableStream`, and sync/async generators).
- **Strings are explicitly rejected with `TypeError`** (`hashStream('file.bin')` will NOT silently iterate characters of a filename).
- Rejects with `TypeError` if `stream` is `null`, `undefined`, a `string`, not iterable/async-iterable, or yields an invalid `HashInput`.

---

## 5. Usage Examples

```ts
import fs from 'node:fs';
import { xxh32, xxh64, xxh3, xxh128 } from 'xxhash-addon';

// 1. Hash table / sharding (short keys, V8 Fast API, 0 Buffer allocations)
const bucket = xxh32.hash('user:42') & 0xfff;
const key64 = xxh3.hash('session:abc'); // bigint

// 2. Seeded or secret-keyed hashing (validate once, bind natively)
const bloomHash = xxh64.withSeed(1337);
const h = bloomHash.hash('item-1');

const keyed = xxh3.withSecret(secretBytes);
const keyedDigest = keyed.hashHex(payload);

const combined = xxh3.withSecretAndSeed(secretBytes, 42n);
const combinedDigest = combined.hash(payload);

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
> **Transferring digest buffers to `worker_threads`:** For speed, `hashBytes()` and `digestBytes()` slice from an internal 8 KiB slab pool (`Buffer.allocUnsafe`), so transferring `buf.buffer` via `postMessage(..., [buf.buffer])` throws `DataCloneError`. If you need an independently transferable backing `ArrayBuffer`, write into a dedicated `Uint8Array` instead: `xxh3.hashInto(input, new Uint8Array(8))` or `hasher.digestInto(new Uint8Array(8))`.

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

## 7. Native Implementation Architecture

- **Shared xxHash core (`src/common/`):** Hybrid inline (`<= 240 B`) + runtime x86 `SSE2`/`AVX2`/`AVX-512` dispatch (`> 240 B`) with thread-safe `InitOnceExecuteOnce`/`pthread_once` eager initialization, stack-staged `XXH32_update` and `XXH64_update`, 64-byte-aligned `BoundContext` (pre-derived 192 B secret) and `HasherImpl`, and NEON/SSE2/SWAR `addon_is_ascii`.
- **V8 Fast API engine (`src/v8/`):** C++ `v8::CFunction` fast calls for Node 20/22/24/26, zero-copy `FastOneByteString` + SIMD ASCII validation, `WriteOneByteV2` fast slow-string path for `ConsString`/`SlicedString`/`hashHex`, `node::AddEnvironmentCleanupHook` for LeakSanitizer-clean teardown, and C-pinned 8 KiB output pool.
- **Pure-C99 Node-API v8 fallback (`src/napi/`):** Zero stack canaries on the binary hot path (`napi_get_buffer_info` 1-call fast path), bound `void* data` contexts with per-function finalizers, growable 4 KB → 192 KB string scratch, and `napi_set_instance_data` cleanup.

---

## 8. Additive Roadmap (v3.1+, Semver-Minor)

All of the following fit cleanly onto v3.0 without breaking changes:

- **v3.1 — Secrets, Encodings & Hash-Table Ergonomics:**
  - `generateSecret(seed: HashInput): Buffer` (`XXH3_generateSecret`) and `generateSecretFromSeed(seed: Seed64): Buffer` (`XXH3_generateSecret_fromSeed`).
  - `hashBase64url(input)` / `digestBase64url()` / `hashStreamBase64url(stream)` for compact HTTP ETags and cache keys.
  - `Hasher.prototype.digestAndReset()` (single native crossing for finalize+reuse loops).
  - Typed primitive writers on `Hasher` (`updateUint32`, `updateInt32`, `updateFloat64`, `updateBigUint64`) and/or structured composite key hashing (`hashKey(...values)`, `createKeyHasher()`) with length-delimiting and `-0`/`NaN` canonicalization.
  - `hashBatch(inputs, out?)` to amortize call overhead over contiguous slabs of short keys.
- **v3.2 — Ecosystem Adapters & Async Offloading:**
  - `xxhash-addon/compat` (`node:crypto.Hash`-compatible adapter class for Webpack `output.hashFunction` and similar tools).
  - `HashFunction.prototype.createTransform()` (`stream.Transform` adapter for `stream.pipeline`).
  - `HashFunction.prototype.hashAsync(input)` (libuv worker-thread hashing for very large single buffers).
