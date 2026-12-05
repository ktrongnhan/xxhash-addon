'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { setTimeout } = require('node:timers/promises');

function tarballFilename(name, version) {
  return `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`;
}

function registryUrl(name, version) {
  return `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`;
}

function computeIntegrity(tarballPath) {
  const tarball = fs.readFileSync(tarballPath);
  return 'sha512-' + crypto.createHash('sha512').update(tarball).digest('base64');
}

function verifyMetadata(published, name, version, expectedIntegrity) {
  assert.equal(
    published.dist?.integrity,
    expectedIntegrity,
    `npm tarball for ${name}@${version} must match the inspected package`
  );
  assert.equal(
    published.dist?.attestations?.provenance?.predicateType,
    'https://slsa.dev/provenance/v1',
    `npm provenance for ${name}@${version} must be present`
  );
}

async function waitAndVerify(name, version, expectedIntegrity, { delayMs = 10000, maxAttempts = 30 } = {}) {
  let response;
  // npm can acknowledge a publish before the version becomes readable.
  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    response = await fetch(registryUrl(name, version), { signal: AbortSignal.timeout(30000) });
    if (response.status !== 404 || attempt === maxAttempts) break;
    await response.body?.cancel();
    console.log(`Waiting for ${name}@${version} to become available on npm; retrying in ${delayMs / 1000} seconds (${attempt + 1}/${maxAttempts}).`);
    await setTimeout(delayMs);
  }
  assert.equal(response.status, 200, `Published version ${name}@${version} must be readable from npm`);
  const published = await response.json();
  verifyMetadata(published, name, version, expectedIntegrity);
  console.log(`Verified ${name}@${version}: tarball integrity and provenance.`);
}

async function verifyPackage(pkgDir, options) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const integrity = computeIntegrity(path.join(pkgDir, tarballFilename(name, version)));
  await waitAndVerify(name, version, integrity, options);
}

if (require.main === module) {
  const dirs = process.argv.slice(2);
  const targets = dirs.length > 0 ? dirs : ['.'];

  (async () => {
    for (const dir of targets) {
      await verifyPackage(dir);
    }
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  tarballFilename,
  registryUrl,
  computeIntegrity,
  verifyMetadata,
  waitAndVerify,
  verifyPackage,
};
