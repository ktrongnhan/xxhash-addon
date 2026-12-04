'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { setTimeout } = require('node:timers/promises');

function tarballFilename(name, version) {
  return `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`;
}

async function verifyPackage(pkgDir) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const tarball = fs.readFileSync(path.join(pkgDir, tarballFilename(name, version)));
  const integrity = 'sha512-' + crypto.createHash('sha512').update(tarball).digest('base64');

  let response;
  // npm can acknowledge a publish before the version becomes readable.
  for (let attempt = 0; attempt <= 30; attempt++) {
    response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`, { signal: AbortSignal.timeout(30000) });
    if (response.status !== 404 || attempt === 30) break;
    await response.body?.cancel();
    console.log(`Waiting for ${name}@${version} to become available on npm; retrying in 10 seconds (${attempt + 1}/30).`);
    await setTimeout(10000);
  }
  assert.equal(response.status, 200, `Published version ${name}@${version} must be readable from npm`);
  const published = await response.json();
  assert.equal(published.dist.integrity, integrity, `npm tarball for ${name}@${version} must match the inspected package`);
  assert.equal(published.dist.attestations?.provenance?.predicateType, 'https://slsa.dev/provenance/v1', `npm provenance for ${name}@${version} must be present`);
  console.log(`Verified ${name}@${version}: tarball integrity and provenance.`);
}

const dirs = process.argv.slice(2);
const targets = dirs.length > 0 ? dirs : ['.'];

(async () => {
  for (const dir of targets) {
    await verifyPackage(dir);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
