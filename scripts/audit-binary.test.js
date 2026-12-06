'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { compareVersions, parsePeImports, isAllowedWindowsDll } = require('./audit-binary.js');

test('compareVersions orders semantic and two-part glibc/GLIBCXX versions numerically', () => {
  assert.ok(compareVersions('2.28', '2.28') === 0);
  assert.ok(compareVersions('2.2.5', '2.28') < 0);
  assert.ok(compareVersions('2.34', '2.28') > 0);
  assert.ok(compareVersions('3.4.25', '3.4.9') > 0);
  assert.ok(compareVersions('3.4.32', '3.4.25') > 0);
  assert.ok(compareVersions('1.3', '1.3.11') < 0);
});

test('isAllowedWindowsDll permits only Windows system DLLs and Node host binaries', () => {
  assert.equal(isAllowedWindowsDll('KERNEL32.dll'), true);
  assert.equal(isAllowedWindowsDll('node.exe'), true);
  assert.equal(isAllowedWindowsDll('api-ms-win-crt-runtime-l1-1-0.dll'), true);
  assert.equal(isAllowedWindowsDll('VCRUNTIME140.dll'), false);
  assert.equal(isAllowedWindowsDll('MSVCP140.dll'), false);
  assert.equal(isAllowedWindowsDll('ucrtbase.dll'), false);
});

test('parsePeImports extracts imported DLL names from a minimal PE32+ image', () => {
  const buf = Buffer.alloc(0x400, 0);
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(0x80, 0x3c); // e_lfanew
  buf.write('PE\0\0', 0x80, 'ascii');
  buf.writeUInt16LE(1, 0x80 + 6); // NumberOfSections = 1
  buf.writeUInt16LE(0xf0, 0x80 + 20); // SizeOfOptionalHeader
  const optOff = 0x80 + 24;
  buf.writeUInt16LE(0x20b, optOff); // PE32+ magic
  // Import table directory at optOff + 112 + 8
  buf.writeUInt32LE(0x2000, optOff + 120); // importRva
  buf.writeUInt32LE(60, optOff + 124); // importSize
  // Section 0 header at optOff + 0xf0
  const secOff = optOff + 0xf0;
  buf.writeUInt32LE(0x200, secOff + 8); // VirtualSize
  buf.writeUInt32LE(0x2000, secOff + 12); // VirtualAddress
  buf.writeUInt32LE(0x200, secOff + 16); // SizeOfRawData
  buf.writeUInt32LE(0x200, secOff + 20); // PointerToRawData

  // Import descriptors at file offset 0x200 (RVA 0x2000)
  // Entry 0 -> KERNEL32.dll at RVA 0x2060 (offset 0x260)
  buf.writeUInt32LE(0x2060, 0x200 + 12);
  buf.writeUInt32LE(0x2080, 0x200 + 16);
  // Entry 1 -> node.exe at RVA 0x2070 (offset 0x270)
  buf.writeUInt32LE(0x2070, 0x200 + 20 + 12);
  buf.writeUInt32LE(0x2088, 0x200 + 20 + 16);
  // Entry 2 -> null terminator (all zeros)
  buf.write('KERNEL32.dll\0', 0x260, 'ascii');
  buf.write('node.exe\0', 0x270, 'ascii');

  assert.deepEqual(parsePeImports(buf), ['KERNEL32.dll', 'node.exe']);
});
