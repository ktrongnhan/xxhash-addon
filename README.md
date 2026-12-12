# xxhash-addon

Fast, audited native xxHash (`XXH32`, `XXH64`, `XXH3`, `XXH128`) for Node.js, Bun, and Deno.

[![npm](https://img.shields.io/npm/v/xxhash-addon)](https://www.npmjs.com/package/xxhash-addon)
[![license](https://img.shields.io/npm/l/xxhash-addon)](./LICENSE)
[![CI](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml)
[![Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml)

## Quick Start

```bash
npm install xxhash-addon
```

```javascript
import fs from 'node:fs';
import { XXHash3, XXHash128 } from 'xxhash-addon';

const key = Buffer.from('user:9f8b2a1c-4d3e-4a7b-8c1d-2e5f6a7b8c9d');

// One-shot hashing — Buffer, TypedArray, DataView, ArrayBuffer, or UTF-8 string
XXHash3.hashInt(key);            // 64-bit BigInt   · ~51–99 ns  (zero Buffer alloc)
XXHash3.hash(key);               // 8-byte Buffer   · ~71–155 ns (3.3–7.4× faster vs v2.1.2)
XXHash3.hashHex('hello there');  // 16-char hex     · UTF-8 strings accepted directly

// Seeded & keyed hashing (XXHash3 / XXHash128 also support >=136-byte custom secrets)
const seeded = XXHash3.withSeed(42n);
seeded.hashInt(key);             // ~51–143 ns      · bound facade avoids re-parsing seeds

// Streaming (chainable, resettable, cloneable) — 15–35 GB/s on 32 MB distinct 64 KB chunks
const hasher = new XXHash3(42n).update(chunk1).update(chunk2);
const snapshot = hasher.clone();
const digest = hasher.digestHex();
hasher.reset().update(nextPayload);

// Async / sync streams (Node Readable, Web ReadableStream, AsyncIterable, Iterable)
const fileHash = await XXHash128.hashStreamHex(fs.createReadStream('archive.tar'));
```

CommonJS works out of the box too: `const { XXHash32, XXHash64, XXHash3, XXHash128 } = require('xxhash-addon');`.

## Why `xxhash-addon`?

- **Real SIMD, zero shortcuts:** Pure-C99 Node-API v8 (`NAPI_VERSION=8`) wrapper around [xxHash](https://github.com/Cyan4973/xxHash) `v0.8.4` (`XXH32`, `XXH64`, `XXH3`, `XXH128`) with runtime AVX2/AVX-512 dispatch on x64 and NEON on ARM64, canonical big-endian output, and zero-`napi_unwrap` 64-byte-aligned streaming states.
- **Memory-safe & battle-tested:** Always-on C-layer argument, bounds, and seed/secret checks throw clean `TypeError` / `RangeError` exceptions instead of crashing. CI tests official xxHash sanity vectors, `worker_threads`, cross-realm `node:vm`, and ASan/UBSan/LSan sanitizers.
- **Audited prebuilds, tiny footprint:** Ships prebuilt Clang binaries for all 8 platforms (ABI-audited via [`scripts/audit-binary.js`](./scripts/audit-binary.js)), a single 3 KB runtime dependency ([`node-gyp-build`](https://github.com/prebuild/node-gyp-build), zero transitive deps), automatic source-build fallback, and npm provenance on every release.
- **Honest, anti-benchmaxxing benchmarks:** Measured across all 4 algorithms × 8 prebuilt platforms × Node 18–26 (39 cells) using deterministic distinct-key corpora and a 32 MB distinct-chunk slab (no single-buffer L1 cache replay), pre-timing digest verification, 7 interleaved rounds with GC barriers, and `⚠` IQR dispersion markers.
- **Drop-in `v2.x` compatibility:** Runs on Node.js `>=16.0.0`, Bun, and Deno with bundled TypeScript declarations ([`index.d.ts`](./index.d.ts)) and 100% backwards compatibility across `v2.x`.

## Benchmarks

<!-- BENCHMARK_RESULTS_START -->
> Compiled consistently with Clang across all 8 prebuilt platforms (Node 24 LTS headline; median of 7 interleaved rounds with GC barriers; `⚠` marks cells with IQR > 8%). Baselines: published `xxhash-addon@2.1.2` and built-in `zlib.crc32`. All inputs use deterministic distinct-key corpora and a 32 MB distinct-chunk streaming slab (no single-buffer L1 replay).

![32 MB Distinct-Chunk Streaming Throughput (Node 24 LTS)](assets/benchmark-streaming.svg)

![Mixed Real-World Keys Latency (Node 24 LTS)](assets/benchmark-latency.svg)

<details>
<summary><strong>Full numeric tables</strong> — all 4 algorithms (XXH32, XXH64, XXH3, XXH128) × 8 platforms (Node 24 LTS)</summary>

### Mixed Real-World Keys Latency — Buffer Output (1,024 distinct keys, avg 46 B, ns/op — lower is better)

| Platform | Compiler | Node | XXH32 | XXH64 | XXH3 | XXH128 | Speedup vs v2.1.2 (32 / 64 / 3 / 128) |
|----------|----------|------|------:|------:|-----:|-------:|-----------------------------------------:|
| Linux x64 (glibc) | Clang 22.1.8 | v24 | 146.7 | 145.9 | 143.0 | 146.8 | 7.39× / 7.18× / 7.44× / 7.21× |
| Linux arm64 (glibc) | Clang 22.1.8 | v24 | 158.6 | 158.8 | 152.9 | 155.8 | 5.36× / 5.36× / 5.59× / 5.49× |
| Linux x64 (musl) | Clang 23.1.6 | v24 | 167.2 | 167.0⚠ | 153.6 | 164.6 | 4.37× / 4.42× / 4.62× / 4.26× |
| Linux arm64 (musl) | Clang 23.1.6 | v24 | 113.1 | 113.3 | 106.2 | 110.6 | 6.22× / 6.23× / 6.50× / 6.34× |
| macOS x64 | Apple Clang 17.0.0 | v24 | 169.8 | 162.1 | 154.6 | 163.5 | 4.92× / 5.14× / 5.34× / 5.02× |
| macOS arm64 | Apple Clang 21.0.0 | v24 | 105.1⚠ | 103.8 | 95.5 | 98.8 | 3.11× / 3.18× / 3.34× / 3.29× |
| Windows x64 | ClangCL 22.1.3 | v24 | 78.1 | 82.9 | 70.7 | 73.5 | 4.42× / 4.21× / 4.74× / 4.54× |
| Windows arm64 | ClangCL 22.1.3 | v24 | 155.6⚠ | 157.4⚠ | 150.2⚠ | 152.5 | 4.83× / 4.76× / 4.90× / 4.89× |

### Mixed Real-World Keys Latency — Integer Output (1,024 distinct keys, avg 46 B, ns/op — lower is better)

| Platform | Compiler | Node | XXH32 (u32) | XXH64 (u64) | XXH3 (u64) | XXH128 (u128) | zlib.crc32 (u32) |
|----------|----------|------|------------:|------------:|-----------:|--------------:|-----------------:|
| Linux x64 (glibc) | Clang 22.1.8 | v24 | 87.8 | 100.0 | 88.5 | 116.5 | 128.2 |
| Linux arm64 (glibc) | Clang 22.1.8 | v24 | 82.3 | 85.6 | 79.7 | 108.5 | 124.8 |
| Linux x64 (musl) | Clang 23.1.6 | v24 | 92.5 | 104.1 | 95.8 | 131.4 | 133.0 |
| Linux arm64 (musl) | Clang 23.1.6 | v24 | 63.5 | 65.8 | 60.2 | 80.4 | 115.2 |
| macOS x64 | Apple Clang 17.0.0 | v24 | 103.3⚠ | 106.8⚠ | 98.9 | 150.8⚠ | 128.5⚠ |
| macOS arm64 | Apple Clang 21.0.0 | v24 | 69.1 | 64.1 | 56.9⚠ | 72.4 | 43.2 |
| Windows x64 | ClangCL 22.1.3 | v24 | 57.4 | 59.1 | 50.7 | 71.3 | 93.7 |
| Windows arm64 | ClangCL 22.1.3 | v24 | 92.1 | 105.6 | 98.8 | 140.1 | 125.5 |

### Distinct-Data Streaming Throughput (32 MB slab, 64 KB × 512 distinct chunks, GB/s — higher is better)

| Platform | Compiler | Node | XXH32 | XXH64 | XXH3 | XXH128 | v2.1.2 (32 / 64 / 3 / 128) | zlib.crc32 |
|----------|----------|------|------:|------:|-----:|-------:|--------------------------------:|-----------:|
| Linux x64 (glibc) | Clang 22.1.8 | v24 | 5.64 | 10.11 | 16.30 | 16.42 | 5.61 / 9.90 / 14.60 / 14.78 | 4.00 |
| Linux arm64 (glibc) | Clang 22.1.8 | v24 | 8.37 | 16.74 | 19.92 | 19.92 | 10.34 / 19.55 / 18.91 / 18.92 | 3.63 |
| Linux x64 (musl) | Clang 23.1.6 | v24 | 5.67 | 10.45 | 18.74 | 19.06 | 2.57 / 10.22 / 18.62 / 18.40 | 3.51 |
| Linux arm64 (musl) | Clang 23.1.6 | v24 | 6.55 | 12.28 | 19.67 | 19.62 | 6.56 / 12.51 / 19.11 / 19.03 | 4.78 |
| macOS x64 | Apple Clang 17.0.0 | v24 | 5.29 | 9.53 | 14.97 | 14.35 | 5.58 / 9.01 / 14.13 / 13.30 | 3.53 |
| macOS arm64 | Apple Clang 21.0.0 | v24 | 5.96 | 11.92 | 28.87 | 29.32⚠ | 3.22 / 11.29 / 26.86 / 27.93 | 19.75⚠ |
| Windows x64 | ClangCL 22.1.3 | v24 | 10.04 | 16.78 | 34.87 | 34.95 | 9.30 / 16.31 / 15.29 / 14.94 | 5.97 |
| Windows arm64 | ClangCL 22.1.3 | v24 | 7.81⚠ | 13.64 | 17.45 | 16.62 | 9.12 / 15.06 / 8.98 / 8.95 | 4.34 |

</details>

*Generated at 2026-12-12T14:21:00.233Z with xxHash v0.8.4*

<!-- BENCHMARK_RESULTS_END -->

<details>
<summary><strong>Benchmark methodology & running locally</strong></summary>

Exhaustive benchmarks run via [`workflow_dispatch`](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml) across all 8 Clang prebuilt platforms × Node.js `18, 20, 22, 24, 26` (`20+` on `win32-arm64` → 39 cells) and publish full per-workload reports (one-shot size sweep `0 B → 16 MB`, streaming `4 KB → 1 MB`, mixed keys, JSON records, multilingual UTF-8, `ConsString`, binary views, lifecycle overhead, and 16 MB async `Readable` streams) as a GitHub Actions Job Summary and downloadable Markdown artifact.

- **No L1 cache replay:** Every timed loop cycles through deterministic PRNG distinct-input rings or a 32 MB distinct-chunk slab.
- **Apples-to-apples & verified:** Competitors (`xxhash-addon@2.1.2` and built-in `zlib.crc32`) are matched by output contract, digest-verified across every timed size/workload before timing, interleaved across 7 round-robin rounds with `--expose-gc` barriers, and audited with a `> 5%` low-variance regression gate.

Run locally:

```bash
node --expose-gc benchmark.js
# Or save structured JSON:
BENCHMARK_OUTPUT=results.json node --expose-gc benchmark.js
```

</details>

## API at a Glance

See [`index.d.ts`](./index.d.ts) for full TypeScript signatures.

| Class | Digest | `hashInt` / `digestInt` | Keyed Facades |
|-------|-------:|-------------------------|---------------|
| `XXHash32` | 4 B | `number` (`uint32`) | `withSeed(seed?)` |
| `XXHash64` | 8 B | `bigint` (`uint64`) | `withSeed(seed?)` |
| `XXHash3` | 8 B | `bigint` (`uint64`) | `withSeed(seed?)`, `withSecret(secret)`, `withSecretAndSeed(secret, seed)` |
| `XXHash128` | 16 B | `bigint` (`uint128`) | `withSeed(seed?)`, `withSecret(secret)`, `withSecretAndSeed(secret, seed)` |

- **Accepted inputs:** `Buffer`, `Uint8Array`, any `TypedArray`, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`, and UTF-8 `string`. `hashStream*` accepts Node `Readable`, Web `ReadableStream`, `AsyncIterable`, or `Iterable`.
- **Every class & bound facade exposes:** `byteLength`, `hash(data)`, `hashInt(data)`, `hashHex(data)`, `hashStream(stream)`, `hashStreamInt(stream)`, `hashStreamHex(stream)`, and `createHasher()`.
- **Every hasher instance exposes:** `byteLength`, `update(data)` (chainable), `digest()`, `digestInt()`, `digestHex()`, `reset()` (chainable), and `clone()`.

## Good to Know

- **Transferring `Buffer` digests to Workers:** For speed, `hash()` and `digest()` allocate from Node's internal `Buffer.allocUnsafe()` slab pool (non-transferable on Node 22+, shared 8 KB pool `ArrayBuffer` on Node 16–20). Copy into a standalone `Uint8Array` to transfer, or send `hashInt()` / `hashHex()` directly:
  ```javascript
  const out = new Uint8Array(XXHash3.hash(input));
  worker.postMessage(out, [out.buffer]);
  ```
- **`items.map(XXHash3.hash)` is safe:** One-shot methods are strictly single-argument (extra arguments from `.map` are ignored). Use `withSeed()` / `withSecret()` / `withSecretAndSeed()` for keyed hashing.
- **Allocation-free hot loops:** `string` inputs are UTF-8 encoded via `Buffer.from(input, 'utf8')`. Pass `Buffer`, `Uint8Array`, `DataView`, or `ArrayBuffer` directly when hashing in tight loops.

## Prebuilt Platforms

Prebuilt Clang binaries are bundled — no C compiler required on supported targets:

| Platform | Architectures & Toolchain |
|----------|---------------------------|
| Linux (glibc `>= 2.28`) | `x64`, `arm64` (Clang + LLD) |
| Linux (musl / Alpine) | `x64`, `arm64` (Clang + LLD) |
| macOS | `x64` (`>= 10.15`), `arm64` (`>= 11.0`) (Apple Clang) |
| Windows | `x64`, `arm64` (ClangCL + static CRT) |

Other platforms automatically fall back to building from source via `node-gyp` (requires a C99 compiler and Python 3). TypeScript users should install `@types/node` matching their Node.js major version.

Building from source, ASan/UBSan/LSan sanitizer testing, upgrading `xxHash`, and release procedures are documented in [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

BSD-2-Clause ([LICENSE](./LICENSE)). Bundled `xxHash` is BSD-2-Clause (`xxHash/LICENSE`).
