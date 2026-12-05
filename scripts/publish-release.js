'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  tarballFilename,
  registryUrl,
  computeIntegrity,
  verifyMetadata,
  waitAndVerify,
} = require('./verify-release.js');

async function publishOrResumePackage(pkgDir, publishFn, verifyOptions) {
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
  await waitAndVerify(name, version, integrity, verifyOptions);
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
