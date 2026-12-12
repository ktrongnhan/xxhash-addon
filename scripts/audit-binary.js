#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function compareVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

function parseElfNeeded(text) {
  const libs = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/\(NEEDED\)\s+Shared library:\s+\[([^\]]+)\]/) ||
              line.match(/^\s*NEEDED\s+(\S+)/);
    if (m) libs.push(m[1]);
  }
  return [...new Set(libs)];
}

function parseElfVersions(text) {
  const glibc = new Set();
  const cxx = new Set();
  const re = /\b(GLIBC|GLIBCXX|CXXABI)_([0-9]+(?:\.[0-9]+)*)\b/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[1] === 'GLIBC') glibc.add(m[2]);
    else cxx.add(`${m[1]}_${m[2]}`);
  }
  return {
    glibc: [...glibc].sort(compareVersion),
    cxx: [...cxx].sort()
  };
}

function auditParsedElf({ needed, glibc, cxx }, options = {}) {
  const { musl = false, maxGlibc = '2.28' } = options;
  const errors = [];

  for (const lib of needed) {
    if (/libstdc\+\+|libc\+\+/i.test(lib)) {
      errors.push(`Unexpected C++ runtime library in DT_NEEDED: ${lib}`);
    }
  }
  if (cxx.length > 0) {
    errors.push(`Unexpected C++ ABI symbol versions: ${cxx.join(', ')}`);
  }

  if (musl) {
    if (glibc.length > 0) {
      errors.push(`musl binary unexpectedly references GLIBC symbols: ${glibc.join(', ')}`);
    }
    const allowedMusl = /^(libc\.musl-[^/]+\.so\.\d+|ld-musl-[^/]+\.so\.\d+|libgcc_s\.so\.\d+)$/;
    for (const lib of needed) {
      if (!allowedMusl.test(lib) && !/libstdc\+\+|libc\+\+/i.test(lib)) {
        errors.push(`Unexpected DT_NEEDED for musl binary: ${lib}`);
      }
    }
  } else {
    const allowedGlibc = /^(libc\.so\.6|libm\.so\.6|libpthread\.so\.0|libdl\.so\.2|librt\.so\.1|ld-linux[^/]*\.so\.\d+|libgcc_s\.so\.\d+)$/;
    for (const lib of needed) {
      if (!allowedGlibc.test(lib) && !/libstdc\+\+|libc\+\+/i.test(lib)) {
        errors.push(`Unexpected DT_NEEDED for glibc binary: ${lib}`);
      }
    }
    for (const ver of glibc) {
      if (compareVersion(ver, maxGlibc) > 0) {
        errors.push(`GLIBC_${ver} exceeds maximum allowed GLIBC_${maxGlibc}`);
      }
    }
  }

  return errors;
}

function parseMachOLibs(text) {
  const libs = [];
  const lines = text.split(/\r?\n/);
  // Skip first header line ("<path>:")
  for (let i = 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s+(\S+)\s+\(/);
    if (m) libs.push(m[1]);
  }
  return libs;
}

function parseMachOMinos(text) {
  const buildMatch = text.match(/cmd LC_BUILD_VERSION[\s\S]*?\bminos\s+([0-9]+(?:\.[0-9]+)*)/);
  if (buildMatch) return buildMatch[1];
  const legacyMatch = text.match(/cmd LC_VERSION_MIN_MACOSX[\s\S]*?\bversion\s+([0-9]+(?:\.[0-9]+)*)/);
  if (legacyMatch) return legacyMatch[1];
  return null;
}

function auditParsedMachO({ libs, minos }, options = {}) {
  const { maxMinos = null } = options;
  const errors = [];

  for (const lib of libs) {
    if (/libc\+\+|libstdc\+\+/i.test(lib)) {
      errors.push(`Unexpected C++ runtime dylib linked in pure-C99 addon: ${lib}`);
    } else if (!lib.startsWith('/usr/lib/') && !lib.startsWith('/System/Library/')) {
      errors.push(`Unexpected non-system dylib: ${lib}`);
    }
  }

  if (maxMinos) {
    if (!minos) {
      errors.push('Could not determine macOS minos deployment target from load commands');
    } else if (compareVersion(minos, maxMinos) > 0) {
      errors.push(`macOS minos ${minos} exceeds maximum allowed ${maxMinos}`);
    }
  }

  return errors;
}

function rvaToOffset(rva, sections) {
  for (const s of sections) {
    const size = Math.max(s.virtualSize, s.rawSize);
    if (rva >= s.virtualAddr && rva < s.virtualAddr + size) {
      return s.rawPtr + (rva - s.virtualAddr);
    }
  }
  return -1;
}

function readCString(buf, offset) {
  if (offset < 0 || offset >= buf.length) return null;
  let end = offset;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.toString('ascii', offset, end);
}

function parsePeImports(buf) {
  if (buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) {
    throw new Error('Not a valid PE binary (missing MZ signature)');
  }
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 > buf.length || buf.readUInt32LE(peOff) !== 0x00004550) {
    throw new Error('Not a valid PE binary (missing PE signature)');
  }
  const numSections = buf.readUInt16LE(peOff + 6);
  const optHeaderSize = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  if (optOff + optHeaderSize > buf.length) {
    throw new Error('Truncated PE optional header');
  }
  const magic = buf.readUInt16LE(optOff);
  let dataDirOff;
  if (magic === 0x10b) {
    dataDirOff = optOff + 96; // PE32
  } else if (magic === 0x20b) {
    dataDirOff = optOff + 112; // PE32+
  } else {
    throw new Error(`Unknown PE optional header magic: 0x${magic.toString(16)}`);
  }

  const importRva = buf.readUInt32LE(dataDirOff + 8); // Directory entry 1: Import Table
  if (importRva === 0) return [];

  const sections = [];
  const secBase = optOff + optHeaderSize;
  for (let i = 0; i < numSections; i++) {
    const off = secBase + i * 40;
    if (off + 40 > buf.length) break;
    sections.push({
      virtualSize: buf.readUInt32LE(off + 8),
      virtualAddr: buf.readUInt32LE(off + 12),
      rawSize: buf.readUInt32LE(off + 16),
      rawPtr: buf.readUInt32LE(off + 20)
    });
  }

  const importOff = rvaToOffset(importRva, sections);
  if (importOff < 0) {
    throw new Error('Could not map PE import table RVA to file offset');
  }

  const dlls = [];
  for (let descOff = importOff; descOff + 20 <= buf.length; descOff += 20) {
    const origFirstThunk = buf.readUInt32LE(descOff);
    const timeDateStamp = buf.readUInt32LE(descOff + 4);
    const forwarderChain = buf.readUInt32LE(descOff + 8);
    const nameRva = buf.readUInt32LE(descOff + 12);
    const firstThunk = buf.readUInt32LE(descOff + 16);
    if (!origFirstThunk && !timeDateStamp && !forwarderChain && !nameRva && !firstThunk) {
      break;
    }
    const nameOff = rvaToOffset(nameRva, sections);
    const name = readCString(buf, nameOff);
    if (name) dlls.push(name);
  }
  return [...new Set(dlls)];
}

function auditParsedPe({ imports }) {
  const errors = [];
  const forbidden = /^(vcruntime|msvcp|msvcr|concrt|vcomp|ucrtbase)/i;
  const allowed = /^(kernel32\.dll|node\.exe|node\.dll|ntdll\.dll|api-ms-win-core-.*\.dll)$/i;

  for (const dll of imports) {
    if (forbidden.test(dll)) {
      errors.push(`Dynamic MSVC/UCRT runtime DLL imported (expected static /MT CRT): ${dll}`);
    } else if (!allowed.test(dll)) {
      errors.push(`Unexpected Windows DLL import: ${dll}`);
    }
  }
  return errors;
}

function detectFormat(buf) {
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return 'elf';
  }
  if (buf.length >= 4) {
    const magic = buf.readUInt32BE(0);
    if (
      magic === 0xfeedface || magic === 0xcefaedfe ||
      magic === 0xfeedfacf || magic === 0xcffaedfe ||
      magic === 0xcafebabe || magic === 0xbebafeca
    ) {
      return 'macho';
    }
  }
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
    return 'pe';
  }
  return 'unknown';
}

function auditBinaryFile(filePath, options = {}) {
  const resolved = path.resolve(filePath);
  const buf = fs.readFileSync(resolved);
  const format = detectFormat(buf);

  if (format === 'elf') {
    const dynamicOut = execFileSync('readelf', ['-d', resolved], { encoding: 'utf8' });
    const symOut = execFileSync('readelf', ['--dyn-syms', '-W', resolved], { encoding: 'utf8' });
    const needed = parseElfNeeded(dynamicOut);
    const { glibc, cxx } = parseElfVersions(symOut);
    const errors = auditParsedElf({ needed, glibc, cxx }, options);
    return { format, needed, glibc, cxx, errors };
  }

  if (format === 'macho') {
    const libsOut = execFileSync('otool', ['-L', resolved], { encoding: 'utf8' });
    const loadOut = execFileSync('otool', ['-l', resolved], { encoding: 'utf8' });
    const libs = parseMachOLibs(libsOut);
    const minos = parseMachOMinos(loadOut);
    const maxMinos = options.maxMinos || (process.arch === 'arm64' ? '11.0' : '10.15');
    const errors = auditParsedMachO({ libs, minos }, { maxMinos });
    return { format, libs, minos, maxMinos, errors };
  }

  if (format === 'pe') {
    const imports = parsePeImports(buf);
    const errors = auditParsedPe({ imports });
    return { format, imports, errors };
  }

  throw new Error(`Unsupported binary format for ${resolved}`);
}

function parseCliArgs(argv) {
  const opts = { musl: false, maxGlibc: '2.28', maxMinos: null, file: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--musl') {
      opts.musl = true;
    } else if (a === '--max-glibc') {
      opts.maxGlibc = argv[++i];
    } else if (a === '--max-minos') {
      opts.maxMinos = argv[++i];
    } else if (!a.startsWith('-')) {
      opts.file = a;
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.file) {
    console.error('Usage: node scripts/audit-binary.js <path-to-addon.node> [--musl] [--max-glibc 2.28] [--max-minos 11.0]');
    process.exit(1);
  }
  const result = auditBinaryFile(opts.file, opts);
  console.log(`Binary audit (${result.format}): ${opts.file}`);
  if (result.format === 'elf') {
    console.log(`  DT_NEEDED: ${result.needed.join(', ') || '(none)'}`);
    console.log(`  GLIBC versions: ${result.glibc.join(', ') || '(none)'}`);
    console.log(`  C++ ABI symbols: ${result.cxx.join(', ') || '(none)'}`);
  } else if (result.format === 'macho') {
    console.log(`  Dylibs: ${result.libs.join(', ') || '(none)'}`);
    console.log(`  minos: ${result.minos || '(unknown)'} (max allowed: ${result.maxMinos})`);
  } else if (result.format === 'pe') {
    console.log(`  Imports: ${result.imports.join(', ') || '(none)'}`);
  }
  if (result.errors.length > 0) {
    for (const err of result.errors) {
      console.error(`  FAIL: ${err}`);
    }
    process.exit(1);
  }
  console.log('  PASS');
}

module.exports = {
  compareVersion,
  parseElfNeeded,
  parseElfVersions,
  auditParsedElf,
  parseMachOLibs,
  parseMachOMinos,
  auditParsedMachO,
  parsePeImports,
  auditParsedPe,
  detectFormat,
  auditBinaryFile,
  parseCliArgs
};
