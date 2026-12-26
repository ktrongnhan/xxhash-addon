# xxhash-addon

Blazingly fast, audited native xxHash (`XXH32`, `XXH64`, `XXH3`, `XXH128`) for Node.js, Bun, and Deno.

[![npm](https://img.shields.io/npm/v/xxhash-addon)](https://www.npmjs.com/package/xxhash-addon)
[![license](https://img.shields.io/npm/l/xxhash-addon)](./LICENSE)
[![CI](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/ci.yml)
[![Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml/badge.svg)](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml)

## Quick Start
Zero-script, no-compilation installation with audited prebuilt binaries for Linux (`glibc >= 2.28` and `musl`/Alpine), macOS, and Windows on `x64` and `arm64`.
Works out of the box with `npm`, `pnpm` (v10–v12+), `Yarn` (Classic & Berry PnP/`node-modules`), `Bun`, and `Deno` — need another platform? [Open an issue](https://github.com/ktrongnhan/xxhash-addon/issues).

```bash
npm install xxhash-addon
```

```javascript
import { XXHash3, XXHash128 } from 'xxhash-addon';

const key = Buffer.from('user:9f8b2a1c-4d3e-4a7b-8c1d-2e5f6a7b8c9d');

// One-shot hashing — Buffer, TypedArray, DataView, ArrayBuffer, SharedArrayBuffer, or UTF-8 string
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
- **Memory-safe & battle-tested:** Always-on C-layer argument, bounds, and seed/secret checks throw clean `TypeError` / `RangeError` exceptions instead of crashing. CI verifies official xxHash sanity vectors, differential testing against a standalone scalar C oracle and upstream `xxhsum` CLI, `worker_threads`, cross-realm `node:vm`, and ASan/UBSan/LSan sanitizers.
- **Audited prebuilds, zero install scripts:** Ships prebuilt Clang binaries for all 8 platforms (ABI-audited via [`scripts/audit-binary.js`](https://github.com/ktrongnhan/xxhash-addon/blob/master/scripts/audit-binary.js)), a single 3 KB runtime dependency ([`node-gyp-build`](https://github.com/prebuild/node-gyp-build), zero transitive deps), zero lifecycle scripts (works seamlessly with `pnpm` v10–v12+, `npm`, `Yarn` PnP, `Bun`, and `Deno`), and npm provenance on every release.
- **Honest, anti-benchmaxxing benchmarks:** Measured across all 4 algorithms × 8 prebuilt platforms × Node 18–26 (39 cells) using deterministic distinct-key corpora and a 32 MB distinct-chunk slab (no single-buffer L1 cache replay), pre-timing digest verification, 7 interleaved rounds with GC barriers, and `⚠` IQR dispersion markers.
- **Drop-in `v2.x` API compatibility:** Runs on supported prebuilt platforms with Node.js `>=16.0.0`, Bun, and Deno, with bundled TypeScript declarations ([`index.d.ts`](./index.d.ts)) and backwards-compatible `v2.x` APIs.

## Benchmarks

<!-- BENCHMARK_RESULTS_START -->
> Compiled consistently with Clang across all 8 prebuilt platforms (Node 24 LTS headline; median of 7 interleaved rounds with GC barriers; `⚠` marks cells with IQR > 8%). Baselines: published `xxhash-addon@2.2.0` and built-in `zlib.crc32`. All inputs use deterministic distinct-key corpora and a 32 MB distinct-chunk streaming slab (no single-buffer L1 replay).

![32 MB Distinct-Chunk Streaming Throughput (Node 24 LTS)](https://raw.githubusercontent.com/ktrongnhan/xxhash-addon/master/assets/benchmark-streaming.svg)

![Mixed Real-World Keys Latency (Node 24 LTS)](https://raw.githubusercontent.com/ktrongnhan/xxhash-addon/master/assets/benchmark-latency.svg)

*Generated at 2026-12-26T06:32:59.532Z with xxHash v0.8.4 · Full 39-cell reports (all 4 algorithms × 8 platforms × Node 18–26) are published in [GitHub Actions Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml).*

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

## Contribution

Building from source, ASan/UBSan/LSan sanitizer testing, upgrading `xxHash`, and release procedures are documented in [CONTRIBUTING.md](https://github.com/ktrongnhan/xxhash-addon/blob/master/CONTRIBUTING.md).

## License

BSD-2-Clause ([LICENSE](./LICENSE)). Bundled `xxHash` is BSD-2-Clause (`xxHash/LICENSE`).
