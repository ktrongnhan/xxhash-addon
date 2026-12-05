High-performance `xxHash` addon for Node.js — up to ***50x faster*** than `crypto.hash('md5')` and consistently faster than Node.js's built-in `zlib.crc32` across every payload size (`0 B`–`16 MB`)

![npm](https://img.shields.io/npm/v/xxhash-addon?style=plastic)
![NPM](https://img.shields.io/npm/l/xxhash-addon?style=plastic)

[![CI](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml)
[![Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml)

Overview
===========
`xxhash-addon` is a dual-engine native addon for Node.js (`>=20.0.0`) wrapping upstream [`xxHash`](https://github.com/Cyan4973/xxHash) `v0.8.4` (`XXH32`, `XXH64`, `XXH3`, and `XXH128`) — pairing a **V8 Fast API (`v8::CFunction`)** engine for Node.js 20/22/24/26 with an optimized **pure-C99 Node-API v8** universal fallback for future Node majors, Bun, Deno, and Electron.

**v3** is a breaking, API-first redesign engineered for both ergonomics and maximal performance across short keys, strings, and multi-megabyte streams. See [docs/v3-api.md](https://github.com/ktrongnhan/xxhash-addon/blob/master/docs/v3-api.md) for the full specification and v2 → v3 migration table.

Why v3?
==========
1. **Clean, monomorphic API:** Frozen namespaces (`xxh32`, `xxh64`, `xxh3`, `xxh128`) with dedicated methods (`hash`, `hashHex`, `hashBytes`, `hashInto`, `hashStream*`, `createHasher`) and bind-once `withSeed()`, `withSecret()`, and `withSecretAndSeed()`.
2. **Beats `zlib.crc32` at every size (`0 B`–`16 MB`):** V8 Fast API (`v8::CFunction`) drops one-shot call overhead to **~8–9 ns** over raw C (~11–13 ns for 16–32 B buffers, ~7–9 ns zero-copy for flat ASCII strings via `FastOneByteString` + SIMD ASCII validation), pre-derives 192-byte secrets in `withSeed()`, uses hybrid inline (`<= 240 B`) + runtime x86 `SSE2`/`AVX2`/`AVX-512` dispatch (`> 240 B`) and ARM64 NEON, and builds Windows prebuilds with `ClangCL` for LLVM SIMD codegen.
3. **Zero runtime dependencies & zero `install` scripts:** Prebuilt dual-engine binaries (`addon-v8-{115,127,137}.node` + universal `addon-napi.node`) ship inside platform-scoped `@xxhash-addon/*` `optionalDependencies` — works out of the box with `npm --ignore-scripts`, pnpm v10+, and static bundler tracing.
4. **First-class ESM, CommonJS, TypeScript, and `worker_threads` support.**


CI Benchmarks
==========

Benchmarks run automatically on every push to `master` and can also be triggered manually. Results are published as a [GitHub Actions Job Summary](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml) — click any workflow run to see the consolidated throughput table.

**Coverage:** Linux x86_64/ARM64 (GCC + Clang), macOS x86_64/ARM64 (Clang), Windows x86_64/ARM64 (ClangCL), Node.js 24.

The benchmark measures both **streaming** (`update()` + `digest()`) and **one-shot** (`hash()`) throughput across buffer sizes from 32 B to 16 MB. Iterations are auto-tuned to ~1 s per measurement, with 2 warmup runs and 5 measured runs, reporting median throughput in GB/s. The headline table below shows streaming throughput at 64 KB chunks — the default `fs.createReadStream` buffer size.

To run locally:
```bash
npm run build
npm run benchmark
```

To compare directly against raw C and `zlib.crc32` across `0 B` – `1 MB`:
```bash
node scripts/bench-compare.js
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
* Covers all 4 `xxHash` variants: `xxh32`, `xxh64`, `xxh3` (64-bit), and `xxh128` (128-bit).
* Supports seeds (`withSeed`), custom secrets (`withSecret(secret)` for all input lengths), and combined upstream secret+seed mode (`withSecretAndSeed(secret, seed)` for `xxh3` / `xxh128`).
* Accepts `Buffer`, `Uint8Array`, any `ArrayBufferView` (including `Float16Array`), `ArrayBuffer`, `SharedArrayBuffer`, and UTF-8 `string` directly.
* Produces canonical big-endian bytes and lowercase hex matching `xxhsum` and Redis `DIGEST`, plus direct unsigned integer returns (`number` / `bigint`).
* Lightweight reusable streaming `Hasher` with non-destructive `digest*()`, `reset()`, and `clone()`, plus async `hashStream*()` for Node `Readable` and Web `ReadableStream` (explicitly rejecting plain strings).
* Unbound methods on every `HashFunction` (safe to pass directly as callbacks, e.g., `{ hashFn: xxh3.hashHex }` or `keys.map(xxh3.hash)`).
* Tested on both V8 Fast API and Node-API v8 engines against upstream `xxHash` sanity vectors, ASan/UBSan/LSan sanitizers, GC stress, and 8-worker concurrency.
* Zero runtime dependencies, zero `install` scripts, dual ESM + CommonJS exports, and bundled TypeScript types (`.d.ts` + `.d.mts`).


Installation
=========
```bash
npm install xxhash-addon
```

Requires **Node.js `>=20.0.0`**. TypeScript projects using `Buffer` types should install `@types/node` matching their Node.js major version.

Prebuilt binaries (V8 Fast API for Node 20/22/24/26 + universal Node-API v8 fallback for future Node majors, Bun, Deno, Electron) are installed automatically via scoped `optionalDependencies` (`@xxhash-addon/*`) with **no `install` script** and **no C compiler required**. Set `XXHASH_FORCE_NAPI=1` if you want to force the pure Node-API v8 fallback engine. Because the main package omits C/C++ source fallback to stay minimal, do not install with `--omit=optional`; platforms outside the 8 prebuilt targets below can build from source with `npm run build` (or offline `npm run build:napi`) in a git checkout:

| Platform | Architecture | Package |
|----------|-------------|---------|
| Linux (glibc >= 2.28) | x64, arm64 | `@xxhash-addon/linux-x64-gnu`, `@xxhash-addon/linux-arm64-gnu` |
| Linux (musl / Alpine) | x64, arm64 | `@xxhash-addon/linux-x64-musl`, `@xxhash-addon/linux-arm64-musl` |
| macOS | arm64, x64 | `@xxhash-addon/darwin-arm64`, `@xxhash-addon/darwin-x64` |
| Windows (ClangCL, MSVC-ABI) | x64, arm64 | `@xxhash-addon/win32-x64-msvc`, `@xxhash-addon/win32-arm64-msvc` |


Example
=========

In an ES module (or CommonJS with `const { xxh32, xxh3 } = require('xxhash-addon')`):

```javascript
import fs from 'node:fs';
import { xxh32, xxh64, xxh3, xxh128 } from 'xxhash-addon';

// 1. One-shot hashing (Buffer, Uint8Array, ArrayBuffer, DataView, or UTF-8 string)
const int32 = xxh32.hash('hello there');       // number (uint32)
const int64 = xxh3.hash('hello there');        // bigint (uint64)
const hex = xxh3.hashHex('hello there');       // 16-char lowercase canonical hex
const bytes = xxh3.hashBytes('hello there');   // 8-byte canonical big-endian Buffer

// 2. Write canonical bytes directly into a caller-owned Uint8Array / Buffer (no output allocation)
const slab = new Uint8Array(64);
xxh128.hashInto('hello there', slab, 16);

// 3. Bind-once seeded or secret-keyed HashFunction (zero per-call validation)
const seeded = xxh64.withSeed(42n);
console.log(seeded.hashHex('key-1'));

const keyed = xxh3.withSecret(secretBytes); // >= 136 bytes; affects all lengths
console.log(keyed.hashHex('payload'));

const combined = xxh3.withSecretAndSeed(secretBytes, 42n); // seed <=240B, secret >240B
console.log(combined.hashHex('payload'));

// 4. Streaming Hasher: chainable update, non-destructive digest, reset & clone
const prefix = xxh3.createHasher().update('v1:').update('tenant-1:');
const msgA = prefix.clone().update('body-a').digestHex();
const msgB = prefix.clone().update('body-b').digestHex();

// Reuse native state across multi-chunk records without reallocating:
const hasher = xxh3.createHasher();
for (const recordChunks of [['header:', 'payload-1'], ['header:', 'payload-2']]) {
  hasher.reset();
  for (const chunk of recordChunks) hasher.update(chunk);
  console.log(hasher.digestHex());
}

// 5. Async streams (Node Readable, Web ReadableStream, iterables)
const fileHex = await xxh3.hashStreamHex(fs.createReadStream('README.md'));
```


API Reference
===========

See [docs/v3-api.md](https://github.com/ktrongnhan/xxhash-addon/blob/master/docs/v3-api.md) for the complete specification, error contracts, and v2 → v3 migration guide.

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

  hash(input: HashInput): T;
  hashHex(input: HashInput): string;
  hashBytes(input: HashInput): Buffer;
  hashInto<B extends Uint8Array>(input: HashInput, out: B, offset?: number): B;

  hashStream(stream: StreamInput): Promise<T>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  hashStreamBytes(stream: StreamInput): Promise<Buffer>;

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
```

Root exports:
- `xxh32`: `HashFunction<number, 'xxh32', 4>` + `withSeed(seed: Seed32)`
- `xxh64`: `HashFunction<bigint, 'xxh64', 8>` + `withSeed(seed: Seed64)`
- `xxh3`: `HashFunction<bigint, 'xxh3', 8>` + `withSeed(seed: Seed64)` + `withSecret(secret: BinaryInput)` + `withSecretAndSeed(secret: BinaryInput, seed: Seed64)`
- `xxh128`: `HashFunction<bigint, 'xxh128', 16>` + `withSeed(seed: Seed64)` + `withSecret(secret: BinaryInput)` + `withSecretAndSeed(secret: BinaryInput, seed: Seed64)`


Development
=========

```bash
git clone https://github.com/ktrongnhan/xxhash-addon
git submodule update --init
npm run build        # builds both V8 Fast API (addon-v8) and N-API v8 (addon-napi)
npm run build:napi   # offline pure-C99 Node-API v8 build only
npm test             # tests both V8 Fast API and XXHASH_FORCE_NAPI=1
npm run test:scripts
npm run benchmark
```

For offline V8 Fast API builds, point `XXHASH_V8_HEADER_PATH` to a local copy of `v8-fast-api-calls.h` matching your Node.js version. On Windows, set `USE_CLANG_CL=1` to build with Visual Studio's `ClangCL` toolset (standard MSVC is used by default if unset).

**Sanitizer build (ASan + UBSan):**

```bash
npm run debug:build
# macOS (both engines):
DYLD_INSERT_LIBRARIES=$(clang -print-file-name=libclang_rt.asan_osx_dynamic.dylib) node --expose-gc xxhash-addon.test.js
XXHASH_FORCE_NAPI=1 DYLD_INSERT_LIBRARIES=$(clang -print-file-name=libclang_rt.asan_osx_dynamic.dylib) node --expose-gc xxhash-addon.test.js
# Linux (both engines):
LD_PRELOAD=$(clang -print-file-name=libasan.so) ASAN_OPTIONS=detect_leaks=1 LSAN_OPTIONS=suppressions=suppr.lsan node --expose-gc xxhash-addon.test.js
XXHASH_FORCE_NAPI=1 LD_PRELOAD=$(clang -print-file-name=libasan.so) ASAN_OPTIONS=detect_leaks=1 LSAN_OPTIONS=suppressions=suppr.lsan node --expose-gc xxhash-addon.test.js
```

**Upgrading `xxHash`:**

```bash
git submodule update --remote
git add xxHash
git commit -m "Bump xxHash to..."
```


Releasing (maintainers)
===========

Keep release notes under `## Unreleased` in `CHANGELOG.md`. To release, open [Actions → Release](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/release.yml), select `master`, and enter a new stable version such as `3.0.0` without a `v` prefix.

- Leave **Dry run** checked to preview the version/changelog diff and build/test all 8 `@xxhash-addon/*` platform packages (Node 20/22/24/26 V8 Fast API + universal Node-API v8) and `xxhash-addon` without pushing commits, creating PRs or tags, or publishing to npm.
- Uncheck **Dry run** to update `package.json` (including `@xxhash-addon/*` `optionalDependencies`), `package-lock.json`, and `CHANGELOG.md` through a release PR, then build, verify, and publish all 8 platform packages and `xxhash-addon` with provenance.

To check release scripts locally, run `npm run test:scripts` (no dependency installation required).


License
===========
The project is licensed under BSD-2-Clause.
