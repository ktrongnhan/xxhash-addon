Yet another `xxhash` addon for Node.js which can be ***x50 times faster*** than `crypto` MD5

__IMPORTANT__: `xxhash-addon` v2 wraps [xxHash](https://github.com/Cyan4973/xxHash) `v0.8.4` in a pure-C99 Node-API v8 (`NAPI_VERSION=8`) addon with a heavy focus on performance, safety, and API versatility while staying 100% backwards-compatible across all `v2.x` releases.

![npm](https://img.shields.io/npm/v/xxhash-addon?style=plastic)
![NPM](https://img.shields.io/npm/l/xxhash-addon?style=plastic)

[![CI](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml)
[![Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml)

Overview
===========
`xxhash-addon` is a pure-C99 Node-API (`NAPI_VERSION=8`) native addon for Node.js (`>=16.0.0`), Bun, and Deno. It wraps [xxHash](https://github.com/Cyan4973/xxHash) `v0.8.4` (including `XXH32`, `XXH64`, `XXH3` 64-bit, and `XXH3` 128-bit) with:

* Hybrid inlined small-input (`<= 240 B`) + runtime x86 AVX2/AVX-512 SIMD dispatch (`> 240 B`) and NEON on ARM64
* Zero-`napi_unwrap` streaming hashers backed by private 64-byte-aligned `ArrayBuffer` states
* Fast pooled `Buffer` digests (`hash` / `digest`) plus zero-allocation `hashInt`, `hashHex`, `hashInto`, `digestInt`, `digestHex`, and `digestInto`
* Direct UTF-8 `string`, `Buffer`, `TypedArray`, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`, and async/sync stream hashing (`hashStream*`)
* Always-on runtime argument, bounds, offset, and seed/secret validation

CI Benchmarks
==========

Benchmarks run automatically on every push to `master` and can also be triggered manually. Results are published as a [GitHub Actions Job Summary](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml) — click any workflow run to see the consolidated throughput table.

**Coverage:** Linux x86_64/ARM64 (GCC + Clang), macOS x86_64/ARM64 (Clang), Windows x86_64/ARM64 (ClangCL + MSVC), Node.js 24.

The benchmark measures both **streaming** (`update()` + `digest()`) and **one-shot** (`hash()`) throughput across buffer sizes from 1 KB to 16 MB, plus 32-byte small-key latency. Iterations are auto-tuned to ~1 s per measurement, with 2 warmup runs and 5 measured runs, reporting median throughput in GB/s. The headline table below shows streaming throughput at 64 KB chunks — the default `fs.createReadStream` buffer size.

To run locally:
```bash
npm run benchmark
```

To save results as JSON:
```bash
BENCHMARK_OUTPUT=results.json node benchmark.js
```

<!-- BENCHMARK_RESULTS_START -->
## Benchmark Results

> Streaming throughput in GB/s at 64 KB chunks (higher is better). Median of 5 runs.

| Platform | Compiler | Node | XXH64 | XXH3 | XXH128 | MD5 | SHA1 |
|----------|----------|------|------:|------:|------:|------:|------:|
| macOS arm64 | Apple Clang 21.0.0 | v24 | 13.24 | 33.47 | 33.53 | 0.65 | 2.18 |
| macOS x64 | Apple Clang 17.0.0 | v24 | 13.69 | 34.73 | 35.29 | 0.82 | 1.01 |
| Linux arm64 | Clang 18.1.3 | v24 | 19.01 | 20.04 | 20.04 | 0.70 | 1.94 |
| Linux arm64 | GCC 13.3.0 | v24 | 20.97 | 19.80 | 19.80 | 0.70 | 1.94 |
| Linux x64 | Clang 21.1.8 | v24 | 11.56 | 40.99 | 41.10 | 0.66 | 1.58 |
| Linux x64 | GCC 15.2.0 | v24 | 11.11 | 45.62 | 45.81 | 0.63 | 1.56 |
| Windows arm64 | MSVC 18.12.12405.243 | v24 | 20.73 | 10.32 | 10.32 | 0.66 | 0.74 |
| Windows x64 | MSVC 18.12.12405.243 | v24 | 11.34 | 14.25 | 14.25 | 0.66 | 1.58 |

*Generated at 2026-11-27T04:54:53.883Z with xxHash v0.8.4*

<!-- BENCHMARK_RESULTS_END -->


Features
==========
* Covers all 4 xxHash variants: `XXHash32`, `XXHash64`, `XXHash3` (64-bit), and `XXHash128` (128-bit).
* Supports seeds (`number`, `bigint`, or canonical 4-/8-byte binary buffers), XXH3 custom secrets (`>= 136` bytes), and combined `withSecretAndSeed(secret, seed)`.
* Consistently produces canonical (big-endian) byte order as per [xxHash's recommendation](https://github.com/Cyan4973/xxHash/blob/e2f4695899e831171ecd2e780078474712ea61d3/xxhash.h#L243).
* Accepts `Buffer`, `Uint8Array`, any `TypedArray`, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`, and UTF-8 `string` inputs directly.
* Provides `hash`, `hashInt`, `hashHex`, `hashInto`, `hashStream`, `hashStreamInt`, `hashStreamHex`, `withSeed`, `withSecret`, `withSecretAndSeed`, `createHasher`, `clone`, and chainable `update` / `reset`.
* Extensively tested against xxHash's official sanity vectors, `worker_threads`, cross-realm `node:vm`, and ASan/UBSan/LSan sanitizers.
* Minimal dependency: one tiny runtime dependency ([`node-gyp-build`](https://github.com/prebuild/node-gyp-build), 3 KB, zero transitive dependencies) with automatic source compilation fallback.
* Full TypeScript definitions (`index.d.ts`) and ESM + CommonJS support.

Installation
=========
```bash
npm install xxhash-addon
```

TypeScript projects need `@types/node` for the addon's `Buffer` types. Use the version that matches your Node.js major version.

Prebuilt binaries are included for the following platforms — no C compiler required:

| Platform | Architecture |
|----------|-------------|
| Linux (glibc `>= 2.28`) | x64, arm64 |
| Linux (musl / Alpine) | x64, arm64 |
| macOS | x64 (Intel, `>= 10.15`), arm64 (Apple Silicon, `>= 11.0`) |
| Windows | x64, arm64 (built with ClangCL + static CRT) |

For other platforms, the addon falls back to compiling from source via `node-gyp`, which requires a C99 toolchain (GCC, Clang, or MSVC / ClangCL) and Python 3.


Example
=========

In a Node.js ES module, use named imports:

```javascript
import { XXHash3, XXHash128 } from 'xxhash-addon';

// Fast one-shot hashing (Buffer, TypedArray, ArrayBuffer, or UTF-8 string)
console.log(XXHash3.hashHex('hello there'));        // fixed-width lowercase hex
console.log(XXHash3.hashInt('hello there'));        // unsigned 64-bit BigInt
console.log(XXHash3.hash(Buffer.from('hello there'))); // canonical 8-byte Buffer

// Zero-allocation write into an existing Uint8Array / Buffer (transferable!)
const out = new Uint8Array(XXHash128.byteLength);
XXHash128.hashInto('hello there', out);

// Seeded & secret one-shot / streaming facades
const seeded = XXHash3.withSeed(42n);
console.log(seeded.hashHex('hello there'));

const secret = Buffer.alloc(192, 0x5a);
const keyed = XXHash3.withSecret(secret);
console.log(keyed.hashInt('hello there'));

// Streaming with chaining and clone()
const hasher = new XXHash3(42n).update('hello ').update('there');
const snapshot = hasher.clone();
console.log(hasher.digestHex());
hasher.reset().update('next payload');

// Hashing Node Readable streams, Web ReadableStream, AsyncIterable, or Iterable
import fs from 'node:fs';
const fileHash = await XXHash3.hashStreamHex(fs.createReadStream('package.json'));
console.log(fileHash);
```

In CommonJS, use `require`:

```javascript
const { XXHash32, XXHash3 } = require('xxhash-addon');

console.log(XXHash32.hashHex('hello there'));
const hasher32 = new XXHash32(Buffer.from([0, 0, 0, 0]));
hasher32.update(Buffer.from('hel')).update(Buffer.from('lo there'));
console.log(hasher32.digest().toString('hex'));
```


FAQ
=========

1. **Are runtime type checks always enabled?**
   Yes. As of v2.2, runtime argument, bounds, offset, and seed/secret validation is always enabled in the pure-C99 Node-API layer with minimal overhead (~1 single `napi_get_buffer_info` fast-path call for binary inputs). Invalid arguments throw clean `TypeError` / `RangeError` exceptions instead of crashing.

2. **Can I transfer the `Buffer` returned by `hash()` or `digest()` to a `Worker` via `postMessage(..., [buf.buffer])`?**
   No — for maximum speed (~5× faster than `napi_create_buffer`), `hash()` and `digest()` allocate from Node.js's built-in non-transferable `Buffer.allocUnsafe()` slab pool. If you need a transferable `ArrayBuffer`, pass your own `Uint8Array` to `hashInto()` or `digestInto()`:
   ```javascript
   const out = XXHash3.hashInto(input, new Uint8Array(XXHash3.byteLength));
   worker.postMessage(out, [out.buffer]);
   ```

3. **Is `items.map(XXHash3.hash)` safe?**
   Yes. `hash(input)`, `hashInt(input)`, and `hashHex(input)` are strictly single-argument methods — extra arguments passed by `Array.prototype.map` (index, array) are ignored. Use `withSeed(seed)` / `withSecret(secret)` / `withSecretAndSeed(secret, seed)` for keyed hashing.


Development
=========

```bash
git clone https://github.com/ktrongnhan/xxhash-addon
git submodule update --init
npm ci --ignore-scripts
npm run ci:build
npm test
npm run test:scripts
npm run audit:binary
npm run benchmark
```

**Sanitizer testing (ASan + UBSan):**

```bash
npm run debug:build
# macOS:
DYLD_INSERT_LIBRARIES=$(clang -print-file-name=libclang_rt.asan_osx_dynamic.dylib) node --expose-gc xxhash-addon.test.js
# Linux:
LD_PRELOAD=$(clang -print-file-name=libasan.so) ASAN_OPTIONS=detect_leaks=1 LSAN_OPTIONS=suppressions=suppr.lsan node --expose-gc xxhash-addon.test.js
```

**How to upgrade xxHash?**

```bash
git submodule update --remote
git status
git add xxHash
git commit -m "Bump xxHash to..."
```


Releasing (maintainers)
===========

Keep release notes under `## Unreleased` in `CHANGELOG.md`. To release, open [Actions → Release](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/release.yml), select `master`, and enter a new stable version such as `2.2.0` without a `v` prefix.

- Leave **Dry run** checked to preview the version/changelog diff and build/test the package without pushing commits, creating PRs or tags, or publishing to npm.
- Uncheck **Dry run** to update both package version files and move the Unreleased notes under the new version. The workflow creates and merges a release metadata PR, then automatically starts a second Release run from the merged commit so npm provenance identifies the release source. It builds, audits, and tests all eight prebuild targets (`manylinux_2_28` glibc x64/arm64, Alpine musl x64/arm64, macOS x64/arm64, Windows ClangCL x64/arm64), publishes the inspected tarball with provenance, creates the Git tag and GitHub Release using the changelog notes, and checks npm's tarball integrity and provenance metadata.

To check release preparation and binary audit scripts locally, run `node --test scripts/*.test.js` (Node.js 20+; no dependency installation required).


API reference
===========

See [index.d.ts](./index.d.ts) for the complete TypeScript declarations.

```ts
export type BinaryInput = ArrayBufferView | ArrayBuffer | SharedArrayBuffer;
export type HashInput = BinaryInput | string;
export type StreamInput =
  | NodeJS.ReadableStream
  | ReadableStream<HashInput>
  | AsyncIterable<HashInput>
  | Iterable<HashInput>;
export type Seed32 = number | bigint | BinaryInput;
export type Seed64 = number | bigint | BinaryInput;

export interface XXHash<TInt extends number | bigint = number | bigint, TByteLength extends number = number> {
  readonly byteLength: TByteLength;
  update(data: HashInput): this;
  digest(): Buffer;
  digestInt(): TInt;
  digestHex(): string;
  digestInto<T extends Uint8Array>(out: T, offset?: number): T;
  reset(): this;
  clone(): this;
}

export interface BoundHashFunction<THasher, TInt, TByteLength> {
  readonly byteLength: TByteLength;
  hash(data: HashInput): Buffer;
  hashInt(data: HashInput): TInt;
  hashHex(data: HashInput): string;
  hashInto<T extends Uint8Array>(data: HashInput, out: T, offset?: number): T;
  hashStream(stream: StreamInput): Promise<Buffer>;
  hashStreamInt(stream: StreamInput): Promise<TInt>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  createHasher(): THasher;
}
```

* **`XXHash32`**: `byteLength = 4`, `digestInt() / hashInt(): number` (`uint32`), `new XXHash32(seed?: Seed32)`, `withSeed(seed?: Seed32)`.
* **`XXHash64`**: `byteLength = 8`, `digestInt() / hashInt(): bigint` (`uint64`), `new XXHash64(seed?: Seed64)`, `withSeed(seed?: Seed64)`.
* **`XXHash3`**: `byteLength = 8`, `digestInt() / hashInt(): bigint` (`uint64`), `new XXHash3(seedOrSecret?: Seed64 | BinaryInput)`, `withSeed(seed?: Seed64)`, `withSecret(secret: BinaryInput)`, `withSecretAndSeed(secret: BinaryInput, seed: Seed64)`.
* **`XXHash128`**: `byteLength = 16`, `digestInt() / hashInt(): bigint` (`uint128`), `new XXHash128(seedOrSecret?: Seed64 | BinaryInput)`, `withSeed(seed?: Seed64)`, `withSecret(secret: BinaryInput)`, `withSecretAndSeed(secret: BinaryInput, seed: Seed64)`.


Licence
===========
The project is licensed under BSD-2-Clause. Bundled `xxHash` is licensed under BSD-2-Clause (`xxHash/LICENSE`).
