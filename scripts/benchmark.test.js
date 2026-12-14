'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
  createCompetitors,
  buildCorpus,
  verifyCompetitors,
  parseLinuxCpuInfo
} = require('../benchmark');

const SUMMARY_SCRIPT = path.resolve(__dirname, '..', 'benchmark-summary.js');

const sharedCorpus = buildCorpus();

function makeEntry(overrides) {
  return {
    suite: 'oneshot',
    scenario: 'oneshot_buf_64B',
    competitor: 'current',
    algorithm: 'xxh3',
    contract: 'buffer',
    emulated: false,
    label: 'current.XXH3.hash(64B)',
    bytes: 64,
    iters: 10000,
    median_ns: 100,
    p25_ns: 99,
    p75_ns: 101,
    iqr_pct: 2.0,
    mad_pct: 1.0,
    min_ns: 98,
    max_ns: 102,
    noisy: false,
    ...overrides
  };
}

function makeRun({ platform = 'linux-x64-glibc', nodeMajor = 24, baselineVersion = '2.1.2', entries }) {
  return {
    metadata: {
      schemaVersion: 2,
      platform,
      os: platform.startsWith('win32') ? 'win32' : platform.startsWith('darwin') ? 'darwin' : 'linux',
      arch: platform.includes('arm64') ? 'arm64' : 'x64',
      libc: platform.includes('musl') ? 'musl' : platform.includes('glibc') ? 'glibc' : null,
      cpuModel: 'Test CPU',
      nodeVersion: `v${nodeMajor}.0.0`,
      nodeMajor,
      compiler: 'Clang 22.1.8',
      baselineVersion,
      measuredRuns: 7
    },
    entries
  };
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xxh-bench-test-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runSummary(args) {
  return spawnSync(process.execPath, [SUMMARY_SCRIPT, ...args], { encoding: 'utf8' });
}

test('verifyCompetitors passes on valid competitors across all timed sizes, workloads, views, and facades', async () => {
  const competitors = createCompetitors();
  await verifyCompetitors(competitors, sharedCorpus);
});

test('verifyCompetitors catches a broken 64-byte XXH3 Buffer fast path', async () => {
  const competitors = createCompetitors();
  const cur = competitors.find((c) => c.id === 'current');
  const orig = cur.algorithms.xxh3.hashBuffer.fn;
  cur.algorithms.xxh3.hashBuffer.fn = (buf) => (buf.byteLength === 64 ? Buffer.alloc(8) : orig(buf));

  await assert.rejects(
    () => verifyCompetitors(competitors, sharedCorpus),
    /64B|mismatch|one-shot/i
  );
});

test('verifyCompetitors catches a broken 128 KB string workload fast path', async () => {
  const competitors = createCompetitors();
  const cur = competitors.find((c) => c.id === 'current');
  const orig = cur.algorithms.xxh3.hashStringBuffer.fn;
  cur.algorithms.xxh3.hashStringBuffer.fn = (str) => (str.length >= 100000 ? Buffer.alloc(8) : orig(str));

  await assert.rejects(
    () => verifyCompetitors(competitors, sharedCorpus),
    /doc128k_0/i
  );
});

test('verifyCompetitors catches a broken DataView binary view path', async () => {
  const competitors = createCompetitors();
  const cur = competitors.find((c) => c.id === 'current');
  const orig = cur.algorithms.xxh3.hashInt.fn;
  cur.algorithms.xxh3.hashInt.fn = (input) => (input instanceof DataView ? 0n : orig(input));

  await assert.rejects(
    () => verifyCompetitors(competitors, sharedCorpus),
    /DataView/i
  );
});

test('parseLinuxCpuInfo identifies ARM64 Neoverse parts and x86 model names', () => {
  assert.equal(
    parseLinuxCpuInfo('processor\t: 0\nCPU implementer\t: 0x41\nCPU part\t: 0xd49\n'),
    'ARM Neoverse-N2'
  );
  assert.equal(
    parseLinuxCpuInfo('processor\t: 0\nCPU implementer\t: 0x41\nCPU part\t: 0xd0c\n'),
    'ARM Neoverse-N1'
  );
  assert.equal(
    parseLinuxCpuInfo('processor\t: 0\nCPU implementer\t: 0x41\nCPU part\t: 0x999\n'),
    'ARM64 (0x41:0x999)'
  );
  assert.equal(
    parseLinuxCpuInfo('processor\t: 0\nmodel name\t: AMD EPYC 7763 64-Core Processor\n'),
    'AMD EPYC 7763 64-Core Processor'
  );
});

test('benchmark-summary self-comparison produces zero false regressions across distinct binary_views', () => {
  withTempDir((dir) => {
    const artDir = path.join(dir, 'artifacts');
    fs.mkdirSync(artDir);
    const entries = [
      makeEntry({ competitor: 'current', median_ns: 100, p25_ns: 99, p75_ns: 101 }),
      makeEntry({ competitor: 'baseline', median_ns: 200, p25_ns: 198, p75_ns: 202 }),
      // Simulate distinct latencies across binary_views sharing the same scenario name (legacy & new).
      makeEntry({
        suite: 'binary_views',
        scenario: 'views_64KB_xxh64_current',
        competitor: 'current',
        algorithm: 'xxh64',
        contract: 'int',
        view_type: 'Buffer',
        median_ns: 3700,
        p25_ns: 3690,
        p75_ns: 3710,
        iqr_pct: 0.5
      }),
      makeEntry({
        suite: 'binary_views',
        scenario: 'views_64KB_xxh64_current',
        competitor: 'current',
        algorithm: 'xxh64',
        contract: 'int',
        view_type: 'SharedArrayBuffer',
        median_ns: 4500,
        p25_ns: 4490,
        p75_ns: 4510,
        iqr_pct: 0.4
      })
    ];
    fs.writeFileSync(path.join(artDir, 'run.json'), JSON.stringify(makeRun({ entries })));
    const outFile = path.join(dir, 'summary.md');

    const res = runSummary([artDir, outFile, '--compare', artDir, '--fail-on-regression', '5']);
    assert.equal(res.status, 0, `expected exit 0, stderr=${res.stderr}`);
    const report = fs.readFileSync(outFile, 'utf8');
    assert.match(report, /Run-to-Run Diff Audit/);
    assert.match(report, /\*\*Low-variance regressions:\*\* \*\*0\*\*/);
    assert.match(report, /\*\*Noisy watchlist:\*\* 0/);
  });
});

test('benchmark-summary throws on duplicate entry keys instead of silently overwriting', () => {
  withTempDir((dir) => {
    const artDir = path.join(dir, 'artifacts');
    fs.mkdirSync(artDir);
    const entries = [
      makeEntry({ competitor: 'current', median_ns: 100 }),
      makeEntry({ competitor: 'current', median_ns: 120 }),
      makeEntry({ competitor: 'baseline', median_ns: 200 })
    ];
    fs.writeFileSync(path.join(artDir, 'run.json'), JSON.stringify(makeRun({ entries })));
    const outFile = path.join(dir, 'summary.md');

    const res = runSummary([artDir, outFile, '--fail-on-regression', '5']);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Duplicate benchmark entry key/);
  });
});

test('benchmark-summary fails gate on missing baseline pairs, partial matrix, and wrong baseline version', () => {
  withTempDir((dir) => {
    // 1. Zero baseline pairs must fail --fail-on-regression 5
    const noBaseDir = path.join(dir, 'no-base');
    fs.mkdirSync(noBaseDir);
    fs.writeFileSync(
      path.join(noBaseDir, 'run.json'),
      JSON.stringify(makeRun({ baselineVersion: null, entries: [makeEntry({ competitor: 'current' })] }))
    );
    const r1 = runSummary([noBaseDir, path.join(dir, 'out1.md'), '--fail-on-regression', '5']);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /Zero matched baseline pairs/);

    // 2. Partial matrix must fail --require-full-matrix and block README update even when --fail-on-regression 0
    const partialDir = path.join(dir, 'partial');
    fs.mkdirSync(partialDir);
    fs.writeFileSync(
      path.join(partialDir, 'run.json'),
      JSON.stringify(makeRun({
        baselineVersion: '2.2.0',
        entries: [
          makeEntry({ competitor: 'current', median_ns: 100 }),
          makeEntry({ competitor: 'baseline', median_ns: 200 })
        ]
      }))
    );
    const readmeFile = path.join(dir, 'README.md');
    const originalReadme = '<!-- BENCHMARK_RESULTS_START -->\nOLD\n<!-- BENCHMARK_RESULTS_END -->\n';
    fs.writeFileSync(readmeFile, originalReadme);

    const r2 = runSummary([
      partialDir,
      path.join(dir, 'out2.md'),
      '--fail-on-regression', '0',
      '--require-full-matrix',
      '--require-baseline-version', '2.1.2',
      '--readme', readmeFile
    ]);
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /Missing 38\/39 expected matrix cell/);
    assert.match(r2.stderr, /baselineVersion=2\.2\.0, expected 2\.1\.2/);
    assert.equal(fs.readFileSync(readmeFile, 'utf8'), originalReadme, 'README must not be modified on failed completeness');
  });
});

test('benchmark-summary gates low-variance regressions while routing noisy regressions to watchlist', () => {
  withTempDir((dir) => {
    // Low-variance >5% regression fails AND writes markdown report first
    const regDir = path.join(dir, 'reg');
    fs.mkdirSync(regDir);
    fs.writeFileSync(
      path.join(regDir, 'run.json'),
      JSON.stringify(makeRun({
        entries: [
          makeEntry({ competitor: 'current', median_ns: 120, p25_ns: 119, p75_ns: 121, iqr_pct: 1.7 }),
          makeEntry({ competitor: 'baseline', median_ns: 100, p25_ns: 99, p75_ns: 101, iqr_pct: 2.0 })
        ]
      }))
    );
    const mdOut = path.join(dir, 'reg-report.md');
    const r1 = runSummary([regDir, path.join(dir, 'sum1.md'), '--markdown-out', mdOut, '--fail-on-regression', '5']);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /REGRESSION GATE FAILED: 1 low-variance/);
    assert.ok(fs.existsSync(mdOut), 'markdown-out must still be written on gate failure');

    // High-variance >5% regression passes gate and appears in watchlist
    const noisyDir = path.join(dir, 'noisy');
    fs.mkdirSync(noisyDir);
    fs.writeFileSync(
      path.join(noisyDir, 'run.json'),
      JSON.stringify(makeRun({
        entries: [
          makeEntry({ competitor: 'current', median_ns: 120, p25_ns: 112, p75_ns: 128, iqr_pct: 13.3, noisy: true }),
          makeEntry({ competitor: 'baseline', median_ns: 100, p25_ns: 99, p75_ns: 101, iqr_pct: 2.0 })
        ]
      }))
    );
    const out2 = path.join(dir, 'sum2.md');
    const r2 = runSummary([noisyDir, out2, '--fail-on-regression', '5']);
    assert.equal(r2.status, 0, `expected exit 0 for noisy watchlist, stderr=${r2.stderr}`);
    assert.match(fs.readFileSync(out2, 'utf8'), /High-Variance Watchlist/);
  });
});

test('benchmark-summary generates valid SVG charts and embeds them in README without raw tables', () => {
  withTempDir((dir) => {
    const artDir = path.join(dir, 'artifacts');
    const chartsDir = path.join(dir, 'assets');
    fs.mkdirSync(artDir);

    const entries = [
      makeEntry({
        suite: 'streaming',
        scenario: 'stream_32mb_64KB',
        competitor: 'current',
        algorithm: 'xxh3',
        contract: 'stream_buffer',
        bytes: 33554432,
        median_ns: 1000000,
        median_gbps: 33.55,
        p25_ns: 995000,
        p75_ns: 1005000,
        iqr_pct: 1.0
      }),
      makeEntry({
        suite: 'streaming',
        scenario: 'stream_32mb_64KB',
        competitor: 'baseline',
        algorithm: 'xxh3',
        contract: 'stream_buffer',
        bytes: 33554432,
        median_ns: 2000000,
        median_gbps: 16.78,
        p25_ns: 1990000,
        p75_ns: 2010000,
        iqr_pct: 1.0
      }),
      makeEntry({
        suite: 'streaming',
        scenario: 'stream_32mb_64KB',
        competitor: 'zlib',
        algorithm: 'crc32',
        contract: 'stream_int',
        bytes: 33554432,
        median_ns: 6000000,
        median_gbps: 5.59,
        p25_ns: 5950000,
        p75_ns: 6050000,
        iqr_pct: 1.7
      }),
      makeEntry({
        suite: 'workloads',
        scenario: 'mixed_keys_buf_int_out',
        competitor: 'current',
        algorithm: 'xxh3',
        contract: 'int',
        bytes: 46,
        median_ns: 62.5,
        p25_ns: 62.0,
        p75_ns: 63.0,
        iqr_pct: 1.6
      }),
      makeEntry({
        suite: 'workloads',
        scenario: 'mixed_keys_buf_int_out',
        competitor: 'zlib',
        algorithm: 'crc32',
        contract: 'int',
        bytes: 46,
        median_ns: 118.4,
        p25_ns: 110.0,
        p75_ns: 126.0,
        iqr_pct: 13.5,
        noisy: true
      }),
      makeEntry({
        suite: 'workloads',
        scenario: 'mixed_keys_buf_buf_out',
        competitor: 'current',
        algorithm: 'xxh3',
        contract: 'buffer',
        bytes: 46,
        median_ns: 95.0,
        p25_ns: 94.0,
        p75_ns: 96.0,
        iqr_pct: 2.1
      }),
      makeEntry({
        suite: 'workloads',
        scenario: 'mixed_keys_buf_buf_out',
        competitor: 'baseline',
        algorithm: 'xxh3',
        contract: 'buffer',
        bytes: 46,
        median_ns: 570.0,
        p25_ns: 565.0,
        p75_ns: 575.0,
        iqr_pct: 1.8
      })
    ];

    fs.writeFileSync(path.join(artDir, 'run.json'), JSON.stringify(makeRun({ entries })));
    const readmeFile = path.join(dir, 'README.md');
    fs.writeFileSync(readmeFile, '# Title\n\n<!-- BENCHMARK_RESULTS_START -->\nOLD\n<!-- BENCHMARK_RESULTS_END -->\n');

    const res = runSummary([
      artDir,
      path.join(dir, 'summary.md'),
      '--fail-on-regression', '5',
      '--charts-dir', chartsDir,
      '--readme', readmeFile
    ]);
    assert.equal(res.status, 0, `expected exit 0, stderr=${res.stderr}`);

    const streamSvg = fs.readFileSync(path.join(chartsDir, 'benchmark-streaming.svg'), 'utf8');
    const latSvg = fs.readFileSync(path.join(chartsDir, 'benchmark-latency.svg'), 'utf8');
    assert.match(streamSvg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(streamSvg, /33\.55 GB\/s/);
    assert.match(streamSvg, /<\/svg>\n$/);
    assert.doesNotMatch(streamSvg, /NaN|undefined/);

    assert.match(latSvg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(latSvg, /62\.5 ns/);
    assert.match(latSvg, /118\.4⚠ ns/);
    assert.match(latSvg, /\(6\.0×\)/);
    assert.match(latSvg, /<\/svg>\n$/);
    assert.doesNotMatch(latSvg, /NaN|undefined/);

    const updatedReadme = fs.readFileSync(readmeFile, 'utf8');
    assert.match(
      updatedReadme,
      /!\[32 MB Distinct-Chunk Streaming Throughput \(Node 24 LTS\)\]\(https:\/\/raw\.githubusercontent\.com\/ktrongnhan\/xxhash-addon\/master\/assets\/benchmark-streaming\.svg\)/
    );
    assert.match(
      updatedReadme,
      /!\[Mixed Real-World Keys Latency \(Node 24 LTS\)\]\(https:\/\/raw\.githubusercontent\.com\/ktrongnhan\/xxhash-addon\/master\/assets\/benchmark-latency\.svg\)/
    );
    assert.match(updatedReadme, /GitHub Actions Benchmarks/);
    assert.doesNotMatch(updatedReadme, /<details>|Full numeric tables|\| Platform \| Compiler \|/);
  });
});

test('benchmark-summary propagates dynamic xxhashVersion and Node headline title without hardcoding', () => {
  withTempDir((dir) => {
    const artDir = path.join(dir, 'artifacts');
    const chartsDir = path.join(dir, 'assets');
    fs.mkdirSync(artDir);
    const run = makeRun({
      nodeMajor: 22,
      entries: [
        makeEntry({
          suite: 'streaming',
          scenario: 'stream_32mb_64KB',
          competitor: 'current',
          algorithm: 'xxh3',
          contract: 'stream_buffer',
          bytes: 33554432,
          median_ns: 1000000,
          median_gbps: 33.55
        }),
        makeEntry({
          suite: 'streaming',
          scenario: 'stream_32mb_64KB',
          competitor: 'baseline',
          algorithm: 'xxh3',
          contract: 'stream_buffer',
          bytes: 33554432,
          median_ns: 2000000,
          median_gbps: 16.78
        })
      ]
    });
    run.metadata.xxhashVersion = '0.9.0';
    fs.writeFileSync(path.join(artDir, 'run.json'), JSON.stringify(run));
    const summaryFile = path.join(dir, 'summary.md');

    const res = runSummary([artDir, summaryFile, '--charts-dir', chartsDir]);
    assert.equal(res.status, 0, `expected exit 0, stderr=${res.stderr}`);
    const report = fs.readFileSync(summaryFile, 'utf8');
    assert.match(report, /Node 22 LTS Headline/);
    assert.doesNotMatch(report, /Node 24 LTS Headline/);
    assert.match(report, /xxHash v0\.9\.0/);
    assert.match(fs.readFileSync(path.join(chartsDir, 'benchmark-streaming.svg'), 'utf8'), /xxHash v0\.9\.0/);
  });
});

test('benchmark-summary does not write SVG charts when completeness or regression gate fails', () => {
  withTempDir((dir) => {
    const artDir = path.join(dir, 'artifacts');
    const chartsDir = path.join(dir, 'assets');
    fs.mkdirSync(artDir);
    fs.writeFileSync(
      path.join(artDir, 'run.json'),
      JSON.stringify(makeRun({
        entries: [
          makeEntry({ competitor: 'current', median_ns: 130, p25_ns: 129, p75_ns: 131, iqr_pct: 1.5 }),
          makeEntry({ competitor: 'baseline', median_ns: 100, p25_ns: 99, p75_ns: 101, iqr_pct: 2.0 })
        ]
      }))
    );

    const res = runSummary([
      artDir,
      path.join(dir, 'summary.md'),
      '--fail-on-regression', '5',
      '--charts-dir', chartsDir
    ]);
    assert.equal(res.status, 1);
    assert.equal(fs.existsSync(chartsDir), false, 'charts-dir must not be created when gate fails');
  });
});

