'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function parseVersion(str) {
  return str.split('.').map((n) => Number.parseInt(n, 10));
}

function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i++) {
    const da = va[i] || 0;
    const db = vb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

function parsePeImports(buf) {
  if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error('Not a valid PE binary (missing MZ signature)');
  }
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.toString('ascii', peOff, peOff + 4) !== 'PE\0\0') {
    throw new Error('Not a valid PE binary (missing PE\\0\\0 signature)');
  }
  const numSections = buf.readUInt16LE(peOff + 6);
  const optHeaderSize = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  const magic = buf.readUInt16LE(optOff);
  const isPe32Plus = magic === 0x20b;
  if (!isPe32Plus && magic !== 0x10b) {
    throw new Error(`Unsupported PE optional header magic: 0x${magic.toString(16)}`);
  }

  // DataDirectory[1] = Import Table (RVA + Size)
  const dataDirOff = optOff + (isPe32Plus ? 112 : 96);
  const importRva = buf.readUInt32LE(dataDirOff + 8);
  const importSize = buf.readUInt32LE(dataDirOff + 12);
  if (importRva === 0 || importSize === 0) return [];

  const secOff = optOff + optHeaderSize;
  const sections = [];
  for (let i = 0; i < numSections; i++) {
    const s = secOff + i * 40;
    const virtSize = buf.readUInt32LE(s + 8);
    const virtAddr = buf.readUInt32LE(s + 12);
    const rawSize = buf.readUInt32LE(s + 16);
    const rawPtr = buf.readUInt32LE(s + 20);
    sections.push({ virtAddr, span: Math.max(virtSize, rawSize), rawPtr });
  }

  function rvaToOffset(rva) {
    for (const sec of sections) {
      if (rva >= sec.virtAddr && rva < sec.virtAddr + sec.span) {
        return sec.rawPtr + (rva - sec.virtAddr);
      }
    }
    return -1;
  }

  const dlls = [];
  let descOff = rvaToOffset(importRva);
  if (descOff < 0) return dlls;
  while (descOff + 20 <= buf.length) {
    const nameRva = buf.readUInt32LE(descOff + 12);
    const firstThunk = buf.readUInt32LE(descOff + 16);
    if (nameRva === 0 && firstThunk === 0) break;
    const nameOff = rvaToOffset(nameRva);
    if (nameOff >= 0) {
      let end = nameOff;
      while (end < buf.length && buf[end] !== 0) end++;
      dlls.push(buf.toString('ascii', nameOff, end));
    }
    descOff += 20;
  }
  return dlls;
}

function isAllowedWindowsDll(dllName) {
  const lower = dllName.toLowerCase();
  if (lower === 'kernel32.dll' || lower === 'ntdll.dll') return true;
  if (lower === 'node.exe' || lower === 'node.dll' || lower === 'libnode.dll') return true;
  if (lower.startsWith('api-ms-win-')) return true;
  return false;
}

function auditWindowsBinary(filePath) {
  const buf = fs.readFileSync(filePath);
  const dlls = parsePeImports(buf);
  const bad = dlls.filter((d) => !isAllowedWindowsDll(d));
  console.log(`[audit] ${path.basename(filePath)} (win32) imports: ${dlls.join(', ') || '(none)'}`);
  if (bad.length > 0) {
    throw new Error(
      `${filePath} imports disallowed Windows DLL(s): ${bad.join(', ')} ` +
        '(expected static /MT CRT — only KERNEL32.dll / node.exe allowed)'
    );
  }
  return { dlls };
}

function auditMacBinary(filePath) {
  const out = execFileSync('otool', ['-L', filePath], { encoding: 'utf8' });
  const lines = out
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim().split(' ')[0])
    .filter(Boolean);
  console.log(`[audit] ${path.basename(filePath)} (darwin) dylibs: ${lines.join(', ') || '(none)'}`);
  for (const dylib of lines) {
    if (!dylib.startsWith('/usr/lib/') && !dylib.startsWith('/System/Library/')) {
      throw new Error(`${filePath} links non-system macOS dylib: ${dylib}`);
    }
  }
  return { dylibs: lines };
}

function auditLinuxBinary(filePath, { maxGlibc = '2.28', maxGlibcxx = '3.4.25', maxCxxabi = '1.3.11', musl = false, checkGlibcFloor = true }) {
  const pOut = execFileSync('objdump', ['-p', filePath], { encoding: 'utf8' });
  const tOut = execFileSync('objdump', ['-T', filePath], { encoding: 'utf8' });
  const isNapi = path.basename(filePath).includes('addon-napi');

  const needed = [];
  for (const line of pOut.split(/\r?\n/)) {
    const m = line.match(/^\s*NEEDED\s+(\S+)/);
    if (m) needed.push(m[1]);
  }

  const glibcVers = [...new Set([...tOut.matchAll(/GLIBC_([0-9]+\.[0-9]+(?:\.[0-9]+)?)/g)].map((m) => m[1]))].sort(compareVersions);
  const glibcxxVers = [...new Set([...tOut.matchAll(/GLIBCXX_([0-9]+\.[0-9]+(?:\.[0-9]+)?)/g)].map((m) => m[1]))].sort(compareVersions);
  const cxxabiVers = [...new Set([...tOut.matchAll(/CXXABI_([0-9]+\.[0-9]+(?:\.[0-9]+)?)/g)].map((m) => m[1]))].sort(compareVersions);

  console.log(
    `[audit] ${path.basename(filePath)} (linux${musl ? '-musl' : '-gnu'}) ` +
      `NEEDED=[${needed.join(', ')}] ` +
      `GLIBC=[${glibcVers.join(', ')}] ` +
      `GLIBCXX=[${glibcxxVers.join(', ')}] ` +
      `CXXABI=[${cxxabiVers.join(', ')}]`
  );

  if (isNapi && (glibcxxVers.length > 0 || cxxabiVers.length > 0)) {
    throw new Error(
      `${filePath} (pure C99 N-API) unexpectedly imports C++ symbols: ` +
        `GLIBCXX=[${glibcxxVers.join(', ')}] CXXABI=[${cxxabiVers.join(', ')}]`
    );
  }

  if (musl) {
    if (glibcVers.length > 0) {
      throw new Error(`${filePath} (musl) unexpectedly references GLIBC symbols: ${glibcVers.join(', ')}`);
    }
  } else {
    if (checkGlibcFloor) {
      const badGlibc = glibcVers.filter((v) => compareVersions(v, maxGlibc) > 0);
      if (badGlibc.length > 0) {
        throw new Error(`${filePath} requires GLIBC > ${maxGlibc}: ${badGlibc.join(', ')}`);
      }
    }
    const badGlibcxx = glibcxxVers.filter((v) => compareVersions(v, maxGlibcxx) > 0);
    if (badGlibcxx.length > 0) {
      throw new Error(`${filePath} requires GLIBCXX > ${maxGlibcxx}: ${badGlibcxx.join(', ')}`);
    }
    const badCxxabi = cxxabiVers.filter((v) => compareVersions(v, maxCxxabi) > 0);
    if (badCxxabi.length > 0) {
      throw new Error(`${filePath} requires CXXABI > ${maxCxxabi}: ${badCxxabi.join(', ')}`);
    }
  }

  return { needed, glibcVers, glibcxxVers, cxxabiVers };
}

function main() {
  const args = process.argv.slice(2);
  let maxGlibc = '2.28';
  let maxGlibcxx = '3.4.25';
  let maxCxxabi = '1.3.11';
  let musl = false;
  let checkGlibcFloor = true;
  const files = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max-glibc' && args[i + 1]) maxGlibc = args[++i];
    else if (args[i] === '--max-glibcxx' && args[i + 1]) maxGlibcxx = args[++i];
    else if (args[i] === '--max-cxxabi' && args[i + 1]) maxCxxabi = args[++i];
    else if (args[i] === '--musl') musl = true;
    else if (args[i] === '--skip-glibc-floor') checkGlibcFloor = false;
    else files.push(args[i]);
  }

  if (files.length === 0) {
    console.error('Usage: node scripts/audit-binary.js [--max-glibc 2.28] [--musl] [--skip-glibc-floor] <file.node...>');
    process.exit(1);
  }

  for (const f of files) {
    const resolved = path.resolve(f);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Binary not found: ${resolved}`);
    }
    if (process.platform === 'win32') {
      auditWindowsBinary(resolved);
    } else if (process.platform === 'darwin') {
      auditMacBinary(resolved);
    } else if (process.platform === 'linux') {
      auditLinuxBinary(resolved, { maxGlibc, maxGlibcxx, maxCxxabi, musl, checkGlibcFloor });
    }
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[audit] FAIL: ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  compareVersions,
  parsePeImports,
  isAllowedWindowsDll,
  auditWindowsBinary,
  auditMacBinary,
  auditLinuxBinary,
};
