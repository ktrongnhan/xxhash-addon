'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  compareVersion,
  parseElfNeeded,
  parseElfVersions,
  auditParsedElf,
  parseMachOLibs,
  parseMachOMinos,
  auditParsedMachO,
  parsePeImports,
  auditParsedPe,
  parseCliArgs
} = require('./audit-binary');

test('compareVersion handles dotted semantic/glibc/macOS versions', () => {
  assert.equal(compareVersion('2.28', '2.28'), 0);
  assert.ok(compareVersion('2.17', '2.28') < 0);
  assert.ok(compareVersion('2.34', '2.28') > 0);
  assert.ok(compareVersion('10.15', '11.0') < 0);
  assert.ok(compareVersion('13.5', '11.0') > 0);
  assert.ok(compareVersion('2.2.5', '2.28') < 0);
});

test('ELF glibc audit accepts <= 2.28 pure-C99 and rejects > 2.28 or C++ runtime', () => {
  const sampleElfDyn = `
Dynamic section at offset 0x1000 contains 10 entries:
  Tag        Type                         Name/Value
 0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]
 0x0000000000000001 (NEEDED)             Shared library: [ld-linux-x86-64.so.2]
`;
  const sampleElfSyms = `
    1: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND memcpy@GLIBC_2.14 (2)
    2: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND free@GLIBC_2.2.5 (3)
    3: 0000000000000000     0 FUNC    GLOBAL DEFAULT  UND malloc@GLIBC_2.28 (4)
`;
  assert.deepEqual(parseElfNeeded(sampleElfDyn), ['libc.so.6', 'ld-linux-x86-64.so.2']);
  assert.deepEqual(parseElfVersions(sampleElfSyms), { glibc: ['2.2.5', '2.14', '2.28'], cxx: [] });
  assert.deepEqual(
    auditParsedElf({ needed: ['libc.so.6'], glibc: ['2.2.5', '2.28'], cxx: [] }),
    []
  );

  const glibcTooNew = auditParsedElf({ needed: ['libc.so.6'], glibc: ['2.17', '2.34'], cxx: [] });
  assert.equal(glibcTooNew.length, 1);
  assert.match(glibcTooNew[0], /GLIBC_2\.34/);

  const glibcCxx = auditParsedElf({
    needed: ['libc.so.6', 'libstdc++.so.6'],
    glibc: ['2.17'],
    cxx: ['GLIBCXX_3.4.21', 'CXXABI_1.3']
  });
  assert.equal(glibcCxx.length, 2);
});

test('ELF musl audit enforces pure-C99 and rejects glibc and C++ runtime', () => {
  assert.deepEqual(
    auditParsedElf({ needed: ['libc.musl-aarch64.so.1'], glibc: [], cxx: [] }, { musl: true }),
    []
  );

  const muslCxx = auditParsedElf(
    {
      needed: ['libc.musl-x86_64.so.1', 'libstdc++.so.6'],
      glibc: [],
      cxx: ['GLIBCXX_3.4.29']
    },
    { musl: true }
  );
  assert.equal(muslCxx.length, 2);

  const muslWithGlibc = auditParsedElf(
    { needed: ['libc.musl-x86_64.so.1', 'libc.so.6'], glibc: ['2.2.5'], cxx: [] },
    { musl: true }
  );
  assert.equal(muslWithGlibc.length, 2);
});

test('Mach-O audit checks system-only dylibs, no libc++, and minos ceiling', () => {
  const sampleOtoolL = `build/Release/addon.node:
\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1359.40.3)
`;
  const sampleOtoolLoad = `Load command 8
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 11.0
      sdk 15.2
`;
  assert.deepEqual(parseMachOLibs(sampleOtoolL), ['/usr/lib/libSystem.B.dylib']);
  assert.equal(parseMachOMinos(sampleOtoolLoad), '11.0');
  assert.deepEqual(
    auditParsedMachO({ libs: ['/usr/lib/libSystem.B.dylib'], minos: '11.0' }, { maxMinos: '11.0' }),
    []
  );

  const badMachO = auditParsedMachO(
    {
      libs: ['/usr/lib/libc++.1.dylib', '/opt/homebrew/lib/libfoo.dylib', '/usr/lib/libSystem.B.dylib'],
      minos: '13.5'
    },
    { maxMinos: '11.0' }
  );
  assert.equal(badMachO.length, 3);

  const legacyOtoolLoad = `Load command 8
      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 10.15
      sdk 14.0
`;
  assert.equal(parseMachOMinos(legacyOtoolLoad), '10.15');
  assert.deepEqual(
    auditParsedMachO({ libs: ['/usr/lib/libSystem.B.dylib'], minos: '10.15' }, { maxMinos: '10.15' }),
    []
  );
});

test('Windows PE parser and audit enforce static /MT CRT', () => {
  function buildMinimalPe(dllNames) {
    const buf = Buffer.alloc(1024, 0);
    buf.writeUInt16LE(0x5a4d, 0);
    const peOff = 0x80;
    buf.writeUInt32LE(peOff, 0x3c);
    buf.writeUInt32LE(0x00004550, peOff);
    buf.writeUInt16LE(1, peOff + 6);
    const optSize = 240;
    buf.writeUInt16LE(optSize, peOff + 20);
    const optOff = peOff + 24;
    buf.writeUInt16LE(0x20b, optOff);
    buf.writeUInt32LE(0x2000, optOff + 120);
    const secOff = optOff + optSize;
    buf.writeUInt32LE(0x200, secOff + 8);
    buf.writeUInt32LE(0x2000, secOff + 12);
    buf.writeUInt32LE(0x200, secOff + 16);
    buf.writeUInt32LE(0x200, secOff + 20);
    let descOff = 0x200;
    let strOff = 0x300;
    for (const name of dllNames) {
      buf.writeUInt32LE(1, descOff);
      buf.writeUInt32LE(0x2000 + (strOff - 0x200), descOff + 12);
      buf.write(name + '\0', strOff, 'ascii');
      descOff += 20;
      strOff += name.length + 1;
    }
    return buf;
  }

  const cleanPe = buildMinimalPe(['KERNEL32.dll', 'node.exe', 'node.dll']);
  assert.deepEqual(parsePeImports(cleanPe), ['KERNEL32.dll', 'node.exe', 'node.dll']);
  assert.deepEqual(auditParsedPe({ imports: parsePeImports(cleanPe) }), []);

  const dirtyPe = buildMinimalPe(['KERNEL32.dll', 'VCRUNTIME140.dll', 'MSVCP140.dll', 'node.exe']);
  assert.equal(auditParsedPe({ imports: parsePeImports(dirtyPe) }).length, 2);
});

test('parseCliArgs parses flags and target path', () => {
  assert.deepEqual(parseCliArgs(['foo.node', '--musl', '--max-glibc', '2.28', '--max-minos', '10.15']), {
    musl: true,
    maxGlibc: '2.28',
    maxMinos: '10.15',
    file: 'foo.node'
  });
});
