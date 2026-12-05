'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { publishOrResumePackage, tarballFilename } = require('./publish-release.js');

function makePkgFixture(t, name, version = '3.0.0', content = `tgz:${name}`) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-publish-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const buf = Buffer.from(content);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }));
  fs.writeFileSync(path.join(dir, tarballFilename(name, version)), buf);
  const integrity = 'sha512-' + crypto.createHash('sha512').update(buf).digest('base64');
  const metadata = {
    dist: {
      integrity,
      attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } },
    },
  };
  return { dir, integrity, metadata };
}

test('resumes safely by skipping already-published packages with matching integrity and provenance', async (t) => {
  const f1 = makePkgFixture(t, '@xxhash-addon/linux-x64-gnu');
  const f2 = makePkgFixture(t, '@xxhash-addon/darwin-arm64');
  const fMain = makePkgFixture(t, 'xxhash-addon');

  const publishedSet = new Map([
    ['@xxhash-addon/linux-x64-gnu', f1.metadata],
  ]);
  const publishCalls = [];

  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async (url) => {
    for (const [name, meta] of publishedSet.entries()) {
      if (url === `https://registry.npmjs.org/${encodeURIComponent(name)}/3.0.0`) {
        return new Response(JSON.stringify(meta), { status: 200 });
      }
    }
    return new Response(null, { status: 404 });
  };

  const mockPublish = (tgz, name) => {
    publishCalls.push(name);
    if (name === '@xxhash-addon/darwin-arm64') publishedSet.set(name, f2.metadata);
    if (name === 'xxhash-addon') publishedSet.set(name, fMain.metadata);
  };

  assert.equal(await publishOrResumePackage(f1.dir, mockPublish, { delayMs: 0 }), 'skipped');
  assert.equal(await publishOrResumePackage(f2.dir, mockPublish, { delayMs: 0 }), 'published');
  assert.equal(await publishOrResumePackage(fMain.dir, mockPublish, { delayMs: 0 }), 'published');
  assert.deepEqual(publishCalls, ['@xxhash-addon/darwin-arm64', 'xxhash-addon']);
});

test('retries 404 responses after publishing until the registry serves the new version', async (t) => {
  const f = makePkgFixture(t, '@xxhash-addon/linux-x64-gnu');
  const statuses = [404, 404, 404, 200];
  let fetchCount = 0;
  let published = false;

  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async () => {
    const status = statuses[fetchCount++] ?? 200;
    if (status === 200) {
      return new Response(JSON.stringify(f.metadata), { status: 200 });
    }
    return new Response(null, { status });
  };

  const result = await publishOrResumePackage(
    f.dir,
    () => { published = true; },
    { delayMs: 1, maxAttempts: 5 }
  );
  assert.equal(result, 'published');
  assert.equal(published, true);
  assert.equal(fetchCount, 4);
});

test('fails loudly if registry pre-check returns a non-404 error', async (t) => {
  const f = makePkgFixture(t, '@xxhash-addon/linux-x64-gnu');
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async () => new Response(null, { status: 503 });

  await assert.rejects(
    () => publishOrResumePackage(f.dir, () => { throw new Error('should not publish'); }),
    /Registry pre-check failed.*HTTP 503/
  );
});

test('fails loudly if an already-published package has mismatched integrity', async (t) => {
  const f = makePkgFixture(t, '@xxhash-addon/linux-x64-gnu');
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async () => new Response(JSON.stringify({
    dist: {
      integrity: 'sha512-tampered',
      attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } },
    },
  }), { status: 200 });

  await assert.rejects(
    () => publishOrResumePackage(f.dir, () => { throw new Error('should not publish'); }),
    /must match the inspected package/
  );
});

test('fails loudly if an already-published package is missing SLSA provenance', async (t) => {
  const f = makePkgFixture(t, '@xxhash-addon/linux-x64-gnu');
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async () => new Response(JSON.stringify({
    dist: {
      integrity: f.integrity,
      attestations: {},
    },
  }), { status: 200 });

  await assert.rejects(
    () => publishOrResumePackage(f.dir, () => { throw new Error('should not publish'); }),
    /npm provenance.*must be present/
  );
});

test('fails if published package never becomes readable before maxAttempts', async (t) => {
  const f = makePkgFixture(t, '@xxhash-addon/linux-x64-gnu');
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  global.fetch = async () => new Response(null, { status: 404 });

  await assert.rejects(
    () => publishOrResumePackage(f.dir, () => {}, { delayMs: 1, maxAttempts: 2 }),
    /must be readable from npm/
  );
});
