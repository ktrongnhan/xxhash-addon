High-performance `xxHash` addon for Node.js — up to ***50x faster*** than `crypto.hash('md5')`

![npm](https://img.shields.io/npm/v/xxhash-addon?style=plastic)
![NPM](https://img.shields.io/npm/l/xxhash-addon?style=plastic)

[![CI](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml)
[![Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml)

Overview
===========
`xxhash-addon` is a pure-C Node-API (N-API v8) addon for Node.js (`>=18.0.0`) wrapping upstream [`xxHash`](https://github.com/Cyan4973/xxHash) `v0.8.4` (`XXH32`, `XXH64`, `XXH3`, and `XXH128`).

**v3** is a breaking, API-first redesign built for both ergonomics and high performance across short keys, strings, and multi-megabyte byte streams. See [docs/v3-api.md](https://github.com/ktrongnhan/xxhash-addon/blob/master/docs/v3-api.md) for the full specification and v2 → v3 migration table.

Why v3?
==========
1. **Clean, monomorphic API:** Frozen namespaces (`xxh32`, `xxh64`, `xxh3`, `xxh128`) with dedicated methods (`hash`, `hashHex`, `hashBytes`, `hashInto`, `hashStream*`, `createHasher`) and bind-once `withSeed()` / `withSecret()`.
2. **Low overhead & high throughput:** Numeric defaults (`number`/`bigint`) with zero `Buffer` allocation (~40 ns N-API call floor on 32 B keys, within 1–3% of raw C on ≥64 KB buffers), zero-copy `TypedArray`/`Buffer` extraction, lazily derived `XXH3` secrets for `withSeed()`, runtime x86 `SSE2`/`AVX2`/`AVX-512` dispatch and ARM64 NEON, plus a hybrid C-stack / `simdutf` UTF-8 string path.
3. **Zero runtime dependencies & zero `install` scripts:** Prebuilt ABI-stable Node-API binaries are distributed via platform-scoped `@xxhash-addon/*` `optionalDependencies` — works out of the box with `npm --ignore-scripts` and pnpm v10+.
4. **First-class ESM, CommonJS, TypeScript, and `worker_threads` support.**


CI Benchmarks
==========

Benchmarks run automatically on every push to `master` and can also be triggered manually. Results are published as a [GitHub Actions Job Summary](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml) — click any workflow run to see the consolidated throughput table.

**Coverage:** Linux x86_64/ARM64 (GCC + Clang), macOS x86_64/ARM64 (Clang), Windows x86_64/ARM64 (MSVC), Node.js 24.

The benchmark measures both **streaming** (`update()` + `digest()`) and **one-shot** (`hash()`) throughput across buffer sizes from 32 B to 16 MB. Iterations are auto-tuned to ~1 s per measurement, with 2 warmup runs and 5 measured runs, reporting median throughput in GB/s. The headline table below shows streaming throughput at 64 KB chunks — the default `fs.createReadStream` buffer size.

To run locally:
```bash
npm run build
npm run benchmark
```

To compare directly against raw C across `0 B` – `1 MB`:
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
* Supports seeds (`withSeed`) and custom secrets (`withSecret(secret, seed?)` for `xxh3` / `xxh128`).
* Accepts `Buffer`, `Uint8Array`, any `ArrayBufferView`, `ArrayBuffer`, `SharedArrayBuffer`, and UTF-8 `string` directly.
* Produces canonical big-endian bytes and lowercase hex matching `xxhsum` and Redis `DIGEST`, plus direct unsigned integer returns (`number` / `bigint`).
* Lightweight reusable streaming `Hasher` with non-destructive `digest*()`, `reset()`, and `clone()`, plus async `hashStream*()` for Node `Readable` and Web `ReadableStream`.
* Unbound methods on every `HashFunction` (safe to pass directly as callbacks, e.g., `{ hashFn: xxh3.hashHex }` or `keys.map(xxh3.hash)`).
* Tested against upstream `xxHash` sanity vectors, ASan/UBSan/LSan sanitizers, GC stress, and `worker_threads`.
* Zero runtime dependencies, zero `install` scripts, dual ESM + CommonJS exports, and bundled TypeScript types (`.d.ts` + `.d.mts`).


Installation
=========
```bash
npm install xxhash-addon
```

Requires **Node.js `>=18.0.0`**. TypeScript projects using `Buffer` types should install `@types/node` matching their Node.js major version.

Prebuilt ABI-stable Node-API binaries are installed automatically via scoped `optionalDependencies` (`@xxhash-addon/*`) with **no `install` script** and **no C compiler required**. Because the main package omits C source fallback to stay ~10 KB, do not install with `--omit=optional`, and note that platforms outside the 8 prebuilt targets below (e.g., 32-bit architectures, FreeBSD, `ppc64le`, `s390x`) are not supported by prebuilt npm installs (build from source with `npm run build` in a git checkout if needed):

| Platform | Architecture | Package |
|----------|-------------|---------|
| Linux (glibc) | x64, arm64 | `@xxhash-addon/linux-x64-gnu`, `@xxhash-addon/linux-arm64-gnu` |
| Linux (musl / Alpine) | x64, arm64 | `@xxhash-addon/linux-x64-musl`, `@xxhash-addon/linux-arm64-musl` |
| macOS | arm64, x64 | `@xxhash-addon/darwin-arm64`, `@xxhash-addon/darwin-x64` |
| Windows | x64, arm64 | `@xxhash-addon/win32-x64-msvc`, `@xxhash-addon/win32-arm64-msvc` |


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

const keyed = xxh3.withSecret(secretBytes); // >= 136 bytes
console.log(keyed.hashHex('payload'));

// 4. Streaming Hasher: chainable update, non-destructive digest, reset & clone
const prefix = xxh3.createHasher().update('v1:').update('tenant-1:');
const msgA = prefix.clone().update('body-a').digestHex();
const msgB = prefix.clone().update('body-b').digestHex();

// Reuse native state in a loop without reallocating:
const hasher = xxh32.createHasher();
for (const chunk of ['hello ', 'world']) {
  hasher.reset().update(chunk);
  console.log(hasher.digest());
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

export interface HashFunction<T extends number | bigint = number | bigint> {
  readonly name: 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128';
  readonly byteLength: 4 | 8 | 16;

  hash(input: HashInput): T;
  hashHex(input: HashInput): string;
  hashBytes(input: HashInput): Buffer;
  hashInto<B extends Uint8Array>(input: HashInput, out: B, offset?: number): B;

  hashStream(stream: StreamInput): Promise<T>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  hashStreamBytes(stream: StreamInput): Promise<Buffer>;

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
```

Root exports:
- `xxh32`: `HashFunction<number>` + `withSeed(seed: Seed32)`
- `xxh64`: `HashFunction<bigint>` + `withSeed(seed: Seed64)`
- `xxh3`: `HashFunction<bigint>` + `withSeed(seed: Seed64)` + `withSecret(secret: BinaryInput, seed?: Seed64)`
- `xxh128`: `HashFunction<bigint>` + `withSeed(seed: Seed64)` + `withSecret(secret: BinaryInput, seed?: Seed64)`


Development
=========

```bash
git clone https://github.com/ktrongnhan/xxhash-addon
git submodule update --init
npm run build
npm test
npm run test:scripts
npm run benchmark
```

**Sanitizer build (ASan + UBSan):**

```bash
npm run debug:build
# macOS:
DYLD_INSERT_LIBRARIES=$(clang -print-file-name=libclang_rt.asan_osx_dynamic.dylib) node --expose-gc xxhash-addon.test.js
# Linux:
LD_PRELOAD=$(clang -print-file-name=libasan.so) ASAN_OPTIONS=detect_leaks=1 LSAN_OPTIONS=suppressions=suppr.lsan node --expose-gc xxhash-addon.test.js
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

- Leave **Dry run** checked to preview the version/changelog diff and build/test all 8 `@xxhash-addon/*` platform packages and `xxhash-addon` without pushing commits, creating PRs or tags, or publishing to npm.
- Uncheck **Dry run** to update `package.json` (including `@xxhash-addon/*` `optionalDependencies`), `package-lock.json`, and `CHANGELOG.md` through a release PR, then build, verify, and publish all 8 platform packages and `xxhash-addon` with provenance.

To check release scripts locally, run `npm run test:scripts` (no dependency installation required).


License
===========
The project is licensed under BSD-2-Clause.
