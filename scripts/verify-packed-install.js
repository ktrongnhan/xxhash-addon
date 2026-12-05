'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { PLATFORMS } = require('./platforms.js');
const { tarballFilename } = require('./verify-release.js');

const execFileAsync = promisify(execFile);
const VALID_PMS = new Set(['npm', 'pnpm', 'yarn-v1', 'yarn-nm', 'yarn-pnp']);

function runCmd(cmd, args, options = {}) {
  const isJsScript = /\.(c?js|mjs)$/.test(cmd);
  if (isJsScript) {
    return execFileAsync(process.execPath, [cmd, ...args], {
      maxBuffer: 16 * 1024 * 1024,
      ...options,
    });
  }
  return execFileAsync(cmd, args, {
    shell: process.platform === 'win32',
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

function runNpm(args, options = {}) {
  return runCmd('npm', args, options);
}

async function packToDir(pkgDir, destDir, cacheDir) {
  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const tgzName = tarballFilename(pkgJson.name, pkgJson.version);
  await runNpm(['pack', '--quiet', '--pack-destination', destDir], {
    cwd: pkgDir,
    env: { ...process.env, npm_config_cache: cacheDir },
  });
  const tgzPath = path.join(destDir, tgzName);
  assert.ok(fs.existsSync(tgzPath), `Expected packed tarball at ${tgzPath}`);
  const tgzBuf = fs.readFileSync(tgzPath);
  const shasum = crypto.createHash('sha1').update(tgzBuf).digest('hex');
  const integrity = 'sha512-' + crypto.createHash('sha512').update(tgzBuf).digest('base64');
  return { pkgJson, tgzName, tgzBuf, shasum, integrity };
}

function startMockRegistry(packages) {
  const byName = new Map();
  const byTarball = new Map();
  const downloadedTarballs = new Set();
  for (const pkg of packages) {
    byName.set(pkg.pkgJson.name, pkg);
    byTarball.set(pkg.tgzName, pkg.tgzBuf);
  }

  let baseUrl = '';
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, baseUrl);
    if (reqUrl.pathname.startsWith('/-/tarballs/')) {
      const tgzName = decodeURIComponent(reqUrl.pathname.slice('/-/tarballs/'.length));
      const buf = byTarball.get(tgzName);
      if (!buf) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      downloadedTarballs.add(tgzName);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length });
      res.end(buf);
      return;
    }

    const pkgName = decodeURIComponent(reqUrl.pathname.slice(1));
    const pkg = byName.get(pkgName);
    if (!pkg) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const version = pkg.pkgJson.version;
    const packument = {
      name: pkgName,
      'dist-tags': { latest: version },
      time: {
        created: '2025-01-01T00:00:00.000Z',
        modified: '2025-01-01T00:00:00.000Z',
        [version]: '2025-01-01T00:00:00.000Z',
      },
      versions: {
        [version]: {
          ...pkg.pkgJson,
          dist: {
            tarball: `${baseUrl}/-/tarballs/${encodeURIComponent(pkg.tgzName)}`,
            shasum: pkg.shasum,
            integrity: pkg.integrity,
          },
        },
      },
    };
    const body = Buffer.from(JSON.stringify(packument));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length });
    res.end(body);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve({
        url: baseUrl,
        downloadedTarballs,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function defaultPmBin(pm) {
  if (pm === 'npm') return 'npm';
  if (pm === 'pnpm') return 'pnpm';
  return 'yarn';
}

function buildYarnBerryConfig({ registryUrl, nodeLinker, cacheDir }) {
  const normalizedCache = cacheDir ? cacheDir.replace(/\\/g, '/') : './.yarn/cache';
  if (nodeLinker === 'pnp') {
    return [
      `nodeLinker: ${nodeLinker}`,
      'pnpEnableEsmLoader: true',
      `npmRegistryServer: "${registryUrl}"`,
      'npmMinimalAgeGate: 0',
      'unsafeHttpWhitelist:',
      '  - "127.0.0.1"',
      '  - "localhost"',
      'enableScripts: false',
      'enableTelemetry: false',
      'enableGlobalCache: false',
      `cacheFolder: "${normalizedCache}"`,
      '',
    ].join('\n');
  }
  return [
    `nodeLinker: ${nodeLinker}`,
    `npmRegistryServer: "${registryUrl}"`,
    'npmMinimalAgeGate: 0',
    'unsafeHttpWhitelist:',
    '  - "127.0.0.1"',
    '  - "localhost"',
    'enableScripts: false',
    'enableTelemetry: false',
    'enableGlobalCache: false',
    `cacheFolder: "${normalizedCache}"`,
    '',
  ].join('\n');
}

function runConsumerNode(pm, pmBin, args, options) {
  if (pm === 'yarn-nm' || pm === 'yarn-pnp') {
    return runCmd(pmBin, ['node', ...args], options);
  }
  return execFileAsync(process.execPath, args, {
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

async function verifyPackedInstall({
  rootDir,
  npmDir,
  target,
  consumerDir: customConsumerDir,
  pm = 'npm',
  pmBin = null,
}) {
  if (!VALID_PMS.has(pm)) {
    throw new Error(`Unsupported package manager "${pm}". Expected one of: ${[...VALID_PMS].join(', ')}`);
  }
  const resolvedPmBin = pmBin || defaultPmBin(pm);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `xxhash-verify-${pm}-`));
  const tarballsDir = path.join(tmpRoot, 'tarballs');
  const packCacheDir = path.join(tmpRoot, 'pack-cache');
  const cacheDir = path.join(tmpRoot, 'pm-cache');
  const stubsDir = path.join(tmpRoot, 'stubs');
  const consumerDir = customConsumerDir || path.join(tmpRoot, 'consumer');
  fs.mkdirSync(tarballsDir, { recursive: true });
  fs.mkdirSync(packCacheDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(stubsDir, { recursive: true });
  fs.mkdirSync(consumerDir, { recursive: true });

  let registry = null;
  try {
    const packed = [await packToDir(rootDir, tarballsDir, packCacheDir)];
    const mainVersion = packed[0].pkgJson.version;

    const entries = fs.readdirSync(npmDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    assert.ok(entries.length > 0, `No generated platform packages found in ${npmDir}`);
    const packedNames = new Set();
    for (const entry of entries) {
      const item = await packToDir(path.join(npmDir, entry.name), tarballsDir, packCacheDir);
      packed.push(item);
      packedNames.add(item.pkgJson.name);
    }

    // Serve valid metadata + stub tarballs for any unbuilt platform targets so
    // package managers like pnpm and Yarn Berry resolve all 8 optionalDependencies
    // identically to the real npm registry, while proving they only install `target`.
    for (const spec of PLATFORMS) {
      if (packedNames.has(spec.name)) continue;
      const stubDir = path.join(stubsDir, spec.target);
      fs.mkdirSync(stubDir, { recursive: true });
      const stubManifest = {
        name: spec.name,
        version: mainVersion,
        description: `Unbuilt platform stub (${spec.target})`,
        main: 'index.cjs',
        preferUnplugged: true,
        os: spec.os,
        cpu: spec.cpu,
        ...(spec.libc ? { libc: spec.libc } : {}),
      };
      fs.writeFileSync(path.join(stubDir, 'package.json'), JSON.stringify(stubManifest, null, 2) + '\n');
      fs.writeFileSync(
        path.join(stubDir, 'index.cjs'),
        `throw new Error('Unexpected stub platform loaded: ${spec.name}');\n`
      );
      packed.push(await packToDir(stubDir, tarballsDir, packCacheDir));
    }

    registry = await startMockRegistry(packed);

    fs.writeFileSync(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'verify-consumer', private: true, version: '1.0.0' }, null, 2) + '\n'
    );

    const pmEnv = {
      ...process.env,
      npm_config_cache: cacheDir,
      COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      COREPACK_ENABLE_STRICT: '0',
      YARN_ENABLE_TELEMETRY: '0',
    };

    let installRes;
    if (pm === 'npm') {
      installRes = await runCmd(
        resolvedPmBin,
        [
          'install',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--registry',
          registry.url,
          `xxhash-addon@${mainVersion}`,
        ],
        { cwd: consumerDir, env: pmEnv }
      );
    } else if (pm === 'pnpm') {
      const storeDir = path.join(tmpRoot, 'pnpm-store');
      installRes = await runCmd(
        resolvedPmBin,
        [
          'add',
          '--ignore-scripts',
          `--registry=${registry.url}`,
          `--store-dir=${storeDir}`,
          '--config.manage-package-manager-versions=false',
          '--config.enable-pre-post-scripts=false',
          `xxhash-addon@${mainVersion}`,
        ],
        { cwd: consumerDir, env: pmEnv }
      );
    } else if (pm === 'yarn-v1') {
      installRes = await runCmd(
        resolvedPmBin,
        [
          'add',
          '--ignore-scripts',
          '--registry',
          registry.url,
          '--cache-folder',
          cacheDir,
          '--no-progress',
          '--non-interactive',
          `xxhash-addon@${mainVersion}`,
        ],
        { cwd: consumerDir, env: pmEnv }
      );
    } else {
      const nodeLinker = pm === 'yarn-pnp' ? 'pnp' : 'node-modules';
      fs.writeFileSync(
        path.join(consumerDir, '.yarnrc.yml'),
        buildYarnBerryConfig({ registryUrl: registry.url, nodeLinker, cacheDir: './.yarn/cache' }),
        'utf8'
      );
      fs.writeFileSync(path.join(consumerDir, 'yarn.lock'), '', 'utf8');
      installRes = await runCmd(resolvedPmBin, ['add', `xxhash-addon@${mainVersion}`], {
        cwd: consumerDir,
        env: pmEnv,
      });
    }

    if (installRes.stdout) process.stdout.write(installRes.stdout);
    if (installRes.stderr) process.stderr.write(installRes.stderr);

    if (pm === 'yarn-pnp') {
      assert.ok(fs.existsSync(path.join(consumerDir, '.pnp.cjs')), 'Expected Yarn Berry PnP .pnp.cjs');
      assert.ok(
        !fs.existsSync(path.join(consumerDir, 'node_modules')),
        'Expected Yarn Berry PnP install without node_modules'
      );
    }

    // Verify optionalDependencies selection using the package manager's own resolution
    const probeScript = path.join(consumerDir, '_verify_probe.cjs');
    const allPlatformNames = PLATFORMS.map((p) => p.name);
    fs.writeFileSync(
      probeScript,
      `
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const target = ${JSON.stringify(target)};
const pm = ${JSON.stringify(pm)};
const expectedPkg = '@xxhash-addon/' + target;
const allPlatforms = ${JSON.stringify(allPlatformNames)};

const mainEntry = require.resolve('xxhash-addon');
const mainRequire = createRequire(mainEntry);

const resolved = [];
let expectedErr = null;
for (const name of allPlatforms) {
  try {
    mainRequire.resolve(name);
    resolved.push(name);
  } catch (err) {
    if (name === expectedPkg) expectedErr = err;
  }
}

assert.ok(
  resolved.includes(expectedPkg),
  'Expected ' + expectedPkg + ' to resolve, got: [' + resolved.join(', ') + ']' +
    (expectedErr ? ' (err: ' + expectedErr.message + ')' : '')
);
if (pm !== 'yarn-v1') {
  assert.deepEqual(
    resolved,
    [expectedPkg],
    'Expected ' + pm + ' to install only ' + expectedPkg + ', got: ' + resolved.join(', ')
  );
}

const targetMain = mainRequire.resolve(expectedPkg);
const targetDir = path.dirname(targetMain);
assert.ok(!targetDir.includes('.zip'), 'Expected unplugged directory on disk for native addon, got: ' + targetDir);
assert.ok(fs.existsSync(path.join(targetDir, 'index.cjs')), 'Missing index.cjs in ' + targetDir);
assert.ok(fs.existsSync(path.join(targetDir, 'addon-napi.node')), 'Missing addon-napi.node in ' + targetDir);
assert.ok(fs.existsSync(path.join(targetDir, 'LICENSE')), 'Missing LICENSE in ' + targetDir);
assert.ok(fs.existsSync(path.join(targetDir, 'LICENSE-xxHash')), 'Missing LICENSE-xxHash in ' + targetDir);

const abi = process.versions.modules;
const hasCurrentV8 = fs.existsSync(path.join(targetDir, 'addon-v8-' + abi + '.node'));
process.stdout.write(JSON.stringify({ targetDir, hasCurrentV8, resolved }) + '\\n');
`,
      'utf8'
    );

    const probeRes = await runConsumerNode(pm, resolvedPmBin, ['_verify_probe.cjs'], {
      cwd: consumerDir,
      env: pmEnv,
    });
    const probeLine = probeRes.stdout.trim().split('\n').pop();
    const probe = JSON.parse(probeLine);
    fs.rmSync(probeScript, { force: true });

    // Verify tarball downloads on strict libc-aware package managers
    const expectedMainTgz = tarballFilename('xxhash-addon', mainVersion);
    const expectedPlatTgz = tarballFilename(`@xxhash-addon/${target}`, mainVersion);
    assert.ok(registry.downloadedTarballs.has(expectedMainTgz), `Expected download of ${expectedMainTgz}`);
    assert.ok(registry.downloadedTarballs.has(expectedPlatTgz), `Expected download of ${expectedPlatTgz}`);
    if (pm === 'npm' || pm === 'pnpm') {
      assert.deepEqual(
        [...registry.downloadedTarballs].sort(),
        [expectedMainTgz, expectedPlatTgz].sort(),
        `Expected ${pm} to download only main + ${target} tarballs`
      );
    }

    fs.copyFileSync(path.join(rootDir, 'test', 'consumer', 'imports.mjs'), path.join(consumerDir, 'imports.mjs'));
    fs.copyFileSync(path.join(rootDir, 'xxhash-addon.test.js'), path.join(consumerDir, 'xxhash-addon.test.js'));

    // Verify CJS require, ESM static import, ESM dynamic import, and basic hashing
    const importsRes = await runConsumerNode(pm, resolvedPmBin, ['imports.mjs'], {
      cwd: consumerDir,
      env: pmEnv,
    });
    if (importsRes.stdout) process.stdout.write(importsRes.stdout);
    if (importsRes.stderr) process.stderr.write(importsRes.stderr);

    // Verify full test suite under default engine (V8 Fast API when ABI is packaged)
    const defaultEnv = {
      ...pmEnv,
      XXHASH_ADDON_ENTRY: 'xxhash-addon',
    };
    delete defaultEnv.XXHASH_FORCE_NAPI;
    const testDefaultRes = await runConsumerNode(pm, resolvedPmBin, ['xxhash-addon.test.js'], {
      cwd: consumerDir,
      env: defaultEnv,
    });
    if (testDefaultRes.stdout) process.stdout.write(testDefaultRes.stdout);
    if (testDefaultRes.stderr) process.stderr.write(testDefaultRes.stderr);
    if (probe.hasCurrentV8) {
      assert.match(
        testDefaultRes.stdout,
        /\[engine=v8,/,
        `Expected V8 Fast API engine to load under ${pm} when addon-v8-${process.versions.modules}.node is packaged`
      );
    }

    // Verify XXHASH_FORCE_NAPI=1 loads the universal Node-API v8 fallback cleanly
    const testNapiRes = await runConsumerNode(pm, resolvedPmBin, ['xxhash-addon.test.js'], {
      cwd: consumerDir,
      env: { ...defaultEnv, XXHASH_FORCE_NAPI: '1' },
    });
    if (testNapiRes.stdout) process.stdout.write(testNapiRes.stdout);
    if (testNapiRes.stderr) process.stderr.write(testNapiRes.stderr);
    assert.match(
      testNapiRes.stdout,
      /\[engine=napi,/,
      `Expected N-API fallback engine under ${pm} with XXHASH_FORCE_NAPI=1`
    );

    console.log(
      `Verified [${pm}] install, CJS+ESM import, and full test suite for @xxhash-addon/${target} (${packed.length} packuments served, ${registry.downloadedTarballs.size} tarballs downloaded, V8=${probe.hasCurrentV8 ? 'yes' : 'fallback-napi'}).`
    );
  } finally {
    if (registry) await registry.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let target = null;
  let rootDir = path.resolve(__dirname, '..');
  let npmDir = null;
  let consumerDir = null;
  let pm = 'npm';
  let pmBin = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) target = args[++i];
    else if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--npm-dir' && args[i + 1]) npmDir = path.resolve(args[++i]);
    else if (args[i] === '--consumer-dir' && args[i + 1]) consumerDir = path.resolve(args[++i]);
    else if (args[i] === '--pm' && args[i + 1]) pm = args[++i];
    else if (args[i] === '--pm-bin' && args[i + 1]) pmBin = args[++i];
  }
  if (!target) {
    console.error(
      'Usage: node scripts/verify-packed-install.js --target <platform-target> [--pm npm|pnpm|yarn-v1|yarn-nm|yarn-pnp] [--pm-bin <path>]'
    );
    process.exit(1);
  }
  if (!npmDir) npmDir = path.join(rootDir, 'npm');

  verifyPackedInstall({ rootDir, npmDir, target, consumerDir, pm, pmBin }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { startMockRegistry, verifyPackedInstall, buildYarnBerryConfig };
