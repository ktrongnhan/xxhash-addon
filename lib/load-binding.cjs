'use strict';

const path = require('node:path');
const fs = require('node:fs');

function readElfInterpreter(execPath) {
  let fd;
  try {
    fd = fs.openSync(execPath, 'r');
    const hdr = Buffer.allocUnsafe(64);
    if (fs.readSync(fd, hdr, 0, 64, 0) < 64) return null;
    // Check ELF magic (\x7fELF), 64-bit class (2), little-endian (1)
    if (hdr[0] !== 0x7f || hdr[1] !== 0x45 || hdr[2] !== 0x4c || hdr[3] !== 0x46) return null;
    if (hdr[4] !== 2 || hdr[5] !== 1) return null;

    const phoff = Number(hdr.readBigUInt64LE(32));
    const phentsize = hdr.readUInt16LE(54);
    const phnum = hdr.readUInt16LE(56);
    if (phentsize < 56 || phnum === 0 || phnum > 128) return null;

    const phTable = Buffer.allocUnsafe(phentsize * phnum);
    if (fs.readSync(fd, phTable, 0, phTable.length, phoff) < phTable.length) return null;

    for (let i = 0; i < phnum; i++) {
      const off = i * phentsize;
      if (phTable.readUInt32LE(off) === 3) { // PT_INTERP
        const pOffset = Number(phTable.readBigUInt64LE(off + 8));
        const pFilesz = Number(phTable.readBigUInt64LE(off + 32));
        if (pFilesz === 0 || pFilesz > 512) return null;
        const interp = Buffer.allocUnsafe(pFilesz);
        if (fs.readSync(fd, interp, 0, pFilesz, pOffset) < pFilesz) return null;
        return interp.toString('utf8').replace(/\0+$/, '');
      }
    }
    return null;
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    }
  }
}

function isMusl() {
  if (process.platform !== 'linux') return false;

  // Fast path (< 0.1 ms): inspect the Node binary's ELF PT_INTERP directly
  // without invoking process.report.getReport() (which enumerates sockets).
  const interp = readElfInterpreter(process.execPath);
  if (interp !== null) {
    return interp.includes('musl');
  }

  try {
    if (fs.existsSync('/etc/alpine-release')) return true;
    return fs.readdirSync('/lib').some((entry) => entry.startsWith('libc.musl-'));
  } catch (_) {
    // Fall through to report fallback.
  }

  try {
    if (process.report && typeof process.report.getReport === 'function') {
      const prevExcludeNet = process.report.excludeNetwork;
      try {
        if ('excludeNetwork' in process.report) process.report.excludeNetwork = true;
        const report = process.report.getReport();
        if (report && report.header) {
          return !report.header.glibcVersionRuntime;
        }
      } finally {
        if ('excludeNetwork' in process.report) process.report.excludeNetwork = prevExcludeNet;
      }
    }
  } catch (_) {
    // Default to glibc if detection fails.
  }
  return false;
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
  const isDebug = (process.env.DEBUG || '').trim() === '1';
  const localCandidates = isDebug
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
