'use strict';
const { execFileSync, execSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { xxh32, xxh64, xxh3, xxh128 } = require('../index.cjs');
const loadBinding = require('../lib/load-binding.cjs');

const SIZES = [0, 16, 32, 64, 240, 256, 1024, 4096, 16384, 65536, 262144, 1048576];
const HAS_CRC32 = typeof zlib.crc32 === 'function';
const HAS_CRYPTO_HASH = typeof crypto.hash === 'function';

function findVisualStudioPath() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = path.join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!fs.existsSync(vswhere)) return null;
  try {
    const out = execFileSync(vswhere, ['-latest', '-property', 'installationPath'], {
      encoding: 'utf8',
    }).trim();
    return out || null;
  } catch (_) {
    return null;
  }
}

function findClangCl(vsPath) {
  if (process.env.CLANG_CL_PATH && fs.existsSync(process.env.CLANG_CL_PATH)) {
    return process.env.CLANG_CL_PATH;
  }
  if (!vsPath) return null;
  const archDir = process.arch === 'arm64' ? ['ARM64', 'x64'] : ['x64', 'ARM64'];
  for (const sub of archDir) {
    const candidate = path.join(vsPath, 'VC', 'Tools', 'Llvm', sub, 'bin', 'clang-cl.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  const fallback = path.join(vsPath, 'VC', 'Tools', 'Llvm', 'bin', 'clang-cl.exe');
  return fs.existsSync(fallback) ? fallback : null;
}

function compileAndRunRawC() {
  const root = path.join(__dirname, '..');
  const xxHashDir = path.join(root, 'xxHash');
  const srcMain = path.join(__dirname, 'bench-raw-c.c');
  const srcDispatch = path.join(xxHashDir, 'xxh_x86dispatch.c');
  const isX86 = process.arch === 'x64' || process.arch === 'ia32';

  if (process.platform === 'win32') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-raw-c-'));
    const bin = path.join(tmpDir, 'bench-raw-c.exe');
    try {
      const vsPath = findVisualStudioPath();
      const vcvars = vsPath ? path.join(vsPath, 'VC', 'Auxiliary', 'Build', 'vcvarsall.bat') : null;
      const vcvarsArch = process.arch === 'arm64' ? 'arm64' : 'x64';
      const preferClang = process.env.USE_CLANG_CL === '1' || process.env.CC === 'clang-cl';
      const clangCl = preferClang ? findClangCl(vsPath) : null;

      const files = [srcMain];
      const extraDefs = [];
      if (isX86) {
        extraDefs.push('/DXXHASH_DISPATCH=1');
        files.push(srcDispatch);
      }

      let compileCmd;
      if (clangCl) {
        const targetFlag = process.arch === 'arm64' ? '--target=aarch64-pc-windows-msvc' : '';
        compileCmd = [
          `"${clangCl}"`,
          targetFlag,
          '/nologo',
          '/TC',
          '/O2',
          '/clang:-O3',
          `/I"${xxHashDir}"`,
          ...extraDefs,
          ...files.map((f) => `"${f}"`),
          `/Fe:"${bin}"`,
        ]
          .filter(Boolean)
          .join(' ');
      } else {
        compileCmd = [
          'cl',
          '/nologo',
          '/TC',
          '/O2',
          '/Ob3',
          `/I"${xxHashDir}"`,
          ...extraDefs,
          ...files.map((f) => `"${f}"`),
          `/Fe:"${bin}"`,
        ].join(' ');
      }

      const fullCmd =
        vcvars && fs.existsSync(vcvars)
          ? `call "${vcvars}" ${vcvarsArch} >nul && ${compileCmd}`
          : compileCmd;

      execSync(fullCmd, { cwd: tmpDir, stdio: 'inherit', shell: 'cmd.exe' });
      const csv = execFileSync(bin, { encoding: 'utf8' });
      return parseRawCCsv(csv);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  const bin = path.join(os.tmpdir(), `xxhash-raw-c-${process.pid}`);
  const args = ['-O3', '-std=c99', '-I', xxHashDir, srcMain];
  if (isX86) {
    args.push('-DXXHASH_DISPATCH=1', srcDispatch);
  }
  args.push('-o', bin);
  execFileSync(process.env.CC || 'cc', args, { stdio: 'inherit' });
  try {
    const csv = execFileSync(bin, { encoding: 'utf8' });
    return parseRawCCsv(csv);
  } finally {
    fs.rmSync(bin, { force: true });
  }
}

function parseRawCCsv(csv) {
  const rows = new Map();
  for (const line of csv.trim().split(/\r?\n/).slice(1)) {
    const [size, t32, t64, t3, t3sNaive, t3sOpt, t128] = line.split(',').map(Number);
    rows.set(size, { xxh32: t32, xxh64: t64, xxh3: t3, xxh3SeedNaive: t3sNaive, xxh3SeedOpt: t3sOpt, xxh128: t128 });
  }
  return rows;
}

function measureNs(fn) {
  let n = 16;
  for (;;) {
    const t0 = performance.now();
    fn(n);
    const ms = performance.now() - t0;
    if (ms >= 5) {
      n = Math.max(16, Math.round((n * 30) / ms));
      break;
    }
    n *= 4;
  }
  for (let i = 0; i < 2; i++) fn(n);
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    fn(n);
    samples.push(((performance.now() - t0) * 1e6) / n);
  }
  samples.sort((a, b) => a - b);
  return samples[3];
}

function measureFreshArrayNs(factory, fn, count) {
  for (let i = 0; i < 10000; i++) fn(factory());
  const samples = [];
  for (let trial = 0; trial < 5; trial++) {
    const arr = Array.from({ length: count }, factory);
    const t0 = performance.now();
    let sink;
    for (let i = 0; i < count; i++) sink = fn(arr[i]);
    const ms = performance.now() - t0;
    if (sink === Symbol.for('never')) console.log(sink);
    samples.push((ms * 1e6) / count);
  }
  samples.sort((a, b) => a - b);
  return samples[2];
}

function fmtSize(s) {
  if (s >= 1048576) return `${s / 1048576}MB`;
  if (s >= 1024) return `${s / 1024}KB`;
  return `${s}B`;
}

function round2(v) {
  return v == null || Number.isNaN(v) ? null : Math.round(v * 100) / 100;
}

function parseArgs(argv) {
  let jsonOut = process.env.BENCH_COMPARE_OUTPUT || null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json' && argv[i + 1]) jsonOut = argv[++i];
  }
  return { jsonOut };
}

function main() {
  const { jsonOut } = parseArgs(process.argv.slice(2));
  const rawBinding = loadBinding();
  const engine = rawBinding.engine || 'unknown';
  const u64ViaOut = rawBinding.u64ViaOut === true;
  const cpuModel = (os.cpus()[0] && os.cpus()[0].model) || 'unknown';

  console.log(`Node ${process.version} | ${process.platform} ${process.arch} | engine=${engine} | ${cpuModel}`);
  const rawC = compileAndRunRawC();

  const secret = Buffer.alloc(192, 0x5a);
  const xxh3Seeded = xxh3.withSeed(42n);
  const xxh3Secret = xxh3.withSecret(secret);
  const xxh3SecSeed = xxh3.withSecretAndSeed(secret, 42n);
  const out8 = Buffer.alloc(8);
  const out16 = Buffer.alloc(16);

  console.log('\n=== XXH3 One-Shot vs Raw C & zlib.crc32 (ns/op, lower is better) ===');
  console.log(
    'Size'.padEnd(7) +
    'rawC'.padStart(9) +
    'hash'.padStart(9) +
    'delta'.padStart(8) +
    'crc32'.padStart(9) +
    'vsCRC'.padStart(8) +
    'hashHex'.padStart(9) +
    'hashInto'.padStart(9) +
    'hashBytes'.padStart(10) +
    'withSeed'.padStart(10) +
    'rawSeedO'.padStart(10) +
    'withSec'.padStart(9) +
    'md5'.padStart(9)
  );
  console.log('-'.repeat(116));

  const hInt = xxh3.hash;
  const hHex = xxh3.hashHex;
  const hInto = xxh3.hashInto;
  const hBytes = xxh3.hashBytes;
  const hSeed = xxh3Seeded.hash;
  const hSec = xxh3Secret.hash;
  const hSecSeed = xxh3SecSeed.hash;

  let allBeatCrc = true;
  const sizeRows = [];
  for (const size of SIZES) {
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (i * 31 + 17) & 0xff;
    const c = rawC.get(size);

    const tInt = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(buf); return x; });
    const tHex = measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = hHex(buf); return x; });
    const tInto = measureNs((n) => { for (let i = 0; i < n; i++) hInto(buf, out8); });
    const tBytes = measureNs((n) => { let x; for (let i = 0; i < n; i++) x = hBytes(buf); return x; });
    const tSeed = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSeed(buf); return x; });
    const tSec = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSec(buf); return x; });
    const tMd5 = HAS_CRYPTO_HASH
      ? measureNs((n) => { let x = ''; for (let i = 0; i < n; i++) x = crypto.hash('md5', buf); return x; })
      : NaN;
    const tCrc = HAS_CRC32
      ? measureNs((n) => { let x = 0; for (let i = 0; i < n; i++) x = zlib.crc32(buf); return x; })
      : NaN;

    const vsCrc = HAS_CRC32 ? tCrc / tInt : NaN;
    if (HAS_CRC32 && tInt >= tCrc) allBeatCrc = false;

    sizeRows.push({
      size,
      label: fmtSize(size),
      rawC_ns: round2(c.xxh3),
      xxh3_ns: round2(tInt),
      delta_ns: round2(tInt - c.xxh3),
      crc32_ns: round2(tCrc),
      vs_crc32: round2(vsCrc),
      hashHex_ns: round2(tHex),
      hashInto_ns: round2(tInto),
      hashBytes_ns: round2(tBytes),
      withSeed_ns: round2(tSeed),
      rawSeedOpt_ns: round2(c.xxh3SeedOpt),
      withSecret_ns: round2(tSec),
      md5_ns: round2(tMd5),
    });

    console.log(
      fmtSize(size).padEnd(7) +
      c.xxh3.toFixed(1).padStart(9) +
      tInt.toFixed(1).padStart(9) +
      `${tInt - c.xxh3 >= 0 ? '+' : ''}${(tInt - c.xxh3).toFixed(1)}`.padStart(8) +
      (HAS_CRC32 ? tCrc.toFixed(1) : 'N/A').padStart(9) +
      (HAS_CRC32 ? `${vsCrc.toFixed(2)}x` : 'N/A').padStart(8) +
      tHex.toFixed(1).padStart(9) +
      tInto.toFixed(1).padStart(9) +
      tBytes.toFixed(1).padStart(10) +
      tSeed.toFixed(1).padStart(10) +
      c.xxh3SeedOpt.toFixed(1).padStart(10) +
      tSec.toFixed(1).padStart(9) +
      (HAS_CRYPTO_HASH ? tMd5.toFixed(1) : 'N/A').padStart(9)
    );
  }
  console.log(`zlib.crc32 target (${engine}): ${allBeatCrc ? 'PASS (xxh3 beats crc32 at all sizes)' : 'NOTE (some sizes >= crc32)'}`);

  console.log('\n=== All 4 Algorithms @ 32B / 1KB / 64KB / 1MB (addon hash() vs raw C, ns/op) ===');
  const algoRows = [];
  for (const size of [32, 1024, 65536, 1048576]) {
    const buf = Buffer.alloc(size);
    for (let i = 0; i < size; i++) buf[i] = (i * 31 + 17) & 0xff;
    const c = rawC.get(size);
    const t32 = measureNs((n) => { let x = 0; for (let i = 0; i < n; i++) x = xxh32.hash(buf); return x; });
    const t64 = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh64.hash(buf); return x; });
    const t3 = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh3.hash(buf); return x; });
    const t128 = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh128.hash(buf); return x; });
    const t128Into = measureNs((n) => { for (let i = 0; i < n; i++) xxh128.hashInto(buf, out16); });
    algoRows.push({
      size,
      label: fmtSize(size),
      xxh32_ns: round2(t32),
      xxh32_rawC_ns: round2(c.xxh32),
      xxh64_ns: round2(t64),
      xxh64_rawC_ns: round2(c.xxh64),
      xxh3_ns: round2(t3),
      xxh3_rawC_ns: round2(c.xxh3),
      xxh128_ns: round2(t128),
      xxh128_into_ns: round2(t128Into),
      xxh128_rawC_ns: round2(c.xxh128),
    });
    console.log(
      `${fmtSize(size).padEnd(6)} | ` +
      `xxh32: ${t32.toFixed(1)}ns (C: ${c.xxh32.toFixed(1)}) | ` +
      `xxh64: ${t64.toFixed(1)}ns (C: ${c.xxh64.toFixed(1)}) | ` +
      `xxh3: ${t3.toFixed(1)}ns (C: ${c.xxh3.toFixed(1)}) | ` +
      `xxh128: ${t128.toFixed(1)}ns / into:${t128Into.toFixed(1)}ns (C: ${c.xxh128.toFixed(1)})`
    );
  }

  console.log('\n=== Input Types vs zlib.crc32 (ns/op, lower is better) ===');
  const ab64 = new ArrayBuffer(64);
  new Uint8Array(ab64).fill(0x5a);
  const inputTypeCases = [
    ['Buffer 64B', Buffer.alloc(64, 0x5a), true],
    ['Uint8Array 64B', new Uint8Array(64).fill(0x5a), true],
    ['Int32Array 64B', new Int32Array(16).fill(0x41424344), true],
    ['DataView 64B', new DataView(ab64), true],
    ['ArrayBuffer 64B', ab64, false],
    ['ASCII str 0B', '', true],
    ['ASCII str 16B', Buffer.from('k'.repeat(16)).toString('utf8'), true],
    ['ASCII str 256B', Buffer.from('k'.repeat(256)).toString('utf8'), true],
    ['ASCII str 1KB', Buffer.from('k'.repeat(1024)).toString('utf8'), true],
    ['ASCII str 128KB', Buffer.from('k'.repeat(131072)).toString('utf8'), true],
    ['Latin1 str 64B', 'é'.repeat(64), true],
    ['UTF-16 str 64ch', '日'.repeat(64), true],
  ];
  const typeRows = [];
  for (const [label, input, crcSupports] of inputTypeCases) {
    const tx = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(input); return x; });
    const tc = (HAS_CRC32 && crcSupports)
      ? measureNs((n) => { let x = 0; for (let i = 0; i < n; i++) x = zlib.crc32(input); return x; })
      : NaN;
    const vs = (HAS_CRC32 && crcSupports) ? tc / tx : NaN;
    typeRows.push({
      label,
      xxh3_ns: round2(tx),
      crc32_ns: round2(tc),
      vs_crc32: round2(vs),
    });
    console.log(
      `${label.padEnd(18)}: xxh3=${tx.toFixed(1).padStart(9)}ns | ` +
      `crc32=${(HAS_CRC32 && crcSupports ? tc.toFixed(1) + 'ns' : 'N/A').padStart(11)} | ` +
      `vsCRC=${(HAS_CRC32 && crcSupports ? vs.toFixed(2) + 'x' : 'N/A').padStart(7)}`
    );
  }
  {
    const makeCons = () => ('hello_world_1234' + 'hello_world_1234') + ('_suffix_567890ab' + '_suffix_567890ab');
    const tx = measureFreshArrayNs(makeCons, hInt, 50000);
    const tc = HAS_CRC32 ? measureFreshArrayNs(makeCons, zlib.crc32, 50000) : NaN;
    const vs = HAS_CRC32 ? tc / tx : NaN;
    typeRows.push({
      label: 'Fresh ConsStr 64B',
      xxh3_ns: round2(tx),
      crc32_ns: round2(tc),
      vs_crc32: round2(vs),
    });
    console.log(
      `${'Fresh ConsStr 64B'.padEnd(18)}: xxh3=${tx.toFixed(1).padStart(9)}ns | ` +
      `crc32=${(HAS_CRC32 ? tc.toFixed(1) + 'ns' : 'N/A').padStart(11)} | ` +
      `vsCRC=${(HAS_CRC32 ? vs.toFixed(2) + 'x' : 'N/A').padStart(7)}`
    );
  }

  console.log('\n=== String Input Fast Path (xxh3.hash(str) vs xxh3.hash(Buffer.from(str)), ns/op) ===');
  const stringCases = [
    ['ascii 16B', Buffer.from('k'.repeat(16)).toString('utf8')],
    ['ascii 48B', Buffer.from('k'.repeat(48)).toString('utf8')],
    ['ascii 256B', Buffer.from('k'.repeat(256)).toString('utf8')],
    ['ascii 1KB', Buffer.from('k'.repeat(1024)).toString('utf8')],
    ['ascii 4KB', Buffer.from('k'.repeat(4096)).toString('utf8')],
    ['ascii 64KB', Buffer.from('k'.repeat(65536)).toString('utf8')],
    ['ascii 128KB', Buffer.from('k'.repeat(131072)).toString('utf8')],
    ['ConsString 128B', 'a'.repeat(64) + 'b'.repeat(64)],
    ['Latin1 64B', 'é'.repeat(64)],
    ['UTF-16 64ch', '日'.repeat(64)],
  ];
  const stringRows = [];
  for (const [label, str] of stringCases) {
    const tDirect = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(str); return x; });
    const tViaBuf = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(Buffer.from(str)); return x; });
    stringRows.push({
      label,
      direct_ns: round2(tDirect),
      buffer_from_ns: round2(tViaBuf),
      speedup: round2(tViaBuf / tDirect),
    });
    console.log(`${label.padEnd(16)}: direct=${tDirect.toFixed(1).padStart(7)}ns | Buffer.from=${tViaBuf.toFixed(1).padStart(7)}ns (${(tViaBuf / tDirect).toFixed(2)}x speedup)`);
  }

  console.log('\n=== Seeded, Secret & Streaming Hot-Path Ratios @ 32B (ns/op) ===');
  const b32 = Buffer.alloc(32, 0xab);
  const h3 = xxh3.createHasher();
  const h32s = xxh32.createHasher();
  const h64s = xxh64.createHasher();
  const h128s = xxh128.createHasher();
  const tDefault = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hInt(b32); return x; });
  const tSeedReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSeed(b32); return x; });
  const tSecReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSec(b32); return x; });
  const tSecSeedReused = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = hSecSeed(b32); return x; });
  const tUpdate3 = measureNs((n) => { for (let i = 0; i < n; i++) h3.update(b32); });
  const tUpdate32 = measureNs((n) => { for (let i = 0; i < n; i++) h32s.update(b32); });
  const tUpdate64 = measureNs((n) => { for (let i = 0; i < n; i++) h64s.update(b32); });
  const tUpdate128 = measureNs((n) => { for (let i = 0; i < n; i++) h128s.update(b32); });
  const tDigest = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = h3.digest(); return x; });
  const tReset = measureNs((n) => { for (let i = 0; i < n; i++) h3.reset(); });
  const tFullStream = measureNs((n) => { let x = 0n; for (let i = 0; i < n; i++) x = xxh3.createHasher().update(b32).digest(); return x; });

  const b64k = Buffer.alloc(65536, 0xcd);
  const tStream64k32 = measureNs((n) => { h32s.reset(); for (let i = 0; i < n; i++) h32s.update(b64k); return h32s.digest(); });
  const tStream64k64 = measureNs((n) => { h64s.reset(); for (let i = 0; i < n; i++) h64s.update(b64k); return h64s.digest(); });
  const tStream64k3 = measureNs((n) => { h3.reset(); for (let i = 0; i < n; i++) h3.update(b64k); return h3.digest(); });
  const tStream64k128 = measureNs((n) => { h128s.reset(); for (let i = 0; i < n; i++) h128s.update(b64k); return h128s.digest(); });
  const nsToGbps64k = (ns) => round2((65536 / (1 << 30)) / (ns / 1e9));

  console.log(`xxh3.hash(32B)                     : ${tDefault.toFixed(1)} ns`);
  console.log(`xxh3.withSeed(42n).hash(32B)       : ${tSeedReused.toFixed(1)} ns (${(tSeedReused / tDefault).toFixed(2)}x of default)`);
  console.log(`xxh3.withSecret(s).hash(32B)       : ${tSecReused.toFixed(1)} ns (${(tSecReused / tDefault).toFixed(2)}x of default)`);
  console.log(`xxh3.withSecretAndSeed.hash(32B)   : ${tSecSeedReused.toFixed(1)} ns (${(tSecSeedReused / tDefault).toFixed(2)}x of default)`);
  console.log(`hasher.update(32B) [3/32/64/128]   : ${tUpdate3.toFixed(1)} / ${tUpdate32.toFixed(1)} / ${tUpdate64.toFixed(1)} / ${tUpdate128.toFixed(1)} ns`);
  console.log(`hasher.digest()                    : ${tDigest.toFixed(1)} ns`);
  console.log(`hasher.reset()                     : ${tReset.toFixed(1)} ns`);
  console.log(`createHasher().update(32B).digest(): ${tFullStream.toFixed(1)} ns`);
  console.log(
    `streaming 64KB [32/64/3/128]       : ` +
    `${nsToGbps64k(tStream64k32)} / ${nsToGbps64k(tStream64k64)} / ${nsToGbps64k(tStream64k3)} / ${nsToGbps64k(tStream64k128)} GB/s`
  );

  if (jsonOut) {
    const report = {
      meta: {
        os_label: process.env.BENCHMARK_OS_LABEL || `${process.platform}-${process.arch}`,
        platform: process.platform,
        arch: process.arch,
        cpu: cpuModel,
        compiler: process.env.BENCHMARK_COMPILER || process.env.CC || 'default',
        node: process.version,
        node_major: Number(process.versions.node.split('.')[0]),
        v8: process.versions.v8,
        engine,
        u64ViaOut,
        all_sizes_beat_crc32: allBeatCrc,
      },
      sizes: sizeRows,
      algorithms: algoRows,
      input_types: typeRows,
      strings: stringRows,
      hot_paths_32b: {
        xxh3_ns: round2(tDefault),
        withSeed_ns: round2(tSeedReused),
        withSecret_ns: round2(tSecReused),
        withSecretAndSeed_ns: round2(tSecSeedReused),
        update_xxh3_ns: round2(tUpdate3),
        update_xxh32_ns: round2(tUpdate32),
        update_xxh64_ns: round2(tUpdate64),
        update_xxh128_ns: round2(tUpdate128),
        digest_ns: round2(tDigest),
        reset_ns: round2(tReset),
        full_stream_ns: round2(tFullStream),
      },
      streaming_64kb: {
        xxh32_ns: round2(tStream64k32),
        xxh32_gbps: nsToGbps64k(tStream64k32),
        xxh64_ns: round2(tStream64k64),
        xxh64_gbps: nsToGbps64k(tStream64k64),
        xxh3_ns: round2(tStream64k3),
        xxh3_gbps: nsToGbps64k(tStream64k3),
        xxh128_ns: round2(tStream64k128),
        xxh128_gbps: nsToGbps64k(tStream64k128),
      },
    };
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`\nWrote JSON report to ${jsonOut}`);
  }
}

main();
