'use strict';

const fs = require('fs');
const path = require('path');

// Usage:
//   node benchmark-summary.js <artifacts-dir> <output-file>
//     [--markdown-out <path>] [--readme <readme-path>] [--charts-dir <dir>]
//     [--compare <prev-artifacts-dir>] [--fail-on-regression <pct>]
//     [--require-full-matrix] [--require-baseline-version <ver>]
const rawArgs = process.argv.slice(2);
const positional = [];
let readmePath = null;
let chartsDir = null;
let markdownOutPath = null;
let compareDir = null;
let failOnRegressionPct = null;
let requireFullMatrix = false;
let requireBaselineVersion = null;

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === '--readme') readmePath = rawArgs[++i];
  else if (arg === '--charts-dir') chartsDir = rawArgs[++i];
  else if (arg === '--markdown-out') markdownOutPath = rawArgs[++i];
  else if (arg === '--compare') compareDir = rawArgs[++i];
  else if (arg === '--fail-on-regression') failOnRegressionPct = Number(rawArgs[++i]);
  else if (arg === '--require-full-matrix') requireFullMatrix = true;
  else if (arg === '--require-baseline-version') requireBaselineVersion = rawArgs[++i];
  else positional.push(arg);
}

const artifactsDir = positional[0];
const outputFile = positional[1];

if (!artifactsDir || !outputFile) {
  console.error(
    'Usage: node benchmark-summary.js <artifacts-dir> <output-file> [--markdown-out <path>] [--readme <readme-path>] [--charts-dir <dir>] [--compare <prev-dir>] [--fail-on-regression <pct>] [--require-full-matrix] [--require-baseline-version <ver>]'
  );
  process.exit(1);
}

const REPO_RAW_BASE = 'https://raw.githubusercontent.com/ktrongnhan/xxhash-addon/master/';
const LOW_VARIANCE_IQR_MAX = 8;
const ALGORITHMS = ['xxh32', 'xxh64', 'xxh3', 'xxh128'];
const ALGO_DISPLAY = { xxh32: 'XXH32', xxh64: 'XXH64', xxh3: 'XXH3', xxh128: 'XXH128', crc32: 'CRC32' };
const EXPECTED_NODE_MAJORS = [18, 20, 22, 24, 26];
const REQUIRED_BASELINE_SUITES = ['oneshot', 'streaming', 'workloads', 'stream_async'];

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
    if (entry.isDirectory()) files.push(...findJsonFiles(fullPath));
    else if (entry.name.endsWith('.json')) files.push(fullPath);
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

function compilerSummary(benches) {
  const labels = benches.map((b) => compilerShort(b.metadata.compiler));
  if (labels.length > 0 && labels.every((c) => /clang/i.test(c))) {
    return `Compiled consistently with Clang across all ${benches.length} prebuilt platforms`;
  }
  return `Measured across ${benches.length} platform(s)`;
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

function fmtNs(entry, markNoisy = true) {
  if (!entry || entry.median_ns == null) return '-';
  return `${entry.median_ns.toFixed(1)}${markNoisy && entry.noisy ? '⚠' : ''}`;
}

function fmtGbps(entry, markNoisy = true) {
  if (!entry || entry.median_gbps == null) return '-';
  return `${entry.median_gbps.toFixed(2)}${markNoisy && entry.noisy ? '⚠' : ''}`;
}

function fmtRatio(baseEntry, curEntry) {
  if (!baseEntry || !curEntry || curEntry.median_ns <= 0) return '-';
  return `${(baseEntry.median_ns / curEntry.median_ns).toFixed(2)}×`;
}

function renderTable(headers, alignments, rows) {
  const sep = alignments.map((a) => (a === 'r' ? '------:' : '-------'));
  let out = `| ${headers.join(' | ')} |\n|${sep.map((s) => ` ${s} `).join('|')}|\n`;
  for (const row of rows) {
    out += `| ${row.join(' | ')} |\n`;
  }
  return out;
}

// ── Zero-Dependency SVG Chart Generation (GitHub + npmjs.com compatible) ──
const SVG_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const SVG_COLORS = {
  bg: '#ffffff',
  border: '#e2e8f0',
  stripe: '#f8fafc',
  grid: '#e2e8f0',
  axis: '#cbd5e1',
  text: '#0f172a',
  subtext: '#475569',
  muted: '#64748b',
  current: '#2563eb',
  baseline: '#64748b',
  crc32: '#f59e0b'
};

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function niceScale(maxVal, targetTicks = 4) {
  if (!Number.isFinite(maxVal) || maxVal <= 0) {
    return { max: 10, step: 2.5, ticks: [0, 2.5, 5, 7.5, 10] };
  }
  const rawStep = maxVal / targetTicks;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step =
    (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 3 ? 3 : norm <= 5 ? 5 : 10) * mag;
  const max = Math.ceil(maxVal / step) * step;
  const ticks = [];
  for (let v = 0; v <= max + step * 1e-6; v += step) {
    ticks.push(Math.round(v * 1000) / 1000);
  }
  return { max, step, ticks };
}

function headlineNodeTitle(benches) {
  const majors = [...new Set(benches.map((b) => nodeMajor(b.metadata)).filter(Boolean))];
  if (majors.length === 1) {
    const m = majors[0];
    return m % 2 === 0 ? `Node ${m} LTS` : `Node v${m}`;
  }
  return 'Node.js';
}

function pushSvgCardHeader(lines, { width, height, padX, idPrefix, title, desc, subtitle, extraStyles }) {
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="${idPrefix}-title ${idPrefix}-desc">`);
  lines.push(`  <title id="${idPrefix}-title">${escapeXml(title)}</title>`);
  lines.push(`  <desc id="${idPrefix}-desc">${escapeXml(desc)}</desc>`);
  lines.push('  <style>');
  lines.push(`    text { font-family: ${SVG_FONT}; }`);
  lines.push(`    .title { font-size: 15.5px; font-weight: 700; fill: ${SVG_COLORS.text}; }`);
  lines.push(`    .sub { font-size: 11.5px; fill: ${SVG_COLORS.subtext}; }`);
  lines.push(`    .foot { font-size: 10.5px; fill: ${SVG_COLORS.muted}; }`);
  for (const s of extraStyles) lines.push(`    ${s}`);
  lines.push('  </style>');
  lines.push(`  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="12" fill="${SVG_COLORS.bg}" stroke="${SVG_COLORS.border}" />`);
  lines.push(`  <text x="${padX}" y="30" class="title">${escapeXml(title)}</text>`);
  lines.push(`  <text x="${padX}" y="49" class="sub">${escapeXml(subtitle)}</text>`);
}

function pushSvgRowStripes(lines, rowCount, { padX, width, plotTop, rowH }) {
  for (let idx = 0; idx < rowCount; idx += 2) {
    lines.push(`  <rect x="${padX - 4}" y="${plotTop + idx * rowH}" width="${width - (padX - 4) * 2}" height="${rowH}" rx="4" fill="${SVG_COLORS.stripe}" />`);
  }
}

function pushSvgVerticalGrid(lines, scale, xPos, { plotTop, plotBottom, unit }) {
  for (const t of scale.ticks) {
    const x = xPos(t);
    const isZero = t === 0;
    lines.push(`  <line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotBottom}" stroke="${isZero ? SVG_COLORS.axis : SVG_COLORS.grid}" stroke-width="1"${isZero ? '' : ' stroke-dasharray="3 3"'} />`);
    const tickLabel = t === scale.max ? `${t} ${unit}` : String(t);
    lines.push(`  <text x="${x.toFixed(1)}" y="${plotBottom + 16}" text-anchor="middle" class="tick">${escapeXml(tickLabel)}</text>`);
  }
}

function buildStreamingChartSvg(benches, baseVer, measuredRuns, xxhashVer) {
  const rows = benches
    .map((b) => ({
      platform: platformLabel(platformKey(b.metadata)),
      cur: findEntry(b, 'streaming', 'stream_32mb_64KB', 'current', 'xxh3', 'stream_buffer'),
      base: findEntry(b, 'streaming', 'stream_32mb_64KB', 'baseline', 'xxh3', 'stream_buffer'),
      crc: findEntry(b, 'streaming', 'stream_32mb_64KB', 'zlib', 'crc32', 'stream_int')
    }))
    .filter((r) => r.cur && r.cur.median_gbps != null)
    .sort((a, b) => (b.cur?.median_gbps || 0) - (a.cur?.median_gbps || 0));

  const maxVal = Math.max(1, ...rows.flatMap((r) => [r.cur?.median_gbps || 0, r.base?.median_gbps || 0, r.crc?.median_gbps || 0]));
  const scale = niceScale(maxVal, 4);
  const nodeTitle = headlineNodeTitle(benches);

  const width = 860, padX = 20, labelX = 160, plotX = 172, plotW = 582, plotTop = 94, rowH = 44;
  const plotBottom = plotTop + Math.max(rowH, rows.length * rowH);
  const height = plotBottom + 54;
  const xPos = (v) => plotX + (v / scale.max) * plotW;

  const lines = [];
  pushSvgCardHeader(lines, {
    width, height, padX, idPrefix: 'stream',
    title: `32 MB Distinct-Chunk Streaming Throughput (${nodeTitle})`,
    desc: `Horizontal grouped bar chart comparing XXH3 streaming throughput against xxhash-addon v${baseVer} and Node.js built-in zlib.crc32 across ${rows.length} prebuilt platforms in GB/s (higher is better).`,
    subtitle: `64 KB × 512 distinct chunks (no L1 cache replay) · GB/s — higher is better · ⚠ = IQR > ${LOW_VARIANCE_IQR_MAX}%`,
    extraStyles: [
      `.leg { font-size: 11.5px; font-weight: 500; fill: ${SVG_COLORS.text}; }`,
      `.plat { font-size: 12px; font-weight: 500; fill: ${SVG_COLORS.text}; }`,
      `.val-main { font-size: 11px; font-weight: 700; fill: ${SVG_COLORS.text}; }`,
      `.val-sub { font-size: 10.5px; font-weight: 500; fill: ${SVG_COLORS.subtext}; }`,
      `.tick { font-size: 10.5px; fill: ${SVG_COLORS.muted}; }`
    ]
  });

  for (const item of [
    { label: 'XXH3', color: SVG_COLORS.current, x: padX },
    { label: `v${baseVer} XXH3`, color: SVG_COLORS.baseline, x: padX + 82 },
    { label: 'zlib.crc32', color: SVG_COLORS.crc32, x: padX + 198 }
  ]) {
    lines.push(`  <rect x="${item.x}" y="62" width="11" height="11" rx="2.5" fill="${item.color}" />`);
    lines.push(`  <text x="${item.x + 16}" y="71.5" class="leg">${escapeXml(item.label)}</text>`);
  }

  pushSvgRowStripes(lines, rows.length, { padX, width, plotTop, rowH });
  pushSvgVerticalGrid(lines, scale, xPos, { plotTop, plotBottom, unit: 'GB/s' });

  rows.forEach((r, idx) => {
    const rowY = plotTop + idx * rowH;
    lines.push(`  <text x="${labelX}" y="${rowY + 25.5}" text-anchor="end" class="plat">${escapeXml(r.platform)}</text>`);
    for (const b of [
      { entry: r.cur, y: rowY + 5, h: 11, fill: SVG_COLORS.current, cls: 'val-main', unit: ' GB/s' },
      { entry: r.base, y: rowY + 18, h: 9.5, fill: SVG_COLORS.baseline, cls: 'val-sub', unit: '' },
      { entry: r.crc, y: rowY + 29.5, h: 9.5, fill: SVG_COLORS.crc32, cls: 'val-sub', unit: '' }
    ]) {
      if (!b.entry || b.entry.median_gbps == null) continue;
      const bw = Math.max(2, (b.entry.median_gbps / scale.max) * plotW);
      lines.push(`  <rect x="${plotX}" y="${b.y}" width="${bw.toFixed(1)}" height="${b.h}" rx="2.5" fill="${b.fill}" />`);
      lines.push(`  <text x="${(plotX + bw + 6).toFixed(1)}" y="${(b.y + b.h - 1.5).toFixed(1)}" class="${b.cls}">${escapeXml(`${b.entry.median_gbps.toFixed(2)}${b.entry.noisy ? '⚠' : ''}${b.unit}`)}</text>`);
    }
  });

  lines.push(`  <text x="${padX}" y="${height - 14}" class="foot">${escapeXml(`${compilerSummary(benches)} · Median of ${measuredRuns} interleaved rounds with GC barriers · xxHash v${xxhashVer}`)}</text>`);
  lines.push('</svg>\n');
  return lines.join('\n');
}

function buildLatencyChartSvg(benches, baseVer, measuredRuns, avgBytesLabel, xxhashVer) {
  const rows = benches
    .map((b) => ({
      platform: platformLabel(platformKey(b.metadata)),
      intCur: findEntry(b, 'workloads', 'mixed_keys_buf_int_out', 'current', 'xxh3', 'int'),
      intCrc: findEntry(b, 'workloads', 'mixed_keys_buf_int_out', 'zlib', 'crc32', 'int'),
      bufCur: findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'current', 'xxh3', 'buffer'),
      bufBase: findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'baseline', 'xxh3', 'buffer')
    }))
    .filter((r) => (r.intCur && r.intCur.median_ns != null) || (r.bufCur && r.bufCur.median_ns != null))
    .sort((a, b) => (a.intCur?.median_ns || a.bufCur?.median_ns || 0) - (b.intCur?.median_ns || b.bufCur?.median_ns || 0));

  const scaleA = niceScale(Math.max(1, ...rows.flatMap((r) => [r.intCur?.median_ns || 0, r.intCrc?.median_ns || 0])), 3);
  const scaleB = niceScale(Math.max(1, ...rows.flatMap((r) => [r.bufCur?.median_ns || 0, r.bufBase?.median_ns || 0])), 4);
  const nodeTitle = headlineNodeTitle(benches);

  const width = 860, padX = 20, labelX = 158;
  const panelAX = 170, panelAW = 236, dividerX = 496, panelBX = 512, panelBW = 232;
  const plotTop = 112, rowH = 38;
  const plotBottom = plotTop + Math.max(rowH, rows.length * rowH);
  const height = plotBottom + 54;
  const xA = (v) => panelAX + (v / scaleA.max) * panelAW;
  const xB = (v) => panelBX + (v / scaleB.max) * panelBW;

  const lines = [];
  pushSvgCardHeader(lines, {
    width, height, padX, idPrefix: 'lat',
    title: `Mixed Real-World Keys Latency (${nodeTitle})`,
    desc: `Two-panel horizontal bar chart comparing XXH3 one-shot latency on 1,024 distinct mixed real-world keys against zlib.crc32 (integer output) and xxhash-addon v${baseVer} (buffer output) across ${rows.length} prebuilt platforms in nanoseconds per operation (lower is better).`,
    subtitle: `1,024 distinct keys (${avgBytesLabel}: IDs, UUIDs, tokens, URLs) · ns/op — lower is better · ⚠ = IQR > ${LOW_VARIANCE_IQR_MAX}%`,
    extraStyles: [
      `.panel { font-size: 12px; font-weight: 700; fill: ${SVG_COLORS.text}; }`,
      `.leg { font-size: 11px; font-weight: 500; fill: ${SVG_COLORS.subtext}; }`,
      `.plat { font-size: 11.8px; font-weight: 500; fill: ${SVG_COLORS.text}; }`,
      `.val-main { font-size: 10.5px; font-weight: 700; fill: ${SVG_COLORS.text}; }`,
      `.val-speedup { font-size: 10.5px; font-weight: 600; fill: ${SVG_COLORS.current}; }`,
      `.val-sub { font-size: 10.2px; font-weight: 500; fill: ${SVG_COLORS.subtext}; }`,
      `.tick { font-size: 10.2px; fill: ${SVG_COLORS.muted}; }`
    ]
  });

  // Panel headers & legends
  lines.push(`  <text x="${panelAX}" y="76" class="panel">Integer Output (zero Buffer alloc)</text>`);
  lines.push(`  <rect x="${panelAX}" y="86" width="10" height="10" rx="2" fill="${SVG_COLORS.current}" />`);
  lines.push(`  <text x="${panelAX + 15}" y="95" class="leg">XXH3.hashInt</text>`);
  lines.push(`  <rect x="${panelAX + 106}" y="86" width="10" height="10" rx="2" fill="${SVG_COLORS.crc32}" />`);
  lines.push(`  <text x="${panelAX + 121}" y="95" class="leg">zlib.crc32</text>`);

  lines.push(`  <text x="${panelBX}" y="76" class="panel">Buffer Output (canonical 8-byte)</text>`);
  lines.push(`  <rect x="${panelBX}" y="86" width="10" height="10" rx="2" fill="${SVG_COLORS.current}" />`);
  lines.push(`  <text x="${panelBX + 15}" y="95" class="leg">XXH3.hash</text>`);
  lines.push(`  <rect x="${panelBX + 90}" y="86" width="10" height="10" rx="2" fill="${SVG_COLORS.baseline}" />`);
  lines.push(`  <text x="${panelBX + 105}" y="95" class="leg">${escapeXml(`v${baseVer} XXH3.hash`)}</text>`);

  pushSvgRowStripes(lines, rows.length, { padX, width, plotTop, rowH });
  lines.push(`  <line x1="${dividerX}" y1="68" x2="${dividerX}" y2="${plotBottom + 20}" stroke="${SVG_COLORS.border}" stroke-width="1" />`);
  pushSvgVerticalGrid(lines, scaleA, xA, { plotTop, plotBottom, unit: 'ns' });
  pushSvgVerticalGrid(lines, scaleB, xB, { plotTop, plotBottom, unit: 'ns' });

  const drawBar = (px, pw, scaleMax, y, h, fill, entry, cls, speedup = '') => {
    if (!entry || entry.median_ns == null) return;
    const bw = Math.max(2, (entry.median_ns / scaleMax) * pw);
    const val = `${entry.median_ns.toFixed(1)}${entry.noisy ? '⚠' : ''} ns`;
    const sp = speedup ? `<tspan class="val-speedup">${escapeXml(speedup)}</tspan>` : '';
    lines.push(`  <rect x="${px}" y="${y}" width="${bw.toFixed(1)}" height="${h}" rx="2.5" fill="${fill}" />`);
    lines.push(`  <text x="${(px + bw + 5).toFixed(1)}" y="${(y + h - 2).toFixed(1)}" class="${cls}">${escapeXml(val)}${sp}</text>`);
  };

  rows.forEach((r, idx) => {
    const rowY = plotTop + idx * rowH;
    lines.push(`  <text x="${labelX}" y="${rowY + 22.5}" text-anchor="end" class="plat">${escapeXml(r.platform)}</text>`);
    drawBar(panelAX, panelAW, scaleA.max, rowY + 6, 11, SVG_COLORS.current, r.intCur, 'val-main');
    drawBar(panelAX, panelAW, scaleA.max, rowY + 20, 10, SVG_COLORS.crc32, r.intCrc, 'val-sub');
    const ratioStr =
      r.bufCur && r.bufBase && r.bufBase.median_ns > 0 && r.bufCur.median_ns > 0
        ? ` (${(r.bufBase.median_ns / r.bufCur.median_ns).toFixed(1)}×)`
        : '';
    drawBar(panelBX, panelBW, scaleB.max, rowY + 6, 11, SVG_COLORS.current, r.bufCur, 'val-main', ratioStr);
    drawBar(panelBX, panelBW, scaleB.max, rowY + 20, 10, SVG_COLORS.baseline, r.bufBase, 'val-sub');
  });

  lines.push(`  <text x="${padX}" y="${height - 14}" class="foot">${escapeXml(`Apples-to-apples by output contract · Median of ${measuredRuns} interleaved rounds with GC barriers · xxHash v${xxhashVer}`)}</text>`);
  lines.push('</svg>\n');
  return lines.join('\n');
}

// ── Run loading & O(1) entry indexing ──
function entryKey(e) {
  const viewPart = e.view_type ? `|view=${e.view_type}` : '';
  return `${e.suite}|${e.scenario}|${e.competitor}|${e.algorithm}|${e.contract}${viewPart}`;
}

function indexEntries(run) {
  if (run._index) return run._index;
  const map = new Map();
  const cellLabel = `${platformKey(run.metadata)} v${nodeMajor(run.metadata)}`;
  for (const e of run.entries || []) {
    const k = entryKey(e);
    if (map.has(k)) throw new Error(`Duplicate benchmark entry key in ${cellLabel}: ${k}`);
    map.set(k, e);
  }
  run._index = map;
  return map;
}

function findEntry(run, suite, scenario, competitor, algorithm, contract, viewType = null) {
  const viewPart = viewType ? `|view=${viewType}` : '';
  return indexEntries(run).get(`${suite}|${scenario}|${competitor}|${algorithm}|${contract}${viewPart}`);
}

function loadRuns(dir) {
  const files = findJsonFiles(dir);
  if (files.length === 0) {
    console.error('No JSON files found in', dir);
    process.exit(1);
  }
  const runs = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  runs.sort((a, b) => {
    const pa = platformRank(platformKey(a.metadata));
    const pb = platformRank(platformKey(b.metadata));
    return pa !== pb ? pa - pb : nodeMajor(a.metadata) - nodeMajor(b.metadata);
  });
  for (const r of runs) indexEntries(r);
  return runs;
}

function expectedMatrixCells() {
  const cells = [];
  for (const plat of PLATFORM_ORDER) {
    for (const major of EXPECTED_NODE_MAJORS) {
      if (plat === 'win32-arm64' && major < 20) continue; // Official win-arm64 starts at Node 20
      cells.push(`${plat}|v${major}`);
    }
  }
  return cells;
}

// ── Regression & Variance Audit (shared pair evaluator) ──
function createAuditAccumulator(thresholdPct) {
  const auditThreshold = thresholdPct > 0 ? thresholdPct : 5;
  const state = {
    auditThreshold,
    totalPairs: 0,
    fasterOrParity: 0,
    lowVarRegressions: [],
    highVarWatchlist: []
  };

  function evaluatePair(plat, node, cur, base) {
    state.totalPairs++;
    const pctSlower = ((cur.median_ns / base.median_ns) - 1) * 100;
    if (pctSlower <= auditThreshold) {
      state.fasterOrParity++;
      return;
    }
    const lowVariance = cur.iqr_pct <= LOW_VARIANCE_IQR_MAX && base.iqr_pct <= LOW_VARIANCE_IQR_MAX;
    const iqrSeparated = cur.p25_ns > base.p75_ns;
    const record = {
      platform: plat,
      node,
      suite: cur.suite,
      scenario: cur.scenario,
      view_type: cur.view_type || null,
      algorithm: ALGO_DISPLAY[cur.algorithm] || cur.algorithm,
      contract: cur.contract,
      cur_ns: cur.median_ns,
      base_ns: base.median_ns,
      cur_gbps: cur.median_gbps ?? null,
      base_gbps: base.median_gbps ?? null,
      cur_iqr_pct: cur.iqr_pct,
      base_iqr_pct: base.iqr_pct,
      pct_slower: pctSlower,
      iqr_separated: iqrSeparated
    };
    (lowVariance && iqrSeparated ? state.lowVarRegressions : state.highVarWatchlist).push(record);
  }

  function finish() {
    state.lowVarRegressions.sort((a, b) => b.pct_slower - a.pct_slower);
    state.highVarWatchlist.sort((a, b) => b.pct_slower - a.pct_slower);
    return state;
  }

  return { state, evaluatePair, finish };
}

function auditAgainstBaseline(runs, thresholdPct) {
  const acc = createAuditAccumulator(thresholdPct);
  const perCellStats = new Map();

  for (const run of runs) {
    const plat = platformKey(run.metadata);
    const node = nodeMajor(run.metadata);
    const idx = indexEntries(run);
    const stats = { pairs: 0, algos: new Set(), suites: new Set() };

    for (const e of run.entries || []) {
      if (e.competitor !== 'baseline') continue;
      const cur = idx.get(entryKey({ ...e, competitor: 'current' }));
      if (!cur) continue;
      stats.pairs++;
      stats.algos.add(e.algorithm);
      stats.suites.add(e.suite);
      acc.evaluatePair(plat, node, cur, e);
    }
    perCellStats.set(`${plat}|v${node}`, stats);
  }

  return { ...acc.finish(), perCellStats };
}

function auditRunToRun(curRuns, prevRuns, thresholdPct) {
  const acc = createAuditAccumulator(thresholdPct);
  const prevByCell = new Map();
  for (const r of prevRuns) {
    prevByCell.set(`${platformKey(r.metadata)}|${nodeMajor(r.metadata)}`, indexEntries(r));
  }

  let matchedCells = 0;
  for (const run of curRuns) {
    const plat = platformKey(run.metadata);
    const node = nodeMajor(run.metadata);
    const prevIdx = prevByCell.get(`${plat}|${node}`);
    if (!prevIdx) continue;
    matchedCells++;

    for (const cur of run.entries || []) {
      if (cur.competitor !== 'current') continue;
      const prev = prevIdx.get(entryKey(cur));
      if (prev) acc.evaluatePair(plat, node, cur, prev);
    }
  }

  return { ...acc.finish(), matchedCells };
}

function validateCompleteness(runs, baseAudit, compareAudit, opts) {
  const issues = [];
  const seenCells = new Map();

  for (const r of runs) {
    const id = `${platformKey(r.metadata)}|v${nodeMajor(r.metadata)}`;
    seenCells.set(id, (seenCells.get(id) || 0) + 1);
  }
  for (const [id, count] of seenCells) {
    if (count > 1) issues.push(`Duplicate artifact files for cell ${id} (${count} files)`);
  }

  if (opts.requireFullMatrix) {
    const expected = expectedMatrixCells();
    const missing = expected.filter((id) => !seenCells.has(id));
    if (missing.length > 0) {
      const preview = missing.slice(0, 10).join(', ') + (missing.length > 10 ? ` (+${missing.length - 10} more)` : '');
      issues.push(`Missing ${missing.length}/${expected.length} expected matrix cell(s): ${preview}`);
    }
  }

  const mustHaveBaseline =
    Boolean(opts.requireBaselineVersion) ||
    opts.requireFullMatrix ||
    (opts.failOnRegressionPct != null && opts.failOnRegressionPct > 0 && !opts.compareDir);

  if (mustHaveBaseline) {
    if (baseAudit.totalPairs === 0) {
      issues.push('Zero matched baseline pairs audited (baseline competitor missing from artifacts)');
    } else {
      for (const r of runs) {
        const id = `${platformKey(r.metadata)}|v${nodeMajor(r.metadata)}`;
        const st = baseAudit.perCellStats.get(id);
        if (!st || st.pairs === 0) {
          issues.push(`Cell ${id} has zero matched baseline pairs`);
          continue;
        }
        if (opts.requireFullMatrix || opts.requireBaselineVersion) {
          const missingAlgos = ALGORITHMS.filter((a) => !st.algos.has(a));
          if (missingAlgos.length > 0) issues.push(`Cell ${id} missing baseline algorithms: ${missingAlgos.join(', ')}`);
          const missingSuites = REQUIRED_BASELINE_SUITES.filter((s) => !st.suites.has(s));
          if (missingSuites.length > 0) issues.push(`Cell ${id} missing baseline suites: ${missingSuites.join(', ')}`);
        }
      }
    }
  }

  if (opts.requireBaselineVersion) {
    for (const r of runs) {
      const id = `${platformKey(r.metadata)}|v${nodeMajor(r.metadata)}`;
      const got = r.metadata.baselineVersion || 'none';
      if (got !== opts.requireBaselineVersion) {
        issues.push(`Cell ${id} baselineVersion=${got}, expected ${opts.requireBaselineVersion}`);
      }
    }
  }

  if (opts.compareDir && compareAudit && compareAudit.totalPairs === 0) {
    issues.push(`Run-to-run --compare against ${opts.compareDir} matched zero pairs`);
  }

  return issues;
}

function renderAuditTable(rows, limit = 60) {
  const body = rows.slice(0, limit).map((r) => {
    const curVal = r.cur_gbps != null && r.suite === 'streaming' ? `${r.cur_gbps.toFixed(2)} GB/s` : `${r.cur_ns.toFixed(1)} ns`;
    const baseVal = r.base_gbps != null && r.suite === 'streaming' ? `${r.base_gbps.toFixed(2)} GB/s` : `${r.base_ns.toFixed(1)} ns`;
    const scenarioLabel = r.view_type ? `\`${r.scenario}\` (${r.view_type})` : `\`${r.scenario}\``;
    return [
      platformLabel(r.platform), `v${r.node}`, r.suite, scenarioLabel, r.algorithm, r.contract,
      curVal, baseVal, `+${r.pct_slower.toFixed(1)}%`, `${r.cur_iqr_pct.toFixed(1)}% / ${r.base_iqr_pct.toFixed(1)}%`
    ];
  });
  let out = renderTable(
    ['Platform', 'Node', 'Suite', 'Scenario', 'Algo', 'Contract', 'Current', 'Baseline', 'Regression', 'IQR (cur / base)'],
    ['l', 'l', 'l', 'l', 'l', 'l', 'r', 'r', 'r', 'r'],
    body
  );
  if (rows.length > limit) out += `\n*Showing top ${limit} of ${rows.length} entries.*\n`;
  return out;
}

// ── Main Aggregation ──
const benchmarks = loadRuns(artifactsDir);
const prevBenchmarks = compareDir ? loadRuns(compareDir) : null;

const allPlatforms = [...new Set(benchmarks.map((b) => platformKey(b.metadata)))].sort(
  (a, b) => platformRank(a) - platformRank(b)
);
const allNodeMajors = [...new Set(benchmarks.map((b) => nodeMajor(b.metadata)))].sort((a, b) => a - b);

const baselineVersion =
  (benchmarks.find((b) => b.metadata.baselineVersion) || {}).metadata?.baselineVersion || '2.1.2';
const sampleMeta = benchmarks[0].metadata;
const xxhashVersion = sampleMeta.xxhashVersion || '0.8.4';

function pickHeadlineBench(plat) {
  const candidates = benchmarks.filter((b) => platformKey(b.metadata) === plat);
  return candidates.find((b) => nodeMajor(b.metadata) === 24) || candidates[candidates.length - 1];
}
const headlineBenches = allPlatforms.map(pickHeadlineBench).filter(Boolean);
const headlineTitle = headlineNodeTitle(headlineBenches);
const platHeaders = headlineBenches.map((b) => platformLabel(platformKey(b.metadata)));
const platAligns = headlineBenches.map(() => 'r');

const baseAudit = auditAgainstBaseline(benchmarks, failOnRegressionPct || 5);
const compareAudit = prevBenchmarks ? auditRunToRun(benchmarks, prevBenchmarks, failOnRegressionPct || 5) : null;
const completenessIssues = validateCompleteness(benchmarks, baseAudit, compareAudit, {
  requireFullMatrix,
  requireBaselineVersion,
  failOnRegressionPct,
  compareDir
});

// ── README / Headline Markdown ──
const generatedAt = new Date().toISOString();
const measuredRuns = sampleMeta.measuredRuns || 7;
const mixedKeyEntry = headlineBenches
  .map((b) => findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'current', 'xxh3', 'buffer'))
  .find(Boolean);
const mixedKeyAvgLabel = mixedKeyEntry && mixedKeyEntry.bytes ? `avg ${Math.round(mixedKeyEntry.bytes)} B` : 'avg ~46 B';

const headlineIntro = `> ${compilerSummary(headlineBenches)} (${headlineTitle} headline; median of ${measuredRuns} interleaved rounds with GC barriers; \`⚠\` marks cells with IQR > ${LOW_VARIANCE_IQR_MAX}%). Baselines: published \`xxhash-addon@${baselineVersion}\` and built-in \`zlib.crc32\`. All inputs use deterministic distinct-key corpora and a 32 MB distinct-chunk streaming slab (no single-buffer L1 replay).\n\n`;

let headlineTables = '';
headlineTables += `### Mixed Real-World Keys Latency — Buffer Output (1,024 distinct keys, ${mixedKeyAvgLabel}, ns/op — lower is better)\n\n`;
headlineTables += renderTable(
  ['Platform', 'Compiler', 'Node', 'XXH32', 'XXH64', 'XXH3', 'XXH128', `Speedup vs v${baselineVersion} (32 / 64 / 3 / 128)`],
  ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r'],
  headlineBenches.map((b) => {
    const cur = ALGORITHMS.map((a) => findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'current', a, 'buffer'));
    const base = ALGORITHMS.map((a) => findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'baseline', a, 'buffer'));
    return [
      platformLabel(platformKey(b.metadata)), compilerShort(b.metadata.compiler), `v${nodeMajor(b.metadata)}`,
      ...cur.map((e) => fmtNs(e)), ALGORITHMS.map((_, i) => fmtRatio(base[i], cur[i])).join(' / ')
    ];
  })
);

headlineTables += `\n### Mixed Real-World Keys Latency — Integer Output (1,024 distinct keys, ${mixedKeyAvgLabel}, ns/op — lower is better)\n\n`;
headlineTables += renderTable(
  ['Platform', 'Compiler', 'Node', 'XXH32 (u32)', 'XXH64 (u64)', 'XXH3 (u64)', 'XXH128 (u128)', 'zlib.crc32 (u32)'],
  ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r'],
  headlineBenches.map((b) => [
    platformLabel(platformKey(b.metadata)), compilerShort(b.metadata.compiler), `v${nodeMajor(b.metadata)}`,
    ...ALGORITHMS.map((a) => fmtNs(findEntry(b, 'workloads', 'mixed_keys_buf_int_out', 'current', a, 'int'))),
    fmtNs(findEntry(b, 'workloads', 'mixed_keys_buf_int_out', 'zlib', 'crc32', 'int'))
  ])
);

headlineTables += '\n### Distinct-Data Streaming Throughput (32 MB slab, 64 KB × 512 distinct chunks, GB/s — higher is better)\n\n';
headlineTables += renderTable(
  ['Platform', 'Compiler', 'Node', 'XXH32', 'XXH64', 'XXH3', 'XXH128', `v${baselineVersion} (32 / 64 / 3 / 128)`, 'zlib.crc32'],
  ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'],
  headlineBenches.map((b) => {
    const cur = ALGORITHMS.map((a) => findEntry(b, 'streaming', 'stream_32mb_64KB', 'current', a, 'stream_buffer'));
    const base = ALGORITHMS.map((a) => findEntry(b, 'streaming', 'stream_32mb_64KB', 'baseline', a, 'stream_buffer'));
    const crc = findEntry(b, 'streaming', 'stream_32mb_64KB', 'zlib', 'crc32', 'stream_int');
    return [
      platformLabel(platformKey(b.metadata)), compilerShort(b.metadata.compiler), `v${nodeMajor(b.metadata)}`,
      ...cur.map((e) => fmtGbps(e)), base.map((e) => fmtGbps(e, false)).join(' / '), fmtGbps(crc)
    ];
  })
);

const md = `## Benchmark Results\n\n${headlineIntro}${headlineTables}\n*Generated at ${generatedAt} with xxHash v${xxhashVersion}*\n`;

// ── Detailed Job Summary Markdown ──
let detail = '';

// 0. Regression & Variance Audit
detail += `\n## Regression & Variance Audit (vs \`xxhash-addon@${baselineVersion}\`)\n\n`;
detail += `- **Gate rule:** Fails when \`median\` regresses \`> ${baseAudit.auditThreshold}%\` AND both \`IQR% <= ${LOW_VARIANCE_IQR_MAX}%\` AND interquartile ranges do not overlap (\`current.p25 > baseline.p75\`).\n`;
detail += `- **Coverage:** ${benchmarks.length} platform × Node cells, **${baseAudit.totalPairs}** apples-to-apples pairs audited across all 4 algorithms (\`XXH32\`, \`XXH64\`, \`XXH3\`, \`XXH128\`).\n`;
detail += `- **Completeness:** ${completenessIssues.length === 0 ? 'PASS' : `**FAILED (${completenessIssues.length} issue(s))**`}\n`;
detail += `- **Pass / within threshold:** ${baseAudit.fasterOrParity} / ${baseAudit.totalPairs}\n`;
detail += `- **Low-variance regressions (> ${baseAudit.auditThreshold}%):** **${baseAudit.lowVarRegressions.length}**\n`;
detail += `- **High-variance watchlist (> ${baseAudit.auditThreshold}%, noisy or overlapping IQR):** ${baseAudit.highVarWatchlist.length}\n\n`;

if (completenessIssues.length > 0) {
  detail += '### Completeness Check Failures\n\n' + completenessIssues.map((x) => `- ${x}\n`).join('') + '\n';
}
if (baseAudit.lowVarRegressions.length > 0) {
  detail += `### Low-Variance Regressions (> ${baseAudit.auditThreshold}% vs v${baselineVersion})\n\n${renderAuditTable(baseAudit.lowVarRegressions)}\n`;
}
if (baseAudit.highVarWatchlist.length > 0) {
  detail += `### High-Variance Watchlist (Informational — Noisy Runner or Overlapping IQR)\n\n${renderAuditTable(baseAudit.highVarWatchlist, 30)}\n`;
}
if (compareAudit) {
  detail += `### Run-to-Run Diff Audit (vs \`--compare ${compareDir}\`)\n\n`;
  detail += `- **Audited pairs:** ${compareAudit.totalPairs} | **Pass:** ${compareAudit.fasterOrParity} | **Low-variance regressions:** **${compareAudit.lowVarRegressions.length}** | **Noisy watchlist:** ${compareAudit.highVarWatchlist.length}\n\n`;
  if (compareAudit.lowVarRegressions.length > 0) detail += `${renderAuditTable(compareAudit.lowVarRegressions)}\n`;
}

// Runner dispersion transparency table
detail += '### Runner Stability Overview (Share of Cells with IQR > 8%)\n\n';
detail += renderTable(
  ['Platform', 'Compiler', 'CPU', 'Cells', 'Noisy Entries'],
  ['l', 'l', 'l', 'r', 'r'],
  allPlatforms.map((plat) => {
    const platRuns = benchmarks.filter((b) => platformKey(b.metadata) === plat);
    const sample = pickHeadlineBench(plat);
    let totalE = 0, noisyE = 0;
    for (const r of platRuns) {
      for (const e of r.entries || []) {
        totalE++;
        if (e.noisy) noisyE++;
      }
    }
    const pct = totalE > 0 ? ((noisyE / totalE) * 100).toFixed(1) : '0.0';
    return [platformLabel(plat), compilerShort(sample.metadata.compiler), sample.metadata.cpuModel, String(platRuns.length), `${noisyE}/${totalE} (${pct}%)`];
  })
);

// 1. Full Hash-Family Node.js Version Scaling Matrix
if (allNodeMajors.length > 1) {
  detail += '\n## Full Hash-Family Node.js Scaling Matrix (Node 18–26 × All 8 Prebuilt Platforms)\n\n';
  detail += '> Official Node.js `win-arm64` binaries start at Node 20; `zlib.crc32` was introduced in Node 20.15 / 22.2.\n\n';
  const nodeHeaders = ['Platform', 'Compiler', ...allNodeMajors.map((v) => `Node ${v}`)];
  const nodeAligns = ['l', 'l', ...allNodeMajors.map(() => 'r')];
  const byPlatNode = new Map(benchmarks.map((b) => [`${platformKey(b.metadata)}|${nodeMajor(b.metadata)}`, b]));

  for (const [heading, suite, scenario, contract, fmt] of [
    ['Mixed Keys Latency — Buffer Output (ns/op — lower is better)', 'workloads', 'mixed_keys_buf_buf_out', 'buffer', fmtNs],
    ['Distinct-Data 32 MB Streaming Throughput (64 KB chunks, GB/s — higher is better)', 'streaming', 'stream_32mb_64KB', 'stream_buffer', fmtGbps]
  ]) {
    for (const algo of ALGORITHMS) {
      detail += `### ${ALGO_DISPLAY[algo]} ${heading}\n\n`;
      detail += renderTable(
        nodeHeaders,
        nodeAligns,
        allPlatforms.map((plat) => {
          const sample = pickHeadlineBench(plat);
          return [
            platformLabel(plat),
            compilerShort(sample.metadata.compiler),
            ...allNodeMajors.map((v) => {
              const b = byPlatNode.get(`${plat}|${v}`);
              return b ? fmt(findEntry(b, suite, scenario, 'current', algo, contract)) : '—';
            })
          ];
        })
      ) + '\n';
    }
  }
}

// Helper for size-sweep tables (Platform | Variant | size1 | size2 ...)
function renderSizeSweepTable(sizes, rowSpecs, lookupCell) {
  const rows = [];
  for (const b of headlineBenches) {
    const plat = platformLabel(platformKey(b.metadata));
    for (const spec of rowSpecs) {
      const cells = sizes.map((s) => lookupCell(b, spec, s));
      if (cells.some((c) => c !== '-')) rows.push([plat, spec.label, ...cells]);
    }
  }
  return renderTable(
    ['Platform', 'Variant', ...sizes.map((s) => sizeLabel(s))],
    ['l', 'l', ...sizes.map(() => 'r')],
    rows
  );
}

// 2. Neutral One-Shot Size Sweep
const smallSizes = [0, 16, 64, 256, 1024];
const largeSizes = [1024, 4096, 16384, 65536, 262144, 1048576, 16777216];

detail += `\n## One-Shot Binary Size Sweep (Neutral Powers of 2/4, Distinct Rings — ${headlineTitle} Headline)\n\n`;
detail += '### Small-Input Latency — Buffer Output (0 B → 1 KB, ns/op — lower is better)\n\n';
detail += renderSizeSweepTable(
  smallSizes,
  ALGORITHMS.flatMap((a) => [
    { comp: 'current', algo: a, label: `${ALGO_DISPLAY[a]}.hash` },
    { comp: 'baseline', algo: a, label: `v${baselineVersion} ${ALGO_DISPLAY[a]}.hash` }
  ]),
  (b, spec, s) => fmtNs(findEntry(b, 'oneshot', `oneshot_buf_${sizeLabel(s)}`, spec.comp, spec.algo, 'buffer'))
);

detail += '\n### Small-Input Latency — Integer Output (0 B → 1 KB, ns/op — lower is better)\n\n';
detail += renderSizeSweepTable(
  smallSizes,
  [...ALGORITHMS.map((a) => ({ comp: 'current', algo: a, label: `${ALGO_DISPLAY[a]}.hashInt` })), { comp: 'zlib', algo: 'crc32', label: 'zlib.crc32' }],
  (b, spec, s) => fmtNs(findEntry(b, 'oneshot', `oneshot_int_${sizeLabel(s)}`, spec.comp, spec.algo, 'int'))
);

detail += '\n### Large-Input One-Shot Throughput (1 KB → 16 MB, GB/s — higher is better)\n\n';
detail += renderSizeSweepTable(
  largeSizes,
  [
    ...ALGORITHMS.map((a) => ({ comp: 'current', algo: a, contract: 'buffer', prefix: 'buf', label: `${ALGO_DISPLAY[a]}.hash` })),
    ...ALGORITHMS.map((a) => ({ comp: 'baseline', algo: a, contract: 'buffer', prefix: 'buf', label: `v${baselineVersion} ${ALGO_DISPLAY[a]}.hash` })),
    { comp: 'zlib', algo: 'crc32', contract: 'int', prefix: 'int', label: 'zlib.crc32' }
  ],
  (b, spec, s) => fmtGbps(findEntry(b, 'oneshot', `oneshot_${spec.prefix}_${sizeLabel(s)}`, spec.comp, spec.algo, spec.contract))
);

// 3. Distinct-Data 32 MB Streaming Size Sweep
const streamChunks = [4096, 16384, 65536, 262144, 1048576];
detail += `\n## Distinct-Data 32 MB Streaming Sweep (4 KB → 1 MB Chunks, GB/s — ${headlineTitle} Headline)\n\n`;
detail += renderSizeSweepTable(
  streamChunks,
  [
    ...ALGORITHMS.map((a) => ({ comp: 'current', algo: a, contract: 'stream_buffer', label: ALGO_DISPLAY[a] })),
    ...ALGORITHMS.map((a) => ({ comp: 'baseline', algo: a, contract: 'stream_buffer', label: `v${baselineVersion} ${ALGO_DISPLAY[a]}` })),
    { comp: 'zlib', algo: 'crc32', contract: 'stream_int', label: 'zlib.crc32' }
  ],
  (b, spec, s) => fmtGbps(findEntry(b, 'streaming', `stream_32mb_${sizeLabel(s)}`, spec.comp, spec.algo, spec.contract))
);

// Helper for cross-platform matrix tables (FirstCol | Platform1 | Platform2 ...)
function renderPlatformMatrix(firstCol, specs, lookupCell, codeLabel = false) {
  const rows = [];
  for (const spec of specs) {
    const cells = headlineBenches.map((b) => lookupCell(b, spec));
    if (cells.some((c) => c !== '-')) {
      rows.push([codeLabel ? `\`${spec.label}\`` : spec.label, ...cells]);
    }
  }
  return renderTable([firstCol, ...platHeaders], ['l', ...platAligns], rows);
}

// 4. Real-World Mixed Workloads
detail += `\n## Real-World Mixed Workloads (ns/op — ${headlineTitle} Headline)\n\n`;
const workloadSpecs = [
  ['mixed_keys_buf_buf_out', 'current', 'xxh32', 'buffer', 'Mixed Keys Buffer — XXH32.hash'],
  ['mixed_keys_buf_buf_out', 'current', 'xxh64', 'buffer', 'Mixed Keys Buffer — XXH64.hash'],
  ['mixed_keys_buf_buf_out', 'current', 'xxh3', 'buffer', 'Mixed Keys Buffer — XXH3.hash'],
  ['mixed_keys_buf_buf_out', 'current', 'xxh128', 'buffer', 'Mixed Keys Buffer — XXH128.hash'],
  ['mixed_keys_buf_buf_out', 'baseline', 'xxh3', 'buffer', `Mixed Keys Buffer — v${baselineVersion} XXH3.hash`],
  ['mixed_keys_buf_int_out', 'zlib', 'crc32', 'int', 'Mixed Keys Buffer — zlib.crc32'],
  ['mixed_keys_str_buf_out', 'current', 'xxh32', 'buffer', 'Mixed Keys String — XXH32.hash'],
  ['mixed_keys_str_buf_out', 'current', 'xxh64', 'buffer', 'Mixed Keys String — XXH64.hash'],
  ['mixed_keys_str_buf_out', 'current', 'xxh3', 'buffer', 'Mixed Keys String — XXH3.hash'],
  ['mixed_keys_str_buf_out', 'current', 'xxh128', 'buffer', 'Mixed Keys String — XXH128.hash'],
  ['mixed_keys_str_buf_out', 'baseline', 'xxh3', 'buffer', `Mixed Keys String — v${baselineVersion} XXH3 [Buffer.from]`],
  ['mixed_keys_str_int_out', 'zlib', 'crc32', 'int', 'Mixed Keys String — zlib.crc32'],
  ['json_records_buf_buf_out', 'current', 'xxh3', 'buffer', 'JSON Records (~1.1KB) Buffer — XXH3.hash'],
  ['json_records_buf_buf_out', 'baseline', 'xxh3', 'buffer', `JSON Records (~1.1KB) Buffer — v${baselineVersion} XXH3.hash`],
  ['json_records_buf_int_out', 'zlib', 'crc32', 'int', 'JSON Records (~1.1KB) Buffer — zlib.crc32'],
  ['json_records_str_buf_out', 'current', 'xxh3', 'buffer', 'JSON Records (~1.1KB) String — XXH3.hash'],
  ['json_records_str_buf_out', 'baseline', 'xxh3', 'buffer', `JSON Records (~1.1KB) String — v${baselineVersion} XXH3 [Buffer.from]`],
  ['json_records_str_int_out', 'zlib', 'crc32', 'int', 'JSON Records (~1.1KB) String — zlib.crc32'],
  ['utf8_multilingual_str_buf_out', 'current', 'xxh3', 'buffer', 'Multilingual UTF-8 (~1KB) — XXH3.hash'],
  ['utf8_multilingual_str_buf_out', 'baseline', 'xxh3', 'buffer', `Multilingual UTF-8 (~1KB) — v${baselineVersion} XXH3 [Buffer.from]`],
  ['utf8_multilingual_str_int_out', 'zlib', 'crc32', 'int', 'Multilingual UTF-8 (~1KB) — zlib.crc32'],
  ['cons_string_buf_out', 'current', 'xxh3', 'buffer', 'ConsString Template — XXH3.hash'],
  ['cons_string_buf_out', 'baseline', 'xxh3', 'buffer', `ConsString Template — v${baselineVersion} XXH3 [Buffer.from]`],
  ['cons_string_int_out', 'zlib', 'crc32', 'int', 'ConsString Template — zlib.crc32'],
  ['utf8_doc_32k_str', 'current', 'xxh3', 'buffer', 'UTF-8 Document 32KB — XXH3.hash'],
  ['utf8_doc_32k_str', 'baseline', 'xxh3', 'buffer', `UTF-8 Document 32KB — v${baselineVersion} XXH3 [Buffer.from]`],
  ['utf8_doc_32k_str', 'zlib', 'crc32', 'int', 'UTF-8 Document 32KB — zlib.crc32'],
  ['utf8_doc_128k_str', 'current', 'xxh3', 'buffer', 'UTF-8 Document 128KB — XXH3.hash'],
  ['utf8_doc_128k_str', 'baseline', 'xxh3', 'buffer', `UTF-8 Document 128KB — v${baselineVersion} XXH3 [Buffer.from]`],
  ['utf8_doc_128k_str', 'zlib', 'crc32', 'int', 'UTF-8 Document 128KB — zlib.crc32']
].map(([scenario, comp, algo, contract, label]) => ({ scenario, comp, algo, contract, label }));

detail += renderPlatformMatrix(
  'Workload',
  workloadSpecs,
  (b, s) => fmtNs(findEntry(b, 'workloads', s.scenario, s.comp, s.algo, s.contract))
);

// 5. Binary Views & Seed/Secret/Lifecycle Overhead
detail += `\n## Binary Input-Type Overhead (\`XXH3.hashInt\`, ${headlineTitle} Headline)\n\n`;
const viewSpecs = ['Buffer', 'Uint8Array', 'Uint8Array(offset)', 'Int32Array', 'DataView', 'ArrayBuffer', 'SharedArrayBuffer'].map((v) => ({ label: v }));

detail += '### 64 B Latency (ns/op)\n\n';
detail += renderPlatformMatrix(
  'View Type',
  viewSpecs,
  (b, s) => fmtNs(findEntry(b, 'binary_views', 'views_64B', 'current', 'xxh3', 'int', s.label)),
  true
);

detail += '\n### 64 KB Throughput (GB/s)\n\n';
detail += renderPlatformMatrix(
  'View Type',
  viewSpecs,
  (b, s) => fmtGbps(findEntry(b, 'binary_views', 'views_64KB', 'current', 'xxh3', 'int', s.label)),
  true
);

detail += `\n## Seed, Secret & Streaming Lifecycle Overhead (64 B, ns/op — ${headlineTitle} Headline)\n\n`;
const lifecycleSpecs = [
  ['withSeed_64B', 'current', 'xxh32', 'int', 'XXH32.withSeed.hashInt(64B)'],
  ['withSeed_64B', 'current', 'xxh64', 'int', 'XXH64.withSeed.hashInt(64B)'],
  ['withSeed_64B', 'current', 'xxh3', 'int', 'XXH3.withSeed.hashInt(64B)'],
  ['withSeed_64B', 'current', 'xxh128', 'int', 'XXH128.withSeed.hashInt(64B)'],
  ['fresh_withSeed_64B', 'current', 'xxh3', 'int', 'fresh XXH3.withSeed(i).hashInt(64B)'],
  ['withSecret_64B', 'current', 'xxh3', 'int', 'XXH3.withSecret.hashInt(64B)'],
  ['withSecretAndSeed_64B', 'current', 'xxh3', 'int', 'XXH3.withSecretAndSeed.hashInt(64B)'],
  ['stream_new_xxh32', 'current', 'xxh32', 'buffer', 'new XXH32(seed).update(64B).digest()'],
  ['stream_new_xxh32', 'baseline', 'xxh32', 'buffer', `v${baselineVersion} new XXH32(seed).update(64B).digest()`],
  ['stream_new_xxh64', 'current', 'xxh64', 'buffer', 'new XXH64(seed).update(64B).digest()'],
  ['stream_new_xxh64', 'baseline', 'xxh64', 'buffer', `v${baselineVersion} new XXH64(seed).update(64B).digest()`],
  ['stream_new_xxh3', 'current', 'xxh3', 'buffer', 'new XXH3(seed).update(64B).digest()'],
  ['stream_new_xxh3', 'baseline', 'xxh3', 'buffer', `v${baselineVersion} new XXH3(seed).update(64B).digest()`],
  ['stream_new_xxh128', 'current', 'xxh128', 'buffer', 'new XXH128(seed).update(64B).digest()'],
  ['stream_new_xxh128', 'baseline', 'xxh128', 'buffer', `v${baselineVersion} new XXH128(seed).update(64B).digest()`],
  ['stream_reset_xxh3', 'current', 'xxh3', 'buffer', 'XXH3.reset().update(64B).digest()'],
  ['stream_reset_xxh3', 'baseline', 'xxh3', 'buffer', `v${baselineVersion} XXH3.reset().update(64B).digest()`],
  ['stream_reset_int_xxh3', 'current', 'xxh3', 'int', 'XXH3.reset().update(64B).digestInt()'],
  ['stream_clone_xxh3', 'current', 'xxh3', 'lifecycle', 'XXH3.clone()']
].map(([scenario, comp, algo, contract, label]) => ({ scenario, comp, algo, contract, label }));

detail += renderPlatformMatrix(
  'Operation',
  lifecycleSpecs,
  (b, s) => fmtNs(findEntry(b, 'lifecycle', s.scenario, s.comp, s.algo, s.contract)),
  true
);

// 6. Async Stream Throughput
detail += `\n## Async Stream Throughput (16 MB Distinct Chunks via Node \`Readable\`, GB/s — ${headlineTitle} Headline)\n\n`;
const asyncSpecs = ['16KBx1024', '64KBx256'].flatMap((chunkLbl) => [
  ...ALGORITHMS.flatMap((algo) => [
    { scenario: `async_stream_buf_${chunkLbl}`, comp: 'current', algo, contract: 'stream_buffer', label: `${ALGO_DISPLAY[algo]}.hashStream(${chunkLbl})` },
    { scenario: `async_stream_buf_${chunkLbl}`, comp: 'baseline', algo, contract: 'stream_buffer', label: `v${baselineVersion} ${ALGO_DISPLAY[algo]} Readable [emul] (${chunkLbl})` }
  ]),
  { scenario: `async_stream_int_${chunkLbl}`, comp: 'zlib', algo: 'crc32', contract: 'stream_int', label: `zlib.crc32 Readable [emul] (${chunkLbl})` }
]);

detail += renderPlatformMatrix(
  'Stream Case',
  asyncSpecs,
  (b, s) => fmtGbps(findEntry(b, 'stream_async', s.scenario, s.comp, s.algo, s.contract)),
  true
);

// ── Write Outputs FIRST (even if regression gate will exit non-zero) ──
const fullReport = md + detail;
fs.appendFileSync(outputFile, fullReport, 'utf8');
if (markdownOutPath) fs.writeFileSync(markdownOutPath, fullReport, 'utf8');
console.log(`Summary written to ${outputFile} (${(Buffer.byteLength(fullReport, 'utf8') / 1024).toFixed(1)} KB)`);
console.log(md);

// ── Enforce Completeness & Regression Gate ──
const totalGateFailures =
  baseAudit.lowVarRegressions.length +
  (compareAudit ? compareAudit.lowVarRegressions.length : 0);

const regressionFailed = failOnRegressionPct != null && failOnRegressionPct > 0 && totalGateFailures > 0;
const completenessFailed = completenessIssues.length > 0;
const gateFailed = regressionFailed || completenessFailed;

if (chartsDir && !gateFailed) {
  fs.mkdirSync(chartsDir, { recursive: true });
  fs.writeFileSync(path.join(chartsDir, 'benchmark-streaming.svg'), buildStreamingChartSvg(headlineBenches, baselineVersion, measuredRuns, xxhashVersion), 'utf8');
  fs.writeFileSync(path.join(chartsDir, 'benchmark-latency.svg'), buildLatencyChartSvg(headlineBenches, baselineVersion, measuredRuns, mixedKeyAvgLabel, xxhashVersion), 'utf8');
  console.log('SVG charts written to', chartsDir);
}

if (readmePath && !gateFailed) {
  const START_MARKER = '<!-- BENCHMARK_RESULTS_START -->';
  const END_MARKER = '<!-- BENCHMARK_RESULTS_END -->';

  const readme = fs.readFileSync(readmePath, 'utf8');
  const startIdx = readme.indexOf(START_MARKER);
  const endIdx = readme.indexOf(END_MARKER);

  if (startIdx === -1 || endIdx === -1) {
    console.error('README markers not found, skipping README update');
  } else {
    let readmeSection = md;
    if (chartsDir) {
      const relDir = path
        .relative(path.dirname(path.resolve(readmePath)), path.resolve(chartsDir))
        .split(path.sep)
        .join('/');
      const prefix = `${REPO_RAW_BASE}${relDir ? `${relDir}/` : ''}`;
      readmeSection =
        `${headlineIntro}` +
        `![32 MB Distinct-Chunk Streaming Throughput (${headlineTitle})](${prefix}benchmark-streaming.svg)\n\n` +
        `![Mixed Real-World Keys Latency (${headlineTitle})](${prefix}benchmark-latency.svg)\n\n` +
        `*Generated at ${generatedAt} with xxHash v${xxhashVersion} · Full 39-cell reports (all 4 algorithms × 8 platforms × Node 18–26) are published in [GitHub Actions Benchmarks](https://github.com/ktrongnhan/xxhash-addon/actions/workflows/benchmark.yml).*\n`;
    }
    const before = readme.slice(0, startIdx + START_MARKER.length);
    const after = readme.slice(endIdx);
    fs.writeFileSync(readmePath, before + '\n' + readmeSection + '\n' + after, 'utf8');
    console.log('README updated at', readmePath);
  }
}

if (completenessFailed) {
  console.error('\nCOMPLETENESS GATE FAILED:');
  for (const issue of completenessIssues) console.error(`  - ${issue}`);
}

if (regressionFailed) {
  console.error(
    `\nREGRESSION GATE FAILED: ${totalGateFailures} low-variance cell(s) regressed > ${failOnRegressionPct}% (IQR <= ${LOW_VARIANCE_IQR_MAX}% with non-overlapping p25/p75). See Regression & Variance Audit above.`
  );
}

if (gateFailed) process.exit(1);
