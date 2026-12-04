'use strict';

const path = require('node:path');
const fs = require('node:fs');

function isMusl() {
  if (process.platform !== 'linux') return false;
  try {
    const report = process.report && process.report.getReport();
    if (report && report.header) {
      return !report.header.glibcVersionRuntime;
    }
  } catch (_) {
    // Fall through to filesystem detection.
  }
  try {
    if (fs.existsSync('/etc/alpine-release')) return true;
    return fs.readdirSync('/lib').some((entry) => entry.startsWith('libc.musl-'));
  } catch (_) {
    return false;
  }
}

function getPlatformPackageName() {
  const { platform, arch } = process;
  if (platform === 'linux') {
    if (arch === 'x64') return isMusl() ? '@xxhash-addon/linux-x64-musl' : '@xxhash-addon/linux-x64-gnu';
    if (arch === 'arm64') return isMusl() ? '@xxhash-addon/linux-arm64-musl' : '@xxhash-addon/linux-arm64-gnu';
  } else if (platform === 'darwin') {
    if (arch === 'arm64') return '@xxhash-addon/darwin-arm64';
    if (arch === 'x64') return '@xxhash-addon/darwin-x64';
  } else if (platform === 'win32') {
    if (arch === 'x64') return '@xxhash-addon/win32-x64-msvc';
    if (arch === 'arm64') return '@xxhash-addon/win32-arm64-msvc';
  }
  return null;
}

function loadBinding() {
  // Prefer local compiled binaries (dev checkouts & sanitizer runs) before scoped
  // optionalDependencies. Published minimal tarballs do not contain build/.
  const buildDir = path.join(__dirname, '..', 'build');
  const localCandidates = process.env.DEBUG === '1'
    ? [path.join(buildDir, 'Debug', 'addon.node'), path.join(buildDir, 'Release', 'addon.node')]
    : [path.join(buildDir, 'Release', 'addon.node'), path.join(buildDir, 'Debug', 'addon.node')];

  for (const candidate of localCandidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }

  const pkgName = getPlatformPackageName();
  const loadErrors = [];

  if (pkgName !== null) {
    try {
      return require(pkgName);
    } catch (err) {
      loadErrors.push(`${pkgName}: ${err.message}`);
    }
  }

  const detail = pkgName
    ? `Expected optional dependency "${pkgName}" to be installed.`
    : `Unsupported platform "${process.platform}-${process.arch}".`;
  const suffix = loadErrors.length ? ` (${loadErrors.join('; ')})` : '';
  throw new Error(`Failed to load xxhash-addon native binding. ${detail}${suffix}`);
}

module.exports = loadBinding;
