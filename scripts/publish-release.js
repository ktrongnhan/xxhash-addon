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

const SLSA_V1 = 'https://slsa.dev/provenance/v1';

async function verifyAttestationMatchesCommit(published, expectedRepo, expectedSha) {
  if (!expectedRepo || !expectedSha) return false;
  const attUrl = published?.dist?.attestations?.url;
  if (typeof attUrl !== 'string' || !attUrl.startsWith('https://')) return false;

  const res = await fetch(attUrl, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) return false;
  const body = await res.json();
  const list = Array.isArray(body?.attestations) ? body.attestations : [];
  const expectedRepoUrl = `https://github.com/${expectedRepo}`;

  for (const item of list) {
    if (item?.predicateType !== SLSA_V1) continue;
    const rawPayload = item?.bundle?.dsseEnvelope?.payload;
    if (typeof rawPayload !== 'string') continue;
    let stmt;
    try {
      stmt = JSON.parse(Buffer.from(rawPayload, 'base64').toString('utf8'));
    } catch {
      continue;
    }
    if (stmt?.predicateType !== SLSA_V1) continue;
    const wfRepo = stmt?.predicate?.buildDefinition?.externalParameters?.workflow?.repository;
    const deps = Array.isArray(stmt?.predicate?.buildDefinition?.resolvedDependencies)
      ? stmt.predicate.buildDefinition.resolvedDependencies
      : [];
    const matchesDep = deps.some((dep) => {
      const uri = String(dep?.uri || '');
      const sha = dep?.digest?.gitCommit || dep?.digest?.sha1;
      return uri.includes(expectedRepoUrl) && sha === expectedSha;
    });
    if (wfRepo === expectedRepoUrl && matchesDep) {
      return true;
    }
  }
  return false;
}

async function publishOrResumePackage(pkgDir, publishFn, verifyOptions = {}) {
  const { name, version } = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const tgzPath = path.join(pkgDir, tarballFilename(name, version));
  const integrity = computeIntegrity(tgzPath);

  // Check if this package version was already published in a prior interrupted run.
  const existing = await fetch(registryUrl(name, version), { signal: AbortSignal.timeout(30000) });
  if (existing.status === 200) {
    const published = await existing.json();
    if (published?.dist?.integrity === integrity) {
      verifyMetadata(published, name, version, integrity);
      console.log(`Skipping ${name}@${version}: already published on npm with matching integrity and provenance.`);
      return 'skipped';
    }
    // Fresh-dispatch resume after a runner/toolchain update may rebuild a slightly
    // different binary hash from the exact same Git commit. Accept skip ONLY if
    // SLSA v1 provenance confirms the published artifact came from this repo + commit SHA.
    const expectedRepo = verifyOptions.expectedRepo ?? process.env.GITHUB_REPOSITORY ?? '';
    const expectedSha = verifyOptions.expectedSha ?? process.env.GITHUB_SHA ?? '';
    if (
      published?.dist?.attestations?.provenance?.predicateType === SLSA_V1 &&
      (await verifyAttestationMatchesCommit(published, expectedRepo, expectedSha))
    ) {
      console.log(
        `Skipping ${name}@${version}: already published on npm with verified SLSA provenance for ${expectedRepo}@${expectedSha}.`
      );
      return 'skipped';
    }
    verifyMetadata(published, name, version, integrity);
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

module.exports = { publishOrResumePackage, tarballFilename, verifyAttestationMatchesCommit };
