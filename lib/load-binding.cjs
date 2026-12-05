'use strict';

const path = require('node:path');
const fs = require('node:fs');

function readFullSync(fd, buf, length, position) {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buf, total, length - total, position + total);
    if (n <= 0) break;
    total += n;
  }
  return total;
}

function readElfInterpreter(execPath) {
  let fd;
  try {
    fd = fs.openSync(execPath, 'r');
    const hdr = Buffer.allocUnsafe(64);
    if (readFullSync(fd, hdr, 64, 0) < 64) return null;
    // Check ELF magic (\x7fELF), 64-bit class (2), little-endian (1)
    if (hdr[0] !== 0x7f || hdr[1] !== 0x45 || hdr[2] !== 0x4c || hdr[3] !== 0x46) return null;
    if (hdr[4] !== 2 || hdr[5] !== 1) return null;

    const phoff = Number(hdr.readBigUInt64LE(32));
    const phentsize = hdr.readUInt16LE(54);
    const phnum = hdr.readUInt16LE(56);
    if (phentsize < 56 || phnum === 0 || phnum > 128) return null;

    const phTable = Buffer.allocUnsafe(phentsize * phnum);
    if (readFullSync(fd, phTable, phTable.length, phoff) < phTable.length) return null;

    for (let i = 0; i < phnum; i++) {
      const off = i * phentsize;
      if (phTable.readUInt32LE(off) === 3) { // PT_INTERP
        const pOffset = Number(phTable.readBigUInt64LE(off + 8));
        const pFilesz = Number(phTable.readBigUInt64LE(off + 32));
        if (pFilesz === 0 || pFilesz > 512) return null;
        const interp = Buffer.allocUnsafe(pFilesz);
        if (readFullSync(fd, interp, pFilesz, pOffset) < pFilesz) return null;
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
    if (fs.readdirSync('/lib').some((entry) => entry.startsWith('libc.musl-'))) {
      return true;
    }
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

// Explicit literal require() calls so static tracers (@vercel/nft, bundlers)
// can discover and include the matching optionalDependencies platform package.
function requirePlatformPackage(pkgName) {
  switch (pkgName) {
    case '@xxhash-addon/linux-x64-gnu':
      return require('@xxhash-addon/linux-x64-gnu');
    case '@xxhash-addon/linux-x64-musl':
      return require('@xxhash-addon/linux-x64-musl');
    case '@xxhash-addon/linux-arm64-gnu':
      return require('@xxhash-addon/linux-arm64-gnu');
    case '@xxhash-addon/linux-arm64-musl':
      return require('@xxhash-addon/linux-arm64-musl');
    case '@xxhash-addon/darwin-arm64':
      return require('@xxhash-addon/darwin-arm64');
    case '@xxhash-addon/darwin-x64':
      return require('@xxhash-addon/darwin-x64');
    case '@xxhash-addon/win32-x64-msvc':
      return require('@xxhash-addon/win32-x64-msvc');
    case '@xxhash-addon/win32-arm64-msvc':
      return require('@xxhash-addon/win32-arm64-msvc');
    default:
      return null;
  }
}

function shouldUseV8Engine() {
  if ((process.env.XXHASH_FORCE_NAPI || '').trim() === '1') return false;
  const v = process.versions;
  if (!v || !v.v8 || !v.modules) return false;
  // Non-Node runtimes & Electron use the universal N-API v8 engine cleanly.
  if (v.bun || v.deno || v.electron) return false;
  return true;
}

function tryLoadLocal(buildDir, useV8) {
  if (!fs.existsSync(buildDir)) return null;
  const isDebug = (process.env.DEBUG || '').trim() === '1';
  const configs = isDebug ? ['Debug', 'Release'] : ['Release', 'Debug'];
  const fileOrder = useV8
    ? ['addon-v8.node', 'addon-napi.node']
    : ['addon-napi.node'];

  for (const cfg of configs) {
    for (const file of fileOrder) {
      const candidate = path.join(buildDir, cfg, file);
      if (fs.existsSync(candidate)) {
        try {
          return require(candidate);
        } catch (err) {
          // If addon-v8.node fails (e.g. ABI mismatch after Node upgrade), fall back to N-API.
          if (file === 'addon-v8.node') continue;
          throw err;
        }
      }
    }
  }
  return null;
}

function loadBinding() {
  const useV8 = shouldUseV8Engine();

  // Prefer local compiled binaries (dev checkouts & sanitizer runs) before scoped
  // optionalDependencies. Published minimal tarballs do not contain build/.
  const buildDir = path.join(__dirname, '..', 'build');
  const localBinding = tryLoadLocal(buildDir, useV8);
  if (localBinding !== null) {
    return localBinding;
  }

  const pkgName = getPlatformPackageName();
  const loadErrors = [];

  if (pkgName !== null) {
    try {
      const pkg = requirePlatformPackage(pkgName);
      if (pkg && typeof pkg.load === 'function') {
        return pkg.load(process.versions && process.versions.modules, useV8);
      }
      if (pkg) return pkg;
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
