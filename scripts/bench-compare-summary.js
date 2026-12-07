'use strict';

const fs = require('node:fs');
const path = require('node:path');

function findCompareJsonFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findCompareJsonFiles(full));
    } else if (entry.name === 'bench-compare-results.json' || entry.name === 'bench-compare-napi-results.json') {
      results.push(full);
    }
  }
  return results;
}

function fmtRatio(v) {
  if (v == null || Number.isNaN(v)) return '—';
  const mark = v >= 1.0 ? '' : ' ⚠️';
  return `${v.toFixed(2)}×${mark}`;
}

function fmtNs(v) {
  if (v == null || Number.isNaN(v)) return '—';
  if (v >= 1000) return `${(v / 1000).toFixed(2)} µs`;
  return `${v.toFixed(1)} ns`;
}

function fmtDelta(v) {
  if (v == null || Number.isNaN(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(1)} ns`;
}

function shortCompiler(c) {
  if (!c) return 'default';
  if (/clang-cl|ClangCL/i.test(c)) {
    const m = c.match(/(\d+\.\d+\.\d+)/);
    return m ? `ClangCL ${m[1]}` : 'ClangCL';
  }
  if (/Apple clang/i.test(c)) {
    const m = c.match(/version\s+(\d+\.\d+\.\d+)/);
    return m ? `Apple Clang ${m[1]}` : 'Apple Clang';
  }
  if (/clang/i.test(c)) {
    const m = c.match(/version\s+(\d+\.\d+\.\d+)/);
    return m ? `Clang ${m[1]}` : 'Clang';
  }
  if (/gcc/i.test(c)) {
    const m = c.match(/(\d+\.\d+\.\d+)\s*$/);
    return m ? `GCC ${m[1]}` : 'GCC';
  }
  return c.slice(0, 28);
}

function sortKey(meta) {
  return `${meta.os_label}|${shortCompiler(meta.compiler)}|${String(meta.node_major).padStart(3, '0')}`;
}

function renderEngineSection(lines, title, reports) {
  reports.sort((a, b) => sortKey(a.meta).localeCompare(sortKey(b.meta)));

  lines.push(`\n## ${title}: \`xxh3.hash()\` vs Built-in \`zlib.crc32()\` — Buffer Payload Sizes\n`);
  lines.push('Ratio = `crc32_ns / xxh3_ns` (**> 1.00× means `xxh3` beats `zlib.crc32`**).\n');

  const sizeLabels = ['0B', '16B', '32B', '64B', '240B', '256B', '1KB', '4KB', '16KB', '64KB', '256KB', '1MB'];
  lines.push(`| Platform | Compiler | Node | Engine | ${sizeLabels.join(' | ')} | All Beat CRC32? |`);
  lines.push(`|---|---|---|---|${sizeLabels.map(() => '---:').join('|')}|:---:|`);
  for (const r of reports) {
    const byLabel = new Map(r.sizes.map((s) => [s.label, s]));
    const cells = sizeLabels.map((l) => fmtRatio(byLabel.get(l)?.vs_crc32));
    const status = r.meta.all_sizes_beat_crc32 ? '✅' : '⚠️';
    lines.push(
      `| ${r.meta.os_label} | ${shortCompiler(r.meta.compiler)} | ${r.meta.node} | ${r.meta.engine} | ${cells.join(' | ')} | ${status} |`
    );
  }

  lines.push(`\n### ${title}: Implementation Overhead vs Raw C (\`xxh3.hash() - raw C\`, ns/op)\n`);
  const ohSizes = ['0B', '16B', '32B', '64B', '256B', '1KB', '64KB', '1MB'];
  lines.push(`| Platform | Compiler | Node | ${ohSizes.map((l) => `${l} (addon / C / Δ)`).join(' | ')} |`);
  lines.push(`|---|---|---|${ohSizes.map(() => '---:').join('|')}|`);
  for (const r of reports) {
    const byLabel = new Map(r.sizes.map((s) => [s.label, s]));
    const cells = ohSizes.map((l) => {
      const s = byLabel.get(l);
      if (!s) return '—';
      return `${fmtNs(s.xxh3_ns)} / ${fmtNs(s.rawC_ns)} / ${fmtDelta(s.delta_ns)}`;
    });
    lines.push(`| ${r.meta.os_label} | ${shortCompiler(r.meta.compiler)} | ${r.meta.node} | ${cells.join(' | ')} |`);
  }

  lines.push(`\n### ${title}: \`xxh3.hash()\` vs \`zlib.crc32()\` — Across Input Types\n`);
  const typeLabels = [
    'Buffer 64B',
    'Uint8Array 64B',
    'Int32Array 64B',
    'DataView 64B',
    'ASCII str 0B',
    'ASCII str 16B',
    'ASCII str 256B',
    'ASCII str 1KB',
    'ASCII str 128KB',
    'Latin1 str 64B',
    'UTF-16 str 64ch',
    'Fresh ConsStr 64B',
  ];
  lines.push(`| Platform | Compiler | Node | ${typeLabels.join(' | ')} |`);
  lines.push(`|---|---|---|${typeLabels.map(() => '---:').join('|')}|`);
  for (const r of reports) {
    const byLabel = new Map((r.input_types || []).map((t) => [t.label, t]));
    const cells = typeLabels.map((l) => fmtRatio(byLabel.get(l)?.vs_crc32));
    lines.push(`| ${r.meta.os_label} | ${shortCompiler(r.meta.compiler)} | ${r.meta.node} | ${cells.join(' | ')} |`);
  }

  lines.push(`\n### ${title}: All 4 Algorithms vs Raw C @ 32B & 64KB (addon / raw C)\n`);
  lines.push('| Platform | Compiler | Node | XXH32 32B | XXH64 32B | XXH3 32B | XXH128 32B (hash / into) | XXH3 64KB |');
  lines.push('|---|---|---|---:|---:|---:|---:|---:|');
  for (const r of reports) {
    const a32 = (r.algorithms || []).find((x) => x.size === 32);
    const a64k = (r.algorithms || []).find((x) => x.size === 65536);
    if (!a32 || !a64k) continue;
    lines.push(
      `| ${r.meta.os_label} | ${shortCompiler(r.meta.compiler)} | ${r.meta.node} | ` +
      `${fmtNs(a32.xxh32_ns)} / ${fmtNs(a32.xxh32_rawC_ns)} | ` +
      `${fmtNs(a32.xxh64_ns)} / ${fmtNs(a32.xxh64_rawC_ns)} | ` +
      `${fmtNs(a32.xxh3_ns)} / ${fmtNs(a32.xxh3_rawC_ns)} | ` +
      `${fmtNs(a32.xxh128_ns)} / ${fmtNs(a32.xxh128_into_ns)} (C: ${fmtNs(a32.xxh128_rawC_ns)}) | ` +
      `${fmtNs(a64k.xxh3_ns)} / ${fmtNs(a64k.xxh3_rawC_ns)} |`
    );
  }
}

function generateCompareMarkdown(reports) {
  const v8Reports = reports.filter((r) => r.meta.engine !== 'napi');
  const napiReports = reports.filter((r) => r.meta.engine === 'napi');

  const lines = [];
  if (v8Reports.length > 0) {
    renderEngineSection(lines, 'V8 Fast API', v8Reports);
  }
  if (napiReports.length > 0) {
    renderEngineSection(lines, 'N-API v8 Fallback', napiReports);
  }

  if (v8Reports.length > 0 && napiReports.length > 0) {
    const napiByKey = new Map(napiReports.map((r) => [sortKey(r.meta), r]));
    lines.push('\n## V8 Fast API vs N-API v8 Head-to-Head (`v8 / napi`, ratio = `napi / v8`)\n');
    const cols = ['16B', '64B', '1KB', '64KB', '1MB', 'ASCII 16B', 'ASCII 1KB', 'UTF-16 64ch', 'update 32B', 'Stream 64KB (GB/s)'];
    lines.push(`| Platform | Compiler | Node | ${cols.join(' | ')} |`);
    lines.push(`|---|---|---|${cols.map(() => '---:').join('|')}|`);
    for (const v8 of v8Reports) {
      const napi = napiByKey.get(sortKey(v8.meta));
      if (!napi) continue;
      const v8Sizes = new Map(v8.sizes.map((s) => [s.label, s.xxh3_ns]));
      const napiSizes = new Map(napi.sizes.map((s) => [s.label, s.xxh3_ns]));
      const v8Types = new Map((v8.input_types || []).map((t) => [t.label, t.xxh3_ns]));
      const napiTypes = new Map((napi.input_types || []).map((t) => [t.label, t.xxh3_ns]));
      const pair = (a, b) => {
        if (a == null || b == null || a <= 0) return '—';
        return `${fmtNs(a)} / ${fmtNs(b)} (${(b / a).toFixed(2)}×)`;
      };
      const streamCell =
        v8.streaming_64kb && napi.streaming_64kb
          ? `${v8.streaming_64kb.xxh3_gbps.toFixed(1)} / ${napi.streaming_64kb.xxh3_gbps.toFixed(1)}`
          : '—';
      const cells = [
        pair(v8Sizes.get('16B'), napiSizes.get('16B')),
        pair(v8Sizes.get('64B'), napiSizes.get('64B')),
        pair(v8Sizes.get('1KB'), napiSizes.get('1KB')),
        pair(v8Sizes.get('64KB'), napiSizes.get('64KB')),
        pair(v8Sizes.get('1MB'), napiSizes.get('1MB')),
        pair(v8Types.get('ASCII str 16B'), napiTypes.get('ASCII str 16B')),
        pair(v8Types.get('ASCII str 1KB'), napiTypes.get('ASCII str 1KB')),
        pair(v8Types.get('UTF-16 str 64ch'), napiTypes.get('UTF-16 str 64ch')),
        pair(v8.hot_paths_32b?.update_xxh3_ns, napi.hot_paths_32b?.update_xxh3_ns),
        streamCell,
      ];
      lines.push(`| ${v8.meta.os_label} | ${shortCompiler(v8.meta.compiler)} | ${v8.meta.node} | ${cells.join(' | ')} |`);
    }
  }

  return lines.join('\n') + '\n';
}

if (require.main === module) {
  const [artifactsDir, summaryFile] = process.argv.slice(2);
  if (!artifactsDir) {
    console.error('Usage: node scripts/bench-compare-summary.js <artifacts-dir> [summary-md-file]');
    process.exit(1);
  }
  const files = findCompareJsonFiles(artifactsDir);
  if (files.length === 0) {
    console.log('No bench-compare-*.json files found.');
    process.exit(0);
  }
  const reports = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  const md = generateCompareMarkdown(reports);
  if (summaryFile) {
    fs.appendFileSync(summaryFile, md, 'utf8');
  } else {
    process.stdout.write(md);
  }
}

module.exports = { generateCompareMarkdown };
