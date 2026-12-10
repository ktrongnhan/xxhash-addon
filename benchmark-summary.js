'use strict';

const fs = require('fs');
const path = require('path');

// Usage: node benchmark-summary.js <artifacts-dir> <output-file> [--readme <readme-path>]
const args = process.argv.slice(2);
const readmeIdx = args.indexOf('--readme');
let readmePath = null;
if (readmeIdx !== -1) {
  readmePath = args[readmeIdx + 1];
  args.splice(readmeIdx, 2);
}
const artifactsDir = args[0];
const outputFile = args[1];

if (!artifactsDir || !outputFile) {
  console.error('Usage: node benchmark-summary.js <artifacts-dir> <output-file> [--readme <readme-path>]');
  process.exit(1);
}

const PLATFORM_ORDER = [
  'linux-x64-glibc',
  'linux-arm64-glibc',
  'linux-x64-musl',
  'linux-arm64-musl',
  'darwin-x64',
  'darwin-arm64',
  'win32-x64',
  'win32-arm64'
];

const PLATFORM_LABELS = {
  'linux-x64-glibc': 'Linux x64 (glibc)',
  'linux-arm64-glibc': 'Linux arm64 (glibc)',
  'linux-x64-musl': 'Linux x64 (musl)',
  'linux-arm64-musl': 'Linux arm64 (musl)',
  'darwin-x64': 'macOS x64',
  'darwin-arm64': 'macOS arm64',
  'win32-x64': 'Windows x64',
  'win32-arm64': 'Windows arm64'
};

function findJsonFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...findJsonFiles(fullPath));
    } else if (entry.name.endsWith('.json')) {
      files.push(fullPath);
    }
  }
  return files;
}

function platformKey(meta) {
  if (meta.platform) return meta.platform;
  if (meta.os === 'linux') return `linux-${meta.arch}-${meta.libc || 'glibc'}`;
  return `${meta.os}-${meta.arch}`;
}

function platformLabel(key) {
  return PLATFORM_LABELS[key] || key;
}

function platformRank(key) {
  const idx = PLATFORM_ORDER.indexOf(key);
  return idx === -1 ? 999 : idx;
}

function compilerShort(compiler) {
  if (!compiler || compiler === 'unknown') return 'Clang';
  const clangCl = compiler.match(/ClangCL.*?(\d+\.\d+\.\d+)/i);
  if (clangCl) return `ClangCL ${clangCl[1]}`;
  if (/ClangCL/i.test(compiler)) return 'ClangCL';
  const appleClang = compiler.match(/Apple clang.*?(\d+\.\d+\.\d+)/i);
  if (appleClang) return `Apple Clang ${appleClang[1]}`;
  const clang = compiler.match(/clang.*?(\d+\.\d+\.\d+)/i);
  if (clang) return `Clang ${clang[1]}`;
  return compiler.slice(0, 28);
}

function nodeMajor(meta) {
  if (meta.nodeMajor) return meta.nodeMajor;
  const m = String(meta.nodeVersion || '').match(/^v?(\d+)/);
  return m ? Number(m[1]) : 0;
}

function sizeLabel(bytes) {
  if (bytes >= 1 << 20) return (bytes >> 20) + 'MB';
  if (bytes >= 1 << 10) return (bytes >> 10) + 'KB';
  return bytes + 'B';
}

function fmtNs(v) {
  return v != null ? `${v.toFixed(1)}` : '-';
}

function fmtGbps(v) {
  return v != null ? `${v.toFixed(2)}` : '-';
}

function fmtRatio(a, b) {
  if (a == null || b == null || b <= 0) return '-';
  return `${(a / b).toFixed(2)}×`;
}

const jsonFiles = findJsonFiles(artifactsDir);
if (jsonFiles.length === 0) {
  console.error('No JSON files found in', artifactsDir);
  process.exit(1);
}

const benchmarks = jsonFiles.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
benchmarks.sort((a, b) => {
  const pa = platformRank(platformKey(a.metadata));
  const pb = platformRank(platformKey(b.metadata));
  if (pa !== pb) return pa - pb;
  return nodeMajor(a.metadata) - nodeMajor(b.metadata);
});

const allPlatforms = [...new Set(benchmarks.map((b) => platformKey(b.metadata)))].sort(
  (a, b) => platformRank(a) - platformRank(b)
);
const allNodeMajors = [...new Set(benchmarks.map((b) => nodeMajor(b.metadata)))].sort((a, b) => a - b);

const baselineVersion =
  (benchmarks.find((b) => b.metadata.baselineVersion) || {}).metadata?.baselineVersion || '2.1.2';

// Pick Node 24 LTS (or highest available per platform) for headline tables
function pickHeadlineBench(plat) {
  const candidates = benchmarks.filter((b) => platformKey(b.metadata) === plat);
  return candidates.find((b) => nodeMajor(b.metadata) === 24) || candidates[candidates.length - 1];
}

const headlineBenches = allPlatforms.map(pickHeadlineBench).filter(Boolean);

// ── README / Headline Markdown ──
let md = '## Benchmark Results\n\n';
md += `> Compiled consistently with Clang across all 8 prebuilt platforms (Node.js LTS headline; median of 5 runs). Baselines: published \`xxhash-addon@${baselineVersion}\` and built-in \`zlib.crc32\`.\n\n`;

md += '### Small-Key One-Shot Latency (32 B `Buffer`, ns/op — lower is better)\n\n';
md += `| Platform | Compiler | Node | XXH3.hashInt | XXH3.hash | XXH3.hashHex | v${baselineVersion} XXH3.hash | Speedup (hash / hashInt) | zlib.crc32 |\n`;
md += '|----------|----------|------|-------------:|----------:|-------------:|----------------:|-------------------------:|-----------:|\n';

for (const b of headlineBenches) {
  const plat = platformKey(b.metadata);
  const hl = b.headlineLatency || {};
  const hashSpeedup = fmtRatio(hl.baseline_xxh3_hash_ns, hl.xxh3_hash_ns);
  const intSpeedup = fmtRatio(hl.baseline_xxh3_hash_ns, hl.xxh3_hashInt_ns);
  const speedupCell = hashSpeedup !== '-' && intSpeedup !== '-' ? `${hashSpeedup} / ${intSpeedup}` : '-';
  md += `| ${platformLabel(plat)} | ${compilerShort(b.metadata.compiler)} | v${nodeMajor(b.metadata)} | ${fmtNs(hl.xxh3_hashInt_ns)} | ${fmtNs(hl.xxh3_hash_ns)} | ${fmtNs(hl.xxh3_hashHex_ns)} | ${fmtNs(hl.baseline_xxh3_hash_ns)} | ${speedupCell} | ${fmtNs(hl.zlib_crc32_ns)} |\n`;
}

md += '\n### Streaming Throughput (64 KB chunks, GB/s — higher is better)\n\n';
md += `| Platform | Compiler | Node | XXH32 | XXH64 | XXH3 | XXH128 | v${baselineVersion} XXH3 | zlib.crc32 |\n`;
md += '|----------|----------|------|------:|------:|-----:|-------:|------------:|-----------:|\n';

const tpCols = ['XXH32', 'XXH64', 'XXH3', 'XXH128', 'baseline.XXH3', 'zlib.crc32'];
for (const b of headlineBenches) {
  const plat = platformKey(b.metadata);
  const src = b.headlineThroughput || [];
  const vals = tpCols.map((name) => {
    const r = src.find((x) => x.name === name);
    return fmtGbps(r ? r.median_gbps : null);
  });
  md += `| ${platformLabel(plat)} | ${compilerShort(b.metadata.compiler)} | v${nodeMajor(b.metadata)} | ${vals.join(' | ')} |\n`;
}

md += `\n*Generated at ${new Date().toISOString()} with xxHash v0.8.4*\n`;

// ── Detailed Job Summary Tables ──
let detail = '';

// 1. Node.js Version Scaling Matrix (Node 18 / 20 / 22 / 24 / 26 across all 8 platforms)
if (allNodeMajors.length > 1) {
  detail += '\n## Node.js Version Scaling Across All Prebuilt Platforms\n\n';
  detail += '> Note: Official Node.js `win-arm64` binaries start at Node 20, and `zlib.crc32` was introduced in Node 20.15 / 22.2.\n\n';

  const nodeSpecs = [
    {
      title: 'XXH3.hashInt(32 B) Latency by Node Version (ns/op — lower is better)',
      extract: (b) => fmtNs((b.headlineLatency || {}).xxh3_hashInt_ns)
    },
    {
      title: 'XXH3.hash(32 B) Latency by Node Version (ns/op — lower is better)',
      extract: (b) => fmtNs((b.headlineLatency || {}).xxh3_hash_ns)
    },
    {
      title: 'XXH3 Streaming 64 KB Throughput by Node Version (GB/s — higher is better)',
      extract: (b) => {
        const r = (b.headlineThroughput || []).find((x) => x.name === 'XXH3');
        return fmtGbps(r ? r.median_gbps : null);
      }
    }
  ];

  for (const spec of nodeSpecs) {
    detail += `### ${spec.title}\n\n`;
    detail += '| Platform | Compiler |' + allNodeMajors.map((v) => ` Node ${v} |`).join('') + '\n';
    detail += '|----------|----------|' + allNodeMajors.map(() => '--------:|').join('') + '\n';
    for (const plat of allPlatforms) {
      const sample = pickHeadlineBench(plat);
      const cells = allNodeMajors.map((v) => {
        const b = benchmarks.find((x) => platformKey(x.metadata) === plat && nodeMajor(x.metadata) === v);
        return b ? spec.extract(b) : '—';
      });
      detail += `| ${platformLabel(plat)} | ${compilerShort(sample.metadata.compiler)} | ${cells.join(' | ')} |\n`;
    }
    detail += '\n';
  }
}

// 2. One-Shot Size Sweep (Latency 0 B -> 1 KB & Throughput 1 KB -> 16 MB)
const smallSizes = [0, 16, 32, 128, 240, 241, 1024];
const largeSizes = [1024, 4096, 16384, 65536, 262144, 1048576, 16777216];

detail += '## One-Shot Size Sweep (Node 24 LTS Headline)\n\n';
detail += '### Small-Input Latency (0 B → 1 KB, ns/op — highlights N-API floor & 240→241 B dispatch cliff)\n\n';
detail += '| Platform | Variant |' + smallSizes.map((s) => ` ${sizeLabel(s)} |`).join('') + '\n';
detail += '|----------|---------|' + smallSizes.map(() => '------:|').join('') + '\n';

for (const b of headlineBenches) {
  const plat = platformLabel(platformKey(b.metadata));
  for (const [label, key] of [
    ['XXH3.hashInt', 'XXH3.hashInt'],
    ['XXH3.hash', 'XXH3.hash'],
    [`v${baselineVersion} XXH3.hash`, 'baseline.XXH3.hash'],
    ['zlib.crc32', 'zlib.crc32']
  ]) {
    const cells = smallSizes.map((s) => {
      const r = (b.oneshot || []).find((x) => x.name === key && x.size_bytes === s);
      return fmtNs(r ? r.median_ns : null);
    });
    if (cells.some((c) => c !== '-')) {
      detail += `| ${plat} | ${label} | ${cells.join(' | ')} |\n`;
    }
  }
}

detail += '\n### Large-Input One-Shot Throughput (1 KB → 16 MB, GB/s — higher is better)\n\n';
detail += '| Platform | Variant |' + largeSizes.map((s) => ` ${sizeLabel(s)} |`).join('') + '\n';
detail += '|----------|---------|' + largeSizes.map(() => '------:|').join('') + '\n';

for (const b of headlineBenches) {
  const plat = platformLabel(platformKey(b.metadata));
  for (const [label, key] of [
    ['XXH3.hash', 'XXH3.hash'],
    ['XXH128.hash', 'XXH128.hash'],
    ['XXH64.hash', 'XXH64.hash'],
    ['XXH32.hash', 'XXH32.hash'],
    [`v${baselineVersion} XXH3.hash`, 'baseline.XXH3.hash'],
    ['zlib.crc32', 'zlib.crc32']
  ]) {
    const cells = largeSizes.map((s) => {
      const r = (b.oneshot || []).find((x) => x.name === key && x.size_bytes === s);
      return fmtGbps(r ? r.median_gbps : null);
    });
    if (cells.some((c) => c !== '-')) {
      detail += `| ${plat} | ${label} | ${cells.join(' | ')} |\n`;
    }
  }
}

// 3. Streaming Size Sweep
detail += '\n## Streaming Size Sweep (1 KB → 16 MB, GB/s — Node 24 LTS Headline)\n\n';
detail += '| Platform | Variant |' + largeSizes.map((s) => ` ${sizeLabel(s)} |`).join('') + '\n';
detail += '|----------|---------|' + largeSizes.map(() => '------:|').join('') + '\n';

for (const b of headlineBenches) {
  const plat = platformLabel(platformKey(b.metadata));
  for (const [label, key] of [
    ['XXH32', 'XXH32'],
    ['XXH64', 'XXH64'],
    ['XXH3', 'XXH3'],
    ['XXH128', 'XXH128'],
    [`v${baselineVersion} XXH3`, 'baseline.XXH3'],
    ['zlib.crc32', 'zlib.crc32']
  ]) {
    const cells = largeSizes.map((s) => {
      const r = (b.streaming || []).find((x) => x.name === key && x.size_bytes === s);
      return fmtGbps(r ? r.median_gbps : null);
    });
    if (cells.some((c) => c !== '-')) {
      detail += `| ${plat} | ${label} | ${cells.join(' | ')} |\n`;
    }
  }
}

// 4. API, Seed/Secret, and Streaming Lifecycle Overhead
const apiNames = [
  'XXH32.hashInt(32B)',
  'XXH64.hashInt(32B)',
  'XXH128.hashInt(32B)',
  'XXH3.hashHex(32B)',
  'baseline.XXH3.hashHex(32B)',
  'XXH3.withSeed(42n).hashInt(32B)',
  'fresh XXH3.withSeed(i).hashInt(32B)',
  'XXH3.withSecret.hashInt(32B)',
  'XXH3.withSecretAndSeed.hashInt(32B)',
  'h3.update(32B)',
  'baseline.h3.update(32B)',
  'new XXH3(seed).update(32B).digest()',
  'baseline.new XXH3(seed).update(32B).digest()',
  'h3.reset().update(32B).digest()',
  'baseline.h3.reset().update(32B).digest()',
  'h3.reset().update(32B).digestInt()',
  'h3.clone()'
];

detail += '\n## API, Seed/Secret & Streaming Lifecycle Overhead (ns/op — Node 24 LTS Headline)\n\n';
detail += '| Operation |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-----------|' + headlineBenches.map(() => '------:|').join('') + '\n';

for (const op of apiNames) {
  const cells = headlineBenches.map((b) => {
    const r = (b.apiOverhead || []).find((x) => x.name === op);
    return fmtNs(r ? r.median_ns : null);
  });
  if (cells.some((c) => c !== '-')) {
    detail += `| \`${op}\` | ${cells.join(' | ')} |\n`;
  }
}

// 5. Input Types (Binary Views at 32 B & 64 KB)
detail += '\n## Binary Input-Type Overhead (`XXH3.hashInt`, Node 24 LTS Headline)\n\n';
detail += '### 32 B Latency (ns/op)\n\n';
const binTypes = [
  'XXH3.hashInt(Buffer)',
  'XXH3.hashInt(Uint8Array)',
  'XXH3.hashInt(Uint8Array(offset))',
  'XXH3.hashInt(Int32Array)',
  'XXH3.hashInt(DataView)',
  'XXH3.hashInt(ArrayBuffer)',
  'XXH3.hashInt(SharedArrayBuffer)',
  'zlib.crc32(Uint8Array)'
];
detail += '| Input Type |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|------------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const t of binTypes) {
  const cells = headlineBenches.map((b) => {
    const r = (b.inputTypes || []).find((x) => x.category === 'binary_32B' && x.name === t);
    return fmtNs(r ? r.median_ns : null);
  });
  if (cells.some((c) => c !== '-')) {
    detail += `| \`${t}\` | ${cells.join(' | ')} |\n`;
  }
}

detail += '\n### 64 KB Throughput (GB/s)\n\n';
detail += '| Input Type |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|------------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const t of binTypes) {
  const cells = headlineBenches.map((b) => {
    const r = (b.inputTypes || []).find((x) => x.category === 'binary_64KB' && x.name === t);
    return fmtGbps(r ? r.median_gbps : null);
  });
  if (cells.some((c) => c !== '-')) {
    detail += `| \`${t}\` | ${cells.join(' | ')} |\n`;
  }
}

// 6. 3-Tier UTF-8 String Hashing
detail += '\n## 3-Tier UTF-8 String Hashing (ns/op — Node 24 LTS Headline)\n\n';
const stringOps = [
  'XXH3.hashInt(str16_ascii (T1 stack))',
  'baseline.XXH3.hash(Buffer.from(str16_ascii (T1 stack)))',
  'zlib.crc32(str16_ascii (T1 stack))',
  'XXH3.hashInt(str31_ascii (T1 max))',
  'XXH3.hashInt(ConsString template)',
  'baseline.XXH3.hash(Buffer.from(ConsString))',
  'XXH3.hashInt(str32_ascii (T2 scratch))',
  'baseline.XXH3.hash(Buffer.from(str32_ascii (T2 scratch)))',
  'zlib.crc32(str32_ascii (T2 scratch))',
  'XXH3.hashInt(str1k_ascii (T2 scratch))',
  'baseline.XXH3.hash(Buffer.from(str1k_ascii (T2 scratch)))',
  'zlib.crc32(str1k_ascii (T2 scratch))',
  'XXH3.hashInt(str1k_utf8 (T2 multibyte))',
  'baseline.XXH3.hash(Buffer.from(str1k_utf8 (T2 multibyte)))',
  'XXH3.hashInt(str32k_ascii (T2 large))',
  'baseline.XXH3.hash(Buffer.from(str32k_ascii (T2 large)))',
  'XXH3.hashInt(str128k_ascii (T3 C-direct))',
  'baseline.XXH3.hash(Buffer.from(str128k_ascii (T3 C-direct)))',
  'zlib.crc32(str128k_ascii (T3 C-direct))'
];
detail += '| String Case |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-------------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const op of stringOps) {
  const cells = headlineBenches.map((b) => {
    const r = (b.inputTypes || []).find((x) => x.category === 'string' && x.name === op);
    return fmtNs(r ? r.median_ns : null);
  });
  if (cells.some((c) => c !== '-')) {
    detail += `| \`${op}\` | ${cells.join(' | ')} |\n`;
  }
}

// 7. Async hashStream (16 MB via Node Readable)
detail += '\n## Async `hashStream` Throughput (16 MB via Node `Readable`, GB/s — Node 24 LTS Headline)\n\n';
const streamOps = [
  'XXH3.hashStream(1KB x 16384)',
  'XXH3.hashStreamInt(1KB x 16384)',
  'XXH3.hashStream(64KB x 256)',
  'XXH3.hashStreamInt(64KB x 256)'
];
detail += '| Stream Case |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-------------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const op of streamOps) {
  const cells = headlineBenches.map((b) => {
    const r = (b.streamAsync || []).find((x) => x.name === op);
    return fmtGbps(r ? r.median_gbps : null);
  });
  if (cells.some((c) => c !== '-')) {
    detail += `| \`${op}\` | ${cells.join(' | ')} |\n`;
  }
}

fs.appendFileSync(outputFile, md + detail, 'utf8');
console.log('Summary written to', outputFile);
console.log(md);

if (readmePath) {
  const START_MARKER = '<!-- BENCHMARK_RESULTS_START -->';
  const END_MARKER = '<!-- BENCHMARK_RESULTS_END -->';

  const readme = fs.readFileSync(readmePath, 'utf8');
  const startIdx = readme.indexOf(START_MARKER);
  const endIdx = readme.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1) {
    console.error('README markers not found, skipping README update');
  } else {
    const before = readme.slice(0, startIdx + START_MARKER.length);
    const after = readme.slice(endIdx);
    fs.writeFileSync(readmePath, before + '\n' + md + '\n' + after, 'utf8');
    console.log('README updated at', readmePath);
  }
}
