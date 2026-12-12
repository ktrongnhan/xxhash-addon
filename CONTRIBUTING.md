# Contributing to `xxhash-addon`

## Local Development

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

To verify release preparation, binary audit, and benchmark summary scripts locally (Node.js 20+, no extra dependencies required):

```bash
node --test scripts/*.test.js
```

## Sanitizer Testing (ASan + UBSan + LSan)

```bash
npm run debug:build

# macOS:
DYLD_INSERT_LIBRARIES=$(clang -print-file-name=libclang_rt.asan_osx_dynamic.dylib) \
  node --expose-gc xxhash-addon.test.js

# Linux:
LD_PRELOAD=$(clang -print-file-name=libasan.so) \
  ASAN_OPTIONS=detect_leaks=1 \
  LSAN_OPTIONS=suppressions=suppr.lsan \
  node --expose-gc xxhash-addon.test.js
```

## Upgrading Bundled `xxHash`

```bash
git submodule update --remote
git status
git add xxHash
git commit -m "Bump xxHash to <version>"
```

## Releasing (Maintainers)

Keep release notes under `## Unreleased` in [CHANGELOG.md](./CHANGELOG.md). To cut a release, open [Actions → Release](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/release.yml), select `master`, and enter a new stable version such as `2.2.0` (without a `v` prefix).

- **Dry run checked:** previews the version and changelog diff, builds, audits, and tests the package without pushing commits, creating PRs or tags, or publishing to npm.
- **Dry run unchecked:** updates `package.json` / `package-lock.json` and moves the `Unreleased` notes under the new version. The workflow opens and merges a release metadata PR, then triggers a second Release run from the merged commit so npm provenance identifies the exact release source. It builds, audits, and tests all 8 Clang prebuild targets (`manylinux_2_28` glibc Clang x64/arm64, Alpine musl Clang x64/arm64, macOS Apple Clang x64/arm64, Windows ClangCL x64/arm64), publishes the inspected tarball with provenance, creates the Git tag and GitHub Release from the changelog notes, and verifies npm tarball integrity and provenance metadata.
