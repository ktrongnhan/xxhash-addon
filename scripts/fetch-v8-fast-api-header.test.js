'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  HEADER_FILENAME,
  normalizeVersion,
  defaultHeaderUrl,
  validateHeaderContent,
  fetchV8FastApiHeader,
} = require('./fetch-v8-fast-api-header.js');

const VALID_HEADER = [
  '#ifndef INCLUDE_V8_FAST_API_CALLS_H_',
  '#define INCLUDE_V8_FAST_API_CALLS_H_',
  'namespace v8 {',
  'class V8_EXPORT CFunction {',
  ' public:',
  '  CFunction() = default;',
  '  const void* GetAddress() const { return address_; }',
  ' private:',
  '  const void* address_ = nullptr;',
  '};',
  '}  // namespace v8',
  '#endif  // INCLUDE_V8_FAST_API_CALLS_H_',
  '// padding '.repeat(20),
].join('\n');

function mkTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-v8-hdr-test-'));
}

test('normalizeVersion accepts v-prefixed and bare semver, rejects invalid', () => {
  assert.equal(normalizeVersion('24.13.1'), 'v24.13.1');
  assert.equal(normalizeVersion('v20.19.0'), 'v20.19.0');
  assert.equal(normalizeVersion('v22.14.0-rc.1'), 'v22.14.0-rc.1');
  assert.throws(() => normalizeVersion('../evil'), /Invalid Node\.js version/);
  assert.throws(() => normalizeVersion('not-a-version'), /Invalid Node\.js version/);
});

test('defaultHeaderUrl targets exact nodejs/node tag', () => {
  assert.equal(
    defaultHeaderUrl('24.13.1'),
    'https://raw.githubusercontent.com/nodejs/node/v24.13.1/deps/v8/include/v8-fast-api-calls.h'
  );
});

test('validateHeaderContent accepts real guard + CFunction and rejects malformed', () => {
  assert.doesNotThrow(() => validateHeaderContent(VALID_HEADER, 'test'));
  assert.throws(() => validateHeaderContent('tiny', 'test'), /too short/);
  assert.throws(
    () => validateHeaderContent('<html>404 Not Found</html>'.repeat(20), 'test'),
    /INCLUDE_V8_FAST_API_CALLS_H_/
  );
  assert.throws(
    () => validateHeaderContent(`#define INCLUDE_V8_FAST_API_CALLS_H_\n${'x'.repeat(300)}`, 'test'),
    /class CFunction/
  );
});

test('fetchV8FastApiHeader downloads, caches, and avoids network on cache hit', async () => {
  const dir = mkTmpDir();
  try {
    let calls = 0;
    const fakeFetch = async (url) => {
      calls++;
      assert.match(url, /\/v24\.13\.1\/deps\/v8\/include\/v8-fast-api-calls\.h$/);
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => VALID_HEADER,
      };
    };

    const first = await fetchV8FastApiHeader({
      version: 'v24.13.1',
      outDir: dir,
      localPath: '',
      fetchImpl: fakeFetch,
      retries: 0,
    });
    assert.equal(first.source, 'downloaded');
    assert.equal(calls, 1);
    assert.equal(fs.readFileSync(path.join(dir, HEADER_FILENAME), 'utf8'), VALID_HEADER);

    const second = await fetchV8FastApiHeader({
      version: 'v24.13.1',
      outDir: dir,
      localPath: '',
      fetchImpl: async () => {
        throw new Error('must not hit network on valid cache');
      },
      retries: 0,
    });
    assert.equal(second.source, 'cache');
    assert.equal(second.destPath, first.destPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchV8FastApiHeader supports offline localPath override without network', async () => {
  const dir = mkTmpDir();
  try {
    const localSrc = path.join(dir, 'local-src.h');
    const outDir = path.join(dir, 'out');
    fs.writeFileSync(localSrc, VALID_HEADER, 'utf8');

    const res = await fetchV8FastApiHeader({
      version: 'v22.14.0',
      outDir,
      localPath: localSrc,
      fetchImpl: async () => {
        throw new Error('must not hit network with localPath');
      },
    });
    assert.equal(res.source, 'override');
    assert.equal(fs.readFileSync(res.destPath, 'utf8'), VALID_HEADER);

    const res2 = await fetchV8FastApiHeader({
      version: 'v22.14.0',
      outDir,
      localPath: localSrc,
    });
    assert.equal(res2.source, 'override-cached');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchV8FastApiHeader rejects HTTP error and malformed download without writing partial file', async () => {
  const dir = mkTmpDir();
  try {
    await assert.rejects(
      () =>
        fetchV8FastApiHeader({
          version: 'v24.13.1',
          outDir: dir,
          localPath: '',
          retries: 0,
          fetchImpl: async () => ({ ok: false, status: 404, statusText: 'Not Found', text: async () => '' }),
        }),
      /HTTP 404/
    );
    assert.equal(fs.existsSync(path.join(dir, HEADER_FILENAME)), false);

    await assert.rejects(
      () =>
        fetchV8FastApiHeader({
          version: 'v24.13.1',
          outDir: dir,
          localPath: '',
          retries: 0,
          fetchImpl: async () => ({
            ok: true,
            status: 200,
            statusText: 'OK',
            text: async () => 'corrupted payload '.repeat(30),
          }),
        }),
      /INCLUDE_V8_FAST_API_CALLS_H_/
    );
    assert.equal(fs.existsSync(path.join(dir, HEADER_FILENAME)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
