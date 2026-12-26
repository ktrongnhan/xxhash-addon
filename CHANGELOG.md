## Unreleased
### Performance
- Eliminate per-call `Buffer.from(input, 'utf8')` heap allocations on all one-shot and streaming UTF-8 string paths via a single fixed `32 KiB` per-isolate reusable scratch buffer (streaming longer strings in surrogate-safe chunks with zero allocation at any string length), written through conformance-verified `Buffer.prototype.utf8Write` (inheriting Node 26 `simdutf` acceleration for both Latin-1 and UTF-16) or `TextEncoder.encodeInto` (Bun/Deno) and passed directly to native code without `subarray()` allocations or changes to binary hot paths.

## v2.2.0
### Performance
- Rewrite native layer in pure C99 targeting Node-API v8 (`NAPI_VERSION=8`) with `XXH_INLINE_ALL`, `-O3 -flto -fvisibility=hidden`, and hybrid inline (`<= 240 B`) + x86 AVX2/AVX-512 runtime dispatch (`> 240 B`).
- Eliminate `napi_wrap` / `napi_unwrap` / native finalizers on streaming hashers by storing states in private `#state` `ArrayBuffer`s (64-byte aligned for `XXH3_state_t`).
- Eliminate `napi_create_buffer` per-call overhead (~250 ns) via Node's `Buffer.allocUnsafe()` slab pool for `hash()` / `digest()`, plus `hashInt()` / `hashHex()` / `digestInt()` / `digestHex()`.
- Add register-staged `XXH32`/`XXH64` streaming updates and standard UTF-8 string encoding (`Buffer.from(input, 'utf8')`) feeding the zero-copy binary native path.
- Add fast direct `'data'` listener path for Node.js `Readable` streams in `hashStream*()`.
- Standardize all 8 release prebuilds and CI benchmarks on Clang (`manylinux_2_28` Clang+LLD, Alpine musl Clang+LLD, macOS Apple Clang, Windows ClangCL) while upgrading MSVC fallback to `/Ob3 /GL /LTCG /MT /Brepro`.

### Features
- Add `hashInt`, `hashHex`, `hashStream`, `hashStreamInt`, `hashStreamHex`, `createHasher`, `byteLength`, and `withSeed` to `XXHash32`, `XXHash64`, `XXHash3`, and `XXHash128`.
- Add `withSecret` and `withSecretAndSeed` to `XXHash3` and `XXHash128` (with lazy 192-byte secret derivation on `withSeed` for inputs `> 240` bytes).
- Add `digestInt`, `digestHex`, `clone`, `byteLength`, and chainable `update` / `reset` to all streaming hashers.
- Accept `Buffer`, `TypedArray`, `DataView`, `ArrayBuffer`, `SharedArrayBuffer`, and UTF-8 `string` inputs across all one-shot and streaming APIs, and `number` / `bigint` / binary / omitted seeds in constructors.

### Compatibility Notes
- Require Node.js `>=16.0.0` (raised from `>=8.6.0`).
- Ship prebuilds-only npm tarballs with zero lifecycle scripts (removing `install.js`, `binding.gyp`, and C sources from published tarballs) and `"preferUnplugged": true` for Yarn Berry PnP, eliminating blocked-script errors/warnings across `pnpm` v10–v12+, `npm`, `Yarn`, `Bun`, and `Deno` (platforms outside the 8 prebuilt targets now throw an actionable error with a link to request support instead of attempting source compilation).
- `hash()` and `digest()` now allocate from Node's `Buffer.allocUnsafe()` slab pool (non-transferable on Node 22+; copy via `new Uint8Array(buf)` if transferring to a worker).

### Fixes & Security
- Always-on runtime argument, bounds, and seed/secret validation (eliminating undefined behavior / crashes on invalid inputs and fixing constructor error-path memory leaks).
- Encapsulate internal hasher state in ES2022 `#private` fields and make secret buffers immutable private copies.
- Thread-safe eager x86 SIMD dispatch initialization on Windows (`InitOnceExecuteOnce`) and POSIX.
- Upgrade Linux glibc prebuilds to `manylinux_2_28` (x64 & arm64, Clang+LLD) and enforce automated binary audits (`scripts/audit-binary.js`) across Linux glibc/musl, macOS, and Windows.
- Make `@types/node` genuinely optional in `index.d.ts` (resolving digests to `Buffer` when `@types/node` is active and `Uint8Array` otherwise) and prevent `StreamInput` from accepting plain `string` values at compile time.
- Fix Windows MSVC builds in paths containing spaces by stripping Node's unquoted `-fprofile-use=$(SolutionDir)node.profdata` flag and fixing `EnableIntrinsicFunctions` in `binding.gyp`.
- Include `/xxHash/LICENSE` in published npm tarballs.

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
