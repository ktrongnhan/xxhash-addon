## Unreleased
### Breaking Changes
- Complete API-first v3 redesign replacing `XXHash32` / `XXHash64` / `XXHash3` / `XXHash128` classes with frozen algorithm namespaces `xxh32`, `xxh64`, `xxh3`, and `xxh128` (`docs/v3-api.md`).
- Require Node.js `>=20.0.0`.
- Replace `node-gyp-build` and the `install` lifecycle script with zero-script, platform-scoped `@xxhash-addon/*` `optionalDependencies` and a minimal JS/TypeScript tarball.

### Features
- Monomorphic one-shot methods on every `HashFunction`: `hash()` (`number`/`bigint`), `hashHex()` (lowercase canonical big-endian hex), `hashBytes()` (`Buffer`), and zero-allocation `hashInto(input, out, offset?)` (fail-fast output validation, overlap-safe for `hashInto(buf, buf)`).
- Bind-once `withSeed()`, strictly 1-arg `withSecret(secret)`, and explicit 2-arg `withSecretAndSeed(secret, seed)` factories returning frozen `HashFunction` instances with identical unbound methods (safe for callbacks and `Array.prototype.map`).
- Accept `Buffer`, `Uint8Array`, any `ArrayBufferView` (including `Float16Array`), `ArrayBuffer`, `SharedArrayBuffer`, and UTF-8 `string` inputs directly.
- Lightweight reusable streaming `Hasher` (`createHasher()`) with chainable `update()`, non-destructive `digest()`/`digestHex()`/`digestBytes()`/`digestInto()`, `reset()`, and `clone()`.
- Async stream helpers `hashStream()`, `hashStreamHex()`, and `hashStreamBytes()` supporting Node.js `Readable`, Web `ReadableStream`, and sync/async iterables (rejecting plain strings with `TypeError`).
- Dual CommonJS and ES module exports with bundled `.d.ts` and `.d.mts` TypeScript declarations, static bundler-friendly platform loader, and `worker_threads` support.

### Performance
- Dual-engine native architecture: **V8 Fast API (`v8::CFunction`)** binaries for Node.js 20/22/24 (`addon-v8-{115,127,137}.node`) paired with an optimized **pure-C99 Node-API v8** universal fallback (`addon-napi.node`, selectable via `XXHASH_FORCE_NAPI=1`), consistently beating `zlib.crc32` across all payload sizes (`0 B`–`16 MB`).
- Zero-copy flat ASCII string hashing via `v8::FastOneByteString` + NEON/SSE2/SWAR ASCII detection, plus `WriteOneByteV2` fast path for `ConsString`/`SlicedString`/`hashHex`.
- Hybrid inline (`<= 240 B`) + runtime x86 SIMD dispatch (`SSE2`/`AVX2`/`AVX-512` for `> 240 B`) with thread-safe eager initialization (`InitOnceExecuteOnce`/`pthread_once`), pre-derived 192-byte secrets in `withSeed()`, single monomorphic `Hasher` class, C-pinned 8 KiB output pool for `hashBytes`/`digestBytes`, stack-staged `XXH32_update` and `XXH64_update` accumulators, and `ClangCL` Windows release builds for LLVM SIMD codegen.

## v2.1.2
### Fixes
- Expose all four hash classes as named imports in Node.js ES modules.
- Resolve TypeScript `Buffer` declarations when a consumer sets `types: []` and provides `@types/node`.

## v2.1.1
### Dependencies
- Upgrade `xxHash` to `v0.8.4`
### CI
- Prepare package versions and changelog automatically in the release workflow, then publish with provenance from the merged release commit
- Keep Node.js 20 Windows builds on Visual Studio 2022, supported by its bundled node-gyp
- Suppress the Node.js 24.22.3 OpenSSL startup leak in existing LeakSanitizer checks

## v2.1.0
### Features
- Ship prebuilt binaries for 8 platform/arch/libc targets -- `npm install` no longer requires a C compiler on supported platforms (Linux glibc+musl x64/arm64, macOS x64/arm64, Windows x64/arm64)
- Automatic fallback to source compilation on unsupported platforms
### Dependencies
- Add `node-gyp-build` as sole runtime dependency for prebuilt binary loading (3 KB, zero transitive dependencies)
- Remove `jest` dependency; use plain `assert`-based tests
- Upgrade `xxHash` to `v0.8.3`
### Performance
- Enable `XXH3_STREAM_USE_STACK` for ~2x faster XXH3 and XXH128 streaming throughput on Apple Silicon with clang
- Remove `XXH_INLINE_ALL`; compile `xxhash.c` as a separate translation unit (aligning with xxhsum Release build)
- Enable runtime x86 SIMD dispatch (AVX2/AVX512) via `xxh_x86dispatch.c` on x86/x64
### CI
- Add `workflow_dispatch` release workflow: validates, builds prebuilt binaries on 8 targets, verifies, tags, and publishes to npm with provenance attestation
- Bump `actions/checkout` and `actions/setup-node` to v4
- Drop AppVeyor; GitHub Actions covers Windows builds
- Remove deprecated `windows-2016` runner
- Streamline CI matrix: build+test on Node.js 20 and 24 across Linux/macOS/Windows
- Sanitizer job now tests the release-optimized binary (`-O3` + `XXH3_STREAM_USE_STACK`) instead of an unoptimized `-O0` build; Clang-only; ASan+UBSan+LSan on Linux, ASan+UBSan on macOS (Apple Clang does not support LSan)
- Add dedicated benchmark workflow (`benchmark.yml`) on 7 platform/compiler combos (Linux x86_64/ARM64 GCC+Clang, macOS ARM64 Clang, Windows x86_64/ARM64 MSVC), runs on push to `master` only
- Benchmark results published as GitHub Actions Job Summary
- Auto-update benchmark results table in README on push to `master`
### Improvements
- Rewrite benchmarks: multi-size sweep (1 KB–16 MB) for both streaming and one-shot APIs, auto-tuned iterations targeting ~1 s per measurement, comparison with `crypto.hash()` and `crypto.createHash()` at every buffer size
- Add sanitizer guard to `benchmark.js` (exits with error when `DEBUG=1` to prevent meaningless results under ASan/UBSan)
- Headline table now reports streaming throughput at 64 KB chunks (the `fs.createReadStream` default)
- Detailed per-size sweep tables included in GitHub Actions Job Summary
- Rewrite `benchmark.js`: warmup iterations, 5 measured runs, median/min/max statistics, GB/s throughput, machine-readable JSON output
- Add `benchmark-summary.js` to consolidate CI benchmark results into a Markdown table

## v2.0.3
### Fixes
- README to ref the correct version of xxHash

## v2.0.2
### Dependencies
- Upgrading `xxhash` to `v0.8.2`
### Fixes
- Auto-discover Release and Debug builds (#31)

## v2.0.1
### Fixes
- Move jest to devDependencies (#30)

## v2.0.0
### Breaking changes
- API change https://github.com/ktrongnhan/xxhash-addon#api-reference
- One-shot hash functions are now static.
- Much better performance.

## v1.5.0
### Dependencies
- Upgrading `xxhash` to `v0.8.1`
### Features
- Support for TypeScript - https://github.com/ktrongnhan/xxhash-addon/pull/14


## v1.4.0
### Dependencies
- Upgrading `xxhash` to `v0.8.0`


## v1.3.0
### Dependencies
- Upgrading `xxhash` to `v0.7.3`


## v1.2.0
### Features
- Adding support for `XXHash128()`


## v1.1.0
### Features
- Adding shorthands for constructing 0-seeded hashers: `XXHash32()`, `XXHash64()`, `XXHash3()`
