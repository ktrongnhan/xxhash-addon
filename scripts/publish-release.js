'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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

async function waitAndVerify(name, version, expectedIntegrity) {
  let response;
  for (let attempt = 0; attempt <= 30; attempt++) {
    response = await fetch(registryUrl(name, version), { signal: AbortSignal.timeout(30000) });
    if (response.status !== 404 || attempt === 30) break;
    await response.body?.cancel();
    console.log(`Waiting for ${name}@${version} to become available on npm; retrying in 10 seconds (${attempt + 1}/30).`);
    await setTimeout(10000);
  }
  assert.equal(response.status, 200, `Published version ${name}@${version} must be readable from npm`);
  const published = await response.json();
  verifyMetadata(published, name, version, expectedIntegrity);
  console.log(`Verified ${name}@${version}: tarball integrity and provenance.`);
}

async function publishOrResumePackage(pkgDir, publishFn) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const tgzPath = path.join(pkgDir, tarballFilename(name, version));
  const integrity = computeIntegrity(tgzPath);

  // Check if this package version was already published in a prior interrupted run.
  const existing = await fetch(registryUrl(name, version), { signal: AbortSignal.timeout(30000) });
  if (existing.status === 200) {
    const published = await existing.json();
    verifyMetadata(published, name, version, integrity);
    console.log(`Skipping ${name}@${version}: already published on npm with matching integrity and provenance.`);
    return 'skipped';
  }
  if (existing.status !== 404) {
    await existing.body?.cancel();
    throw new Error(`Registry pre-check failed for ${name}@${version}: HTTP ${existing.status}`);
  }
  await existing.body?.cancel();

  publishFn(tgzPath, name, version);
  await waitAndVerify(name, version, integrity);
  return 'published';
}

function defaultPublish(tgzPath) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, ['publish', tgzPath, '--provenance', '--access', 'public'], {
    stdio: 'inherit',
  });
}

if (require.main === module) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('Usage: node scripts/publish-release.js <pkgDir...>');
    process.exit(1);
  }
  (async () => {
    for (const dir of dirs) {
      await publishOrResumePackage(dir, defaultPublish);
    }
  })().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { publishOrResumePackage, tarballFilename };
