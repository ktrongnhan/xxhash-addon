'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const script = path.join(__dirname, 'verify-release.js');
function fixture(t, pkgName = 'xxhash-addon') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-verify-release-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = { name: pkgName, version: '3.0.0' };
  const tarball = Buffer.from(`inspected release tarball for ${pkgName}`);
  const tgzName = `${pkgName.replace(/^@/, '').replace(/\//g, '-')}-3.0.0.tgz`;
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  fs.writeFileSync(path.join(dir, tgzName), tarball);
  const published = { dist: {
    integrity: 'sha512-' + crypto.createHash('sha512').update(tarball).digest('base64'),
    attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } }
  } };
  const expectedUrl = `https://registry.npmjs.org/${encodeURIComponent(pkgName)}/3.0.0`;
  fs.writeFileSync(path.join(dir, 'registry.cjs'), `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const statuses = JSON.parse(process.env.TEST_STATUSES);
global.fetch = async url => {
  assert.equal(url, ${JSON.stringify(expectedUrl)});
  fs.appendFileSync('requests', 'fetch\\n');
  const status = statuses.shift() ?? 404;
  return new Response(status === 200 ? process.env.TEST_PUBLISHED : null, { status });
};
require('node:timers/promises').setTimeout = async delay => {
  assert.equal(delay, 10000);
  fs.appendFileSync('waits', 'wait\\n');
};
`);
  return { dir, published };
}
function run(f, statuses, extraArgs = []) {
  const result = spawnSync(process.execPath, ['--require', path.join(f.dir, 'registry.cjs'), script, ...extraArgs], {
    cwd: f.dir,
    env: { ...process.env, TEST_STATUSES: JSON.stringify(statuses), TEST_PUBLISHED: JSON.stringify(f.published) },
    encoding: 'utf8'
  });
  const count = file => fs.existsSync(path.join(f.dir, file)) ? fs.readFileSync(path.join(f.dir, file), 'utf8').trim().split('\n').length : 0;
  return { ...result, requests: count('requests'), waits: count('waits') };
}

for (const statuses of [[200], [404, 404, 200]]) {
  test(`verifies a release after registry responses ${statuses}`, t => {
    const result = run(fixture(t), statuses);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests, statuses.length);
    assert.equal(result.waits, statuses.length - 1);
    assert.match(result.stdout, /Verified xxhash-addon@3\.0\.0: tarball integrity and provenance/);
  });
}

test('verifies a scoped platform package tarball', t => {
  const f = fixture(t, '@xxhash-addon/linux-x64-gnu');
  const result = run(f, [200], [f.dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified @xxhash-addon\/linux-x64-gnu@3\.0\.0: tarball integrity and provenance/);
});

test('stops after 30 waits when the version remains unavailable', t => {
  const result = run(fixture(t), [404]);
  assert.notEqual(result.status, 0);
  assert.equal(result.requests, 31);
  assert.equal(result.waits, 30);
  assert.match(result.stderr, /must be readable from npm/);
});

test('fails immediately on a registry error other than 404', t => {
  const result = run(fixture(t), [403, 200]);
  assert.notEqual(result.status, 0);
  assert.equal(result.requests, 1);
  assert.equal(result.waits, 0);
  assert.match(result.stderr, /must be readable from npm/);
});

for (const invalid of ['integrity', 'attestations']) {
  test(`fails immediately when ${invalid} does not match`, t => {
    const f = fixture(t);
    delete f.published.dist[invalid];
    const result = run(f, [200, 200]);
    assert.notEqual(result.status, 0);
    assert.equal(result.requests, 1);
    assert.equal(result.waits, 0);
    assert.match(result.stderr, invalid === 'integrity' ? /must match the inspected package/ : /provenance .* must be present/);
  });
}
