'use strict';

const fs = require('fs');
const path = require('path');

// Usage:
//   node benchmark-summary.js <artifacts-dir> <output-file>
//     [--markdown-out <path>] [--readme <readme-path>]
//     [--compare <prev-artifacts-dir>] [--fail-on-regression <pct>]
//     [--require-full-matrix] [--require-baseline-version <ver>]
const rawArgs = process.argv.slice(2);
const positional = [];
let readmePath = null;
let markdownOutPath = null;
let compareDir = null;
let failOnRegressionPct = null;
let requireFullMatrix = false;
let requireBaselineVersion = null;

for (let i = 0; i < rawArgs.length; i++) {
  const arg = rawArgs[i];
  if (arg === '--readme') {
    readmePath = rawArgs[++i];
  } else if (arg === '--markdown-out') {
    markdownOutPath = rawArgs[++i];
  } else if (arg === '--compare') {
    compareDir = rawArgs[++i];
  } else if (arg === '--fail-on-regression') {
    failOnRegressionPct = Number(rawArgs[++i]);
  } else if (arg === '--no-fail-on-regression') {
    failOnRegressionPct = 0;
  } else if (arg === '--require-full-matrix') {
    requireFullMatrix = true;
  } else if (arg === '--require-baseline-version') {
    requireBaselineVersion = rawArgs[++i];
  } else {
    positional.push(arg);
  }
}

const artifactsDir = positional[0];
const outputFile = positional[1];

if (!artifactsDir || !outputFile) {
  console.error(
    'Usage: node benchmark-summary.js <artifacts-dir> <output-file> [--markdown-out <path>] [--readme <readme-path>] [--compare <prev-dir>] [--fail-on-regression <pct>] [--require-full-matrix] [--require-baseline-version <ver>]'
  );
  process.exit(1);
}

const LOW_VARIANCE_IQR_MAX = 8;
const ALGORITHMS = ['xxh32', 'xxh64', 'xxh3', 'xxh128'];
const ALGO_DISPLAY = {
  xxh32: 'XXH32',
  xxh64: 'XXH64',
  xxh3: 'XXH3',
  xxh128: 'XXH128',
  crc32: 'CRC32'
};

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

function fmtNs(entry, markNoisy = true) {
  if (!entry || entry.median_ns == null) return '-';
  const suffix = markNoisy && entry.noisy ? '⚠' : '';
  return `${entry.median_ns.toFixed(1)}${suffix}`;
}

function fmtGbps(entry, markNoisy = true) {
  if (!entry || entry.median_gbps == null) return '-';
  const suffix = markNoisy && entry.noisy ? '⚠' : '';
  return `${entry.median_gbps.toFixed(2)}${suffix}`;
}

function fmtRatio(baseEntry, curEntry) {
  if (!baseEntry || !curEntry || curEntry.median_ns <= 0) return '-';
  return `${(baseEntry.median_ns / curEntry.median_ns).toFixed(2)}×`;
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
    if (pa !== pb) return pa - pb;
    return nodeMajor(a.metadata) - nodeMajor(b.metadata);
  });
  return runs;
}

const EXPECTED_NODE_MAJORS = [18, 20, 22, 24, 26];
const REQUIRED_BASELINE_SUITES = ['oneshot', 'streaming', 'workloads', 'stream_async'];

function expectedMatrixCells() {
  const cells = [];
  for (const plat of PLATFORM_ORDER) {
    for (const major of EXPECTED_NODE_MAJORS) {
      // Official Node.js win-arm64 binaries start at Node 20.
      if (plat === 'win32-arm64' && major < 20) continue;
      cells.push(`${plat}|v${major}`);
    }
  }
  return cells;
}

function entryKey(e) {
  const viewPart = e.view_type ? `|view=${e.view_type}` : '';
  return `${e.suite}|${e.scenario}|${e.competitor}|${e.algorithm}|${e.contract}${viewPart}`;
}

function indexEntries(run) {
  const map = new Map();
  const cellLabel = `${platformKey(run.metadata)} v${nodeMajor(run.metadata)}`;
  for (const e of run.entries || []) {
    const k = entryKey(e);
    if (map.has(k)) {
      throw new Error(`Duplicate benchmark entry key in ${cellLabel}: ${k}`);
    }
    map.set(k, e);
  }
  return map;
}

function findEntry(run, suite, scenario, competitor, algorithm, contract) {
  return (run.entries || []).find(
    (e) =>
      e.suite === suite &&
      e.scenario === scenario &&
      e.competitor === competitor &&
      e.algorithm === algorithm &&
      e.contract === contract
  );
}

// ── Regression & Variance Audit ──
function auditAgainstBaseline(runs, thresholdPct) {
  const auditThreshold = thresholdPct > 0 ? thresholdPct : 5;
  let totalPairs = 0;
  let fasterOrParity = 0;
  const lowVarRegressions = [];
  const highVarWatchlist = [];
  const perCellStats = new Map();

  for (const run of runs) {
    const plat = platformKey(run.metadata);
    const node = nodeMajor(run.metadata);
    const cellId = `${plat}|v${node}`;
    const idx = indexEntries(run);
    const stats = { pairs: 0, algos: new Set(), suites: new Set() };

    for (const e of run.entries || []) {
      if (e.competitor !== 'baseline') continue;
      const curKey = entryKey({ ...e, competitor: 'current' });
      const cur = idx.get(curKey);
      if (!cur) continue;

      totalPairs++;
      stats.pairs++;
      stats.algos.add(e.algorithm);
      stats.suites.add(e.suite);
      const ratio = cur.median_ns / e.median_ns;
      const pctSlower = (ratio - 1) * 100;

      if (pctSlower <= auditThreshold) {
        fasterOrParity++;
        continue;
      }

      const lowVariance = cur.iqr_pct <= LOW_VARIANCE_IQR_MAX && e.iqr_pct <= LOW_VARIANCE_IQR_MAX;
      const iqrSeparated = cur.p25_ns > e.p75_ns;
      const record = {
        platform: plat,
        node,
        suite: e.suite,
        scenario: e.scenario,
        view_type: e.view_type || null,
        algorithm: ALGO_DISPLAY[e.algorithm] || e.algorithm,
        contract: e.contract,
        cur_ns: cur.median_ns,
        base_ns: e.median_ns,
        cur_gbps: cur.median_gbps ?? null,
        base_gbps: e.median_gbps ?? null,
        cur_iqr_pct: cur.iqr_pct,
        base_iqr_pct: e.iqr_pct,
        pct_slower: pctSlower,
        iqr_separated: iqrSeparated
      };

      if (lowVariance && iqrSeparated) {
        lowVarRegressions.push(record);
      } else {
        highVarWatchlist.push(record);
      }
    }

    perCellStats.set(cellId, stats);
  }

  lowVarRegressions.sort((a, b) => b.pct_slower - a.pct_slower);
  highVarWatchlist.sort((a, b) => b.pct_slower - a.pct_slower);
  return { auditThreshold, totalPairs, fasterOrParity, lowVarRegressions, highVarWatchlist, perCellStats };
}

function auditRunToRun(curRuns, prevRuns, thresholdPct) {
  const auditThreshold = thresholdPct > 0 ? thresholdPct : 5;
  const prevByCell = new Map();
  for (const r of prevRuns) {
    prevByCell.set(`${platformKey(r.metadata)}|${nodeMajor(r.metadata)}`, indexEntries(r));
  }

  let totalPairs = 0;
  let fasterOrParity = 0;
  let matchedCells = 0;
  const lowVarRegressions = [];
  const highVarWatchlist = [];

  for (const run of curRuns) {
    const plat = platformKey(run.metadata);
    const node = nodeMajor(run.metadata);
    // Validate uniqueness on the current run as well.
    indexEntries(run);
    const prevIdx = prevByCell.get(`${plat}|${node}`);
    if (!prevIdx) continue;
    matchedCells++;

    for (const cur of run.entries || []) {
      if (cur.competitor !== 'current') continue;
      const k = entryKey(cur);
      const prev = prevIdx.get(k);
      if (!prev) continue;

      totalPairs++;
      const pctSlower = ((cur.median_ns / prev.median_ns) - 1) * 100;
      if (pctSlower <= auditThreshold) {
        fasterOrParity++;
        continue;
      }

      const lowVariance = cur.iqr_pct <= LOW_VARIANCE_IQR_MAX && prev.iqr_pct <= LOW_VARIANCE_IQR_MAX;
      const iqrSeparated = cur.p25_ns > prev.p75_ns;
      const record = {
        platform: plat,
        node,
        suite: cur.suite,
        scenario: cur.scenario,
        view_type: cur.view_type || null,
        algorithm: ALGO_DISPLAY[cur.algorithm] || cur.algorithm,
        contract: cur.contract,
        cur_ns: cur.median_ns,
        base_ns: prev.median_ns,
        cur_gbps: cur.median_gbps ?? null,
        base_gbps: prev.median_gbps ?? null,
        cur_iqr_pct: cur.iqr_pct,
        base_iqr_pct: prev.iqr_pct,
        pct_slower: pctSlower,
        iqr_separated: iqrSeparated
      };

      if (lowVariance && iqrSeparated) {
        lowVarRegressions.push(record);
      } else {
        highVarWatchlist.push(record);
      }
    }
  }

  lowVarRegressions.sort((a, b) => b.pct_slower - a.pct_slower);
  highVarWatchlist.sort((a, b) => b.pct_slower - a.pct_slower);
  return { auditThreshold, totalPairs, fasterOrParity, matchedCells, lowVarRegressions, highVarWatchlist };
}

function validateCompleteness(runs, baseAudit, compareAudit, opts) {
  const issues = [];
  const seenCells = new Map();

  for (const r of runs) {
    const id = `${platformKey(r.metadata)}|v${nodeMajor(r.metadata)}`;
    seenCells.set(id, (seenCells.get(id) || 0) + 1);
  }

  for (const [id, count] of seenCells) {
    if (count > 1) {
      issues.push(`Duplicate artifact files for cell ${id} (${count} files)`);
    }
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
          if (missingAlgos.length > 0) {
            issues.push(`Cell ${id} missing baseline algorithms: ${missingAlgos.join(', ')}`);
          }
          const missingSuites = REQUIRED_BASELINE_SUITES.filter((s) => !st.suites.has(s));
          if (missingSuites.length > 0) {
            issues.push(`Cell ${id} missing baseline suites: ${missingSuites.join(', ')}`);
          }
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

  if (opts.compareDir && compareAudit) {
    if (compareAudit.totalPairs === 0) {
      issues.push(`Run-to-run --compare against ${opts.compareDir} matched zero pairs`);
    }
  }

  return issues;
}

function renderAuditTable(rows, limit = 60) {
  let out = '| Platform | Node | Suite | Scenario | Algo | Contract | Current | Baseline | Regression | IQR (cur / base) |\n';
  out += '|----------|------|-------|----------|------|----------|--------:|---------:|-----------:|-----------------:|\n';
  const shown = rows.slice(0, limit);
  for (const r of shown) {
    const curVal = r.cur_gbps != null && r.suite === 'streaming'
      ? `${r.cur_gbps.toFixed(2)} GB/s`
      : `${r.cur_ns.toFixed(1)} ns`;
    const baseVal = r.base_gbps != null && r.suite === 'streaming'
      ? `${r.base_gbps.toFixed(2)} GB/s`
      : `${r.base_ns.toFixed(1)} ns`;
    const scenarioLabel = r.view_type ? `\`${r.scenario}\` (${r.view_type})` : `\`${r.scenario}\``;
    out += `| ${platformLabel(r.platform)} | v${r.node} | ${r.suite} | ${scenarioLabel} | ${r.algorithm} | ${r.contract} | ${curVal} | ${baseVal} | +${r.pct_slower.toFixed(1)}% | ${r.cur_iqr_pct.toFixed(1)}% / ${r.base_iqr_pct.toFixed(1)}% |\n`;
  }
  if (rows.length > limit) {
    out += `\n*Showing top ${limit} of ${rows.length} entries.*\n`;
  }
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

function pickHeadlineBench(plat) {
  const candidates = benchmarks.filter((b) => platformKey(b.metadata) === plat);
  return candidates.find((b) => nodeMajor(b.metadata) === 24) || candidates[candidates.length - 1];
}
const headlineBenches = allPlatforms.map(pickHeadlineBench).filter(Boolean);

// Run audits & completeness checks
const baseAudit = auditAgainstBaseline(benchmarks, failOnRegressionPct || 5);
const compareAudit = prevBenchmarks
  ? auditRunToRun(benchmarks, prevBenchmarks, failOnRegressionPct || 5)
  : null;
const completenessIssues = validateCompleteness(benchmarks, baseAudit, compareAudit, {
  requireFullMatrix,
  requireBaselineVersion,
  failOnRegressionPct,
  compareDir
});

// ── README / Headline Markdown (full hash family, apples-to-apples, realistic distinct inputs) ──
let md = '## Benchmark Results\n\n';
md += `> Compiled consistently with Clang across all 8 prebuilt platforms (Node.js LTS headline; median of ${sampleMeta.measuredRuns || 7} interleaved rounds with GC barriers; \`⚠\` marks cells with IQR > ${LOW_VARIANCE_IQR_MAX}%). Baselines: published \`xxhash-addon@${baselineVersion}\` and built-in \`zlib.crc32\`. All inputs use deterministic distinct-key corpora and a 32 MB distinct-chunk streaming slab (no single-buffer L1 replay).\n\n`;

const mixedKeyEntry = headlineBenches
  .map((b) => findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'current', 'xxh3', 'buffer'))
  .find(Boolean);
const mixedKeyAvgLabel = mixedKeyEntry && mixedKeyEntry.bytes ? `avg ${Math.round(mixedKeyEntry.bytes)} B` : 'avg ~46 B';

md += `### Mixed Real-World Keys Latency — Buffer Output (1,024 distinct keys, ${mixedKeyAvgLabel}, ns/op — lower is better)\n\n`;
md += `| Platform | Compiler | Node | XXH32 | XXH64 | XXH3 | XXH128 | Speedup vs v${baselineVersion} (32 / 64 / 3 / 128) |\n`;
md += '|----------|----------|------|------:|------:|-----:|-------:|-----------------------------------------:|\n';

for (const b of headlineBenches) {
  const plat = platformKey(b.metadata);
  const curEntries = ALGORITHMS.map((a) => findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'current', a, 'buffer'));
  const baseEntries = ALGORITHMS.map((a) => findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'baseline', a, 'buffer'));
  const speedups = ALGORITHMS.map((_, i) => fmtRatio(baseEntries[i], curEntries[i])).join(' / ');
  md += `| ${platformLabel(plat)} | ${compilerShort(b.metadata.compiler)} | v${nodeMajor(b.metadata)} | ${curEntries.map((e) => fmtNs(e)).join(' | ')} | ${speedups} |\n`;
}

md += `\n### Mixed Real-World Keys Latency — Integer Output (1,024 distinct keys, ${mixedKeyAvgLabel}, ns/op — lower is better)\n\n`;
md += '| Platform | Compiler | Node | XXH32 (u32) | XXH64 (u64) | XXH3 (u64) | XXH128 (u128) | zlib.crc32 (u32) |\n';
md += '|----------|----------|------|------------:|------------:|-----------:|--------------:|-----------------:|\n';

for (const b of headlineBenches) {
  const plat = platformKey(b.metadata);
  const curEntries = ALGORITHMS.map((a) => findEntry(b, 'workloads', 'mixed_keys_buf_int_out', 'current', a, 'int'));
  const crcEntry = findEntry(b, 'workloads', 'mixed_keys_buf_int_out', 'zlib', 'crc32', 'int');
  md += `| ${platformLabel(plat)} | ${compilerShort(b.metadata.compiler)} | v${nodeMajor(b.metadata)} | ${curEntries.map((e) => fmtNs(e)).join(' | ')} | ${fmtNs(crcEntry)} |\n`;
}

md += '\n### Distinct-Data Streaming Throughput (32 MB slab, 64 KB × 512 distinct chunks, GB/s — higher is better)\n\n';
md += `| Platform | Compiler | Node | XXH32 | XXH64 | XXH3 | XXH128 | v${baselineVersion} (32 / 64 / 3 / 128) | zlib.crc32 |\n`;
md += '|----------|----------|------|------:|------:|-----:|-------:|--------------------------------:|-----------:|\n';

for (const b of headlineBenches) {
  const plat = platformKey(b.metadata);
  const curEntries = ALGORITHMS.map((a) => findEntry(b, 'streaming', 'stream_32mb_64KB', 'current', a, 'stream_buffer'));
  const baseEntries = ALGORITHMS.map((a) => findEntry(b, 'streaming', 'stream_32mb_64KB', 'baseline', a, 'stream_buffer'));
  const crcEntry = findEntry(b, 'streaming', 'stream_32mb_64KB', 'zlib', 'crc32', 'stream_int');
  const baseCell = baseEntries.map((e) => fmtGbps(e, false)).join(' / ');
  md += `| ${platformLabel(plat)} | ${compilerShort(b.metadata.compiler)} | v${nodeMajor(b.metadata)} | ${curEntries.map((e) => fmtGbps(e)).join(' | ')} | ${baseCell} | ${fmtGbps(crcEntry)} |\n`;
}

md += `\n*Generated at ${new Date().toISOString()} with xxHash v0.8.4*\n`;

// ── Detailed Job Summary Markdown ──
let detail = '';

// 0. Regression & Variance Audit (always at top of detailed report)
detail += `\n## Regression & Variance Audit (vs \`xxhash-addon@${baselineVersion}\`)\n\n`;
detail += `- **Gate rule:** Fails when \`median\` regresses \`> ${baseAudit.auditThreshold}%\` AND both \`IQR% <= ${LOW_VARIANCE_IQR_MAX}%\` AND interquartile ranges do not overlap (\`current.p25 > baseline.p75\`).\n`;
detail += `- **Coverage:** ${benchmarks.length} platform × Node cells, **${baseAudit.totalPairs}** apples-to-apples pairs audited across all 4 algorithms (\`XXH32\`, \`XXH64\`, \`XXH3\`, \`XXH128\`).\n`;
detail += `- **Completeness:** ${completenessIssues.length === 0 ? 'PASS' : `**FAILED (${completenessIssues.length} issue(s))**`}\n`;
detail += `- **Pass / within threshold:** ${baseAudit.fasterOrParity} / ${baseAudit.totalPairs}\n`;
detail += `- **Low-variance regressions (> ${baseAudit.auditThreshold}%):** **${baseAudit.lowVarRegressions.length}**\n`;
detail += `- **High-variance watchlist (> ${baseAudit.auditThreshold}%, noisy or overlapping IQR):** ${baseAudit.highVarWatchlist.length}\n\n`;

if (completenessIssues.length > 0) {
  detail += '### Completeness Check Failures\n\n';
  for (const issue of completenessIssues) {
    detail += `- ${issue}\n`;
  }
  detail += '\n';
}

if (baseAudit.lowVarRegressions.length > 0) {
  detail += `### Low-Variance Regressions (> ${baseAudit.auditThreshold}% vs v${baselineVersion})\n\n`;
  detail += renderAuditTable(baseAudit.lowVarRegressions);
  detail += '\n';
}

if (baseAudit.highVarWatchlist.length > 0) {
  detail += `### High-Variance Watchlist (Informational — Noisy Runner or Overlapping IQR)\n\n`;
  detail += renderAuditTable(baseAudit.highVarWatchlist, 30);
  detail += '\n';
}

if (compareAudit) {
  detail += `### Run-to-Run Diff Audit (vs \`--compare ${compareDir}\`)\n\n`;
  detail += `- **Audited pairs:** ${compareAudit.totalPairs} | **Pass:** ${compareAudit.fasterOrParity} | **Low-variance regressions:** **${compareAudit.lowVarRegressions.length}** | **Noisy watchlist:** ${compareAudit.highVarWatchlist.length}\n\n`;
  if (compareAudit.lowVarRegressions.length > 0) {
    detail += renderAuditTable(compareAudit.lowVarRegressions);
    detail += '\n';
  }
}

// Runner dispersion transparency table
detail += '### Runner Stability Overview (Share of Cells with IQR > 8%)\n\n';
detail += '| Platform | Compiler | CPU | Cells | Noisy Entries |\n';
detail += '|----------|----------|-----|------:|--------------:|\n';
for (const plat of allPlatforms) {
  const platRuns = benchmarks.filter((b) => platformKey(b.metadata) === plat);
  const sample = pickHeadlineBench(plat);
  let totalE = 0;
  let noisyE = 0;
  for (const r of platRuns) {
    for (const e of r.entries || []) {
      totalE++;
      if (e.noisy) noisyE++;
    }
  }
  const pct = totalE > 0 ? ((noisyE / totalE) * 100).toFixed(1) : '0.0';
  detail += `| ${platformLabel(plat)} | ${compilerShort(sample.metadata.compiler)} | ${sample.metadata.cpuModel} | ${platRuns.length} | ${noisyE}/${totalE} (${pct}%) |\n`;
}

// 1. Full Hash-Family Node.js Version Scaling Matrix (Node 18–26 × 8 platforms)
if (allNodeMajors.length > 1) {
  detail += '\n## Full Hash-Family Node.js Scaling Matrix (Node 18–26 × All 8 Prebuilt Platforms)\n\n';
  detail += '> Official Node.js `win-arm64` binaries start at Node 20; `zlib.crc32` was introduced in Node 20.15 / 22.2.\n\n';

  for (const algo of ALGORITHMS) {
    detail += `### ${ALGO_DISPLAY[algo]} Mixed Keys Latency — Buffer Output (ns/op — lower is better)\n\n`;
    detail += '| Platform | Compiler |' + allNodeMajors.map((v) => ` Node ${v} |`).join('') + '\n';
    detail += '|----------|----------|' + allNodeMajors.map(() => '--------:|').join('') + '\n';
    for (const plat of allPlatforms) {
      const sample = pickHeadlineBench(plat);
      const cells = allNodeMajors.map((v) => {
        const b = benchmarks.find((x) => platformKey(x.metadata) === plat && nodeMajor(x.metadata) === v);
        return b ? fmtNs(findEntry(b, 'workloads', 'mixed_keys_buf_buf_out', 'current', algo, 'buffer')) : '—';
      });
      detail += `| ${platformLabel(plat)} | ${compilerShort(sample.metadata.compiler)} | ${cells.join(' | ')} |\n`;
    }
    detail += '\n';
  }

  for (const algo of ALGORITHMS) {
    detail += `### ${ALGO_DISPLAY[algo]} Distinct-Data 32 MB Streaming Throughput (64 KB chunks, GB/s — higher is better)\n\n`;
    detail += '| Platform | Compiler |' + allNodeMajors.map((v) => ` Node ${v} |`).join('') + '\n';
    detail += '|----------|----------|' + allNodeMajors.map(() => '--------:|').join('') + '\n';
    for (const plat of allPlatforms) {
      const sample = pickHeadlineBench(plat);
      const cells = allNodeMajors.map((v) => {
        const b = benchmarks.find((x) => platformKey(x.metadata) === plat && nodeMajor(x.metadata) === v);
        return b ? fmtGbps(findEntry(b, 'streaming', 'stream_32mb_64KB', 'current', algo, 'stream_buffer')) : '—';
      });
      detail += `| ${platformLabel(plat)} | ${compilerShort(sample.metadata.compiler)} | ${cells.join(' | ')} |\n`;
    }
    detail += '\n';
  }
}

// 2. Neutral One-Shot Size Sweep (0 B -> 16 MB, Node 24 LTS Headline)
const smallSizes = [0, 16, 64, 256, 1024];
const largeSizes = [1024, 4096, 16384, 65536, 262144, 1048576, 16777216];

detail += '\n## One-Shot Binary Size Sweep (Neutral Powers of 2/4, Distinct Rings — Node 24 LTS Headline)\n\n';
detail += '### Small-Input Latency — Buffer Output (0 B → 1 KB, ns/op — lower is better)\n\n';
detail += '| Platform | Variant |' + smallSizes.map((s) => ` ${sizeLabel(s)} |`).join('') + '\n';
detail += '|----------|---------|' + smallSizes.map(() => '------:|').join('') + '\n';

for (const b of headlineBenches) {
  const plat = platformLabel(platformKey(b.metadata));
  for (const algo of ALGORITHMS) {
    for (const [comp, label] of [
      ['current', `${ALGO_DISPLAY[algo]}.hash`],
      ['baseline', `v${baselineVersion} ${ALGO_DISPLAY[algo]}.hash`]
    ]) {
      const cells = smallSizes.map((s) =>
        fmtNs(findEntry(b, 'oneshot', `oneshot_buf_${sizeLabel(s)}`, comp, algo, 'buffer'))
      );
      if (cells.some((c) => c !== '-')) {
        detail += `| ${plat} | ${label} | ${cells.join(' | ')} |\n`;
      }
    }
  }
}

detail += '\n### Small-Input Latency — Integer Output (0 B → 1 KB, ns/op — lower is better)\n\n';
detail += '| Platform | Variant |' + smallSizes.map((s) => ` ${sizeLabel(s)} |`).join('') + '\n';
detail += '|----------|---------|' + smallSizes.map(() => '------:|').join('') + '\n';

for (const b of headlineBenches) {
  const plat = platformLabel(platformKey(b.metadata));
  const intRows = [
    ...ALGORITHMS.map((a) => ['current', a, `${ALGO_DISPLAY[a]}.hashInt`]),
    ['zlib', 'crc32', 'zlib.crc32']
  ];
  for (const [comp, algo, label] of intRows) {
    const cells = smallSizes.map((s) =>
      fmtNs(findEntry(b, 'oneshot', `oneshot_int_${sizeLabel(s)}`, comp, algo, 'int'))
    );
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
  const tpRows = [
    ...ALGORITHMS.map((a) => ['current', a, 'buffer', 'buf', `${ALGO_DISPLAY[a]}.hash`]),
    ...ALGORITHMS.map((a) => ['baseline', a, 'buffer', 'buf', `v${baselineVersion} ${ALGO_DISPLAY[a]}.hash`]),
    ['zlib', 'crc32', 'int', 'int', 'zlib.crc32']
  ];
  for (const [comp, algo, contract, prefix, label] of tpRows) {
    const cells = largeSizes.map((s) =>
      fmtGbps(findEntry(b, 'oneshot', `oneshot_${prefix}_${sizeLabel(s)}`, comp, algo, contract))
    );
    if (cells.some((c) => c !== '-')) {
      detail += `| ${plat} | ${label} | ${cells.join(' | ')} |\n`;
    }
  }
}

// 3. Distinct-Data 32 MB Streaming Size Sweep
const streamChunks = [4096, 16384, 65536, 262144, 1048576];
detail += '\n## Distinct-Data 32 MB Streaming Sweep (4 KB → 1 MB Chunks, GB/s — Node 24 LTS Headline)\n\n';
detail += '| Platform | Variant |' + streamChunks.map((s) => ` ${sizeLabel(s)} |`).join('') + '\n';
detail += '|----------|---------|' + streamChunks.map(() => '------:|').join('') + '\n';

for (const b of headlineBenches) {
  const plat = platformLabel(platformKey(b.metadata));
  const rows = [
    ...ALGORITHMS.map((a) => ['current', a, 'stream_buffer', ALGO_DISPLAY[a]]),
    ...ALGORITHMS.map((a) => ['baseline', a, 'stream_buffer', `v${baselineVersion} ${ALGO_DISPLAY[a]}`]),
    ['zlib', 'crc32', 'stream_int', 'zlib.crc32']
  ];
  for (const [comp, algo, contract, label] of rows) {
    const cells = streamChunks.map((s) =>
      fmtGbps(findEntry(b, 'streaming', `stream_32mb_${sizeLabel(s)}`, comp, algo, contract))
    );
    if (cells.some((c) => c !== '-')) {
      detail += `| ${plat} | ${label} | ${cells.join(' | ')} |\n`;
    }
  }
}

// 4. Real-World Mixed Workloads (Node 24 LTS Headline)
detail += '\n## Real-World Mixed Workloads (ns/op — Node 24 LTS Headline)\n\n';
const workloadRows = [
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
];

detail += '| Workload |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|----------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const [scenario, comp, algo, contract, label] of workloadRows) {
  const cells = headlineBenches.map((b) => fmtNs(findEntry(b, 'workloads', scenario, comp, algo, contract)));
  if (cells.some((c) => c !== '-')) {
    detail += `| ${label} | ${cells.join(' | ')} |\n`;
  }
}

// 5. Binary Views & Seed/Secret/Lifecycle Overhead
detail += '\n## Binary Input-Type Overhead (`XXH3.hashInt`, Node 24 LTS Headline)\n\n';
const viewNames = ['Buffer', 'Uint8Array', 'Uint8Array(offset)', 'Int32Array', 'DataView', 'ArrayBuffer', 'SharedArrayBuffer'];
detail += '### 64 B Latency (ns/op)\n\n';
detail += '| View Type |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-----------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const view of viewNames) {
  const cells = headlineBenches.map((b) => {
    const e = (b.entries || []).find(
      (x) => x.suite === 'binary_views' && x.competitor === 'current' && x.algorithm === 'xxh3' && x.size_bytes === 64 && x.view_type === view
    );
    return fmtNs(e);
  });
  if (cells.some((c) => c !== '-')) detail += `| \`${view}\` | ${cells.join(' | ')} |\n`;
}

detail += '\n### 64 KB Throughput (GB/s)\n\n';
detail += '| View Type |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-----------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const view of viewNames) {
  const cells = headlineBenches.map((b) => {
    const e = (b.entries || []).find(
      (x) => x.suite === 'binary_views' && x.competitor === 'current' && x.algorithm === 'xxh3' && x.size_bytes === 65536 && x.view_type === view
    );
    return fmtGbps(e);
  });
  if (cells.some((c) => c !== '-')) detail += `| \`${view}\` | ${cells.join(' | ')} |\n`;
}

detail += '\n## Seed, Secret & Streaming Lifecycle Overhead (64 B, ns/op — Node 24 LTS Headline)\n\n';
const lifecycleRows = [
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
];

detail += '| Operation |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-----------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const [scenario, comp, algo, contract, label] of lifecycleRows) {
  const cells = headlineBenches.map((b) => fmtNs(findEntry(b, 'lifecycle', scenario, comp, algo, contract)));
  if (cells.some((c) => c !== '-')) detail += `| \`${label}\` | ${cells.join(' | ')} |\n`;
}

// 6. Async Stream Throughput (16 MB distinct chunks — full hash family + competitors)
detail += '\n## Async Stream Throughput (16 MB Distinct Chunks via Node `Readable`, GB/s — Node 24 LTS Headline)\n\n';
const asyncRows = [];
for (const chunkLbl of ['16KBx1024', '64KBx256']) {
  for (const algo of ALGORITHMS) {
    asyncRows.push([`async_stream_buf_${chunkLbl}`, 'current', algo, 'stream_buffer', `${ALGO_DISPLAY[algo]}.hashStream(${chunkLbl})`]);
    asyncRows.push([`async_stream_buf_${chunkLbl}`, 'baseline', algo, 'stream_buffer', `v${baselineVersion} ${ALGO_DISPLAY[algo]} Readable [emul] (${chunkLbl})`]);
  }
  asyncRows.push([`async_stream_int_${chunkLbl}`, 'zlib', 'crc32', 'stream_int', `zlib.crc32 Readable [emul] (${chunkLbl})`]);
}

detail += '| Stream Case |' + headlineBenches.map((b) => ` ${platformLabel(platformKey(b.metadata))} |`).join('') + '\n';
detail += '|-------------|' + headlineBenches.map(() => '------:|').join('') + '\n';
for (const [scenario, comp, algo, contract, label] of asyncRows) {
  const cells = headlineBenches.map((b) => fmtGbps(findEntry(b, 'stream_async', scenario, comp, algo, contract)));
  if (cells.some((c) => c !== '-')) detail += `| \`${label}\` | ${cells.join(' | ')} |\n`;
}

// ── Write Outputs FIRST (even if regression gate will exit non-zero) ──
const fullReport = md + detail;
fs.appendFileSync(outputFile, fullReport, 'utf8');
if (markdownOutPath) {
  fs.writeFileSync(markdownOutPath, fullReport, 'utf8');
}
console.log(`Summary written to ${outputFile} (${(Buffer.byteLength(fullReport, 'utf8') / 1024).toFixed(1)} KB)`);
console.log(md);

// ── Enforce Completeness & Regression Gate ──
const totalGateFailures =
  baseAudit.lowVarRegressions.length +
  (compareAudit ? compareAudit.lowVarRegressions.length : 0);

const regressionFailed = failOnRegressionPct != null && failOnRegressionPct > 0 && totalGateFailures > 0;
const completenessFailed = completenessIssues.length > 0;
const gateFailed = regressionFailed || completenessFailed;

if (readmePath && !gateFailed) {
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

if (completenessFailed) {
  console.error('\nCOMPLETENESS GATE FAILED:');
  for (const issue of completenessIssues) {
    console.error(`  - ${issue}`);
  }
}

if (regressionFailed) {
  console.error(
    `\nREGRESSION GATE FAILED: ${totalGateFailures} low-variance cell(s) regressed > ${failOnRegressionPct}% (IQR <= ${LOW_VARIANCE_IQR_MAX}% with non-overlapping p25/p75). See Regression & Variance Audit above.`
  );
}

if (gateFailed) {
  process.exit(1);
}
