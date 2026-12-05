'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { tarballFilename } = require('./verify-release.js');

const execFileAsync = promisify(execFile);

function runNpm(args, options = {}) {
  return execFileAsync('npm', args, {
    shell: process.platform === 'win32',
    ...options,
  });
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
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function verifyPackedInstall({ rootDir, npmDir, target, consumerDir: customConsumerDir }) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-verify-packed-'));
  const tarballsDir = path.join(tmpRoot, 'tarballs');
  const cacheDir = path.join(tmpRoot, 'npm-cache');
  const consumerDir = customConsumerDir || path.join(tmpRoot, 'consumer');
  fs.mkdirSync(tarballsDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(consumerDir, { recursive: true });

  let registry = null;
  try {
    const packed = [await packToDir(rootDir, tarballsDir, cacheDir)];
    const mainVersion = packed[0].pkgJson.version;

    const entries = fs.readdirSync(npmDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    assert.ok(entries.length > 0, `No generated platform packages found in ${npmDir}`);
    for (const entry of entries) {
      packed.push(await packToDir(path.join(npmDir, entry.name), tarballsDir, cacheDir));
    }

    registry = await startMockRegistry(packed);

    fs.writeFileSync(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'verify-consumer', private: true, version: '1.0.0' }, null, 2)
    );

    // Install ONLY the main package from the local registry so npm exercises
    // real optionalDependencies + os/cpu/libc target selection.
    const installRes = await runNpm(
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--registry',
        registry.url,
        `xxhash-addon@${mainVersion}`,
      ],
      {
        cwd: consumerDir,
        env: { ...process.env, npm_config_cache: cacheDir },
      }
    );
    if (installRes.stdout) process.stdout.write(installRes.stdout);
    if (installRes.stderr) process.stderr.write(installRes.stderr);

    const scopeDir = path.join(consumerDir, 'node_modules', '@xxhash-addon');
    assert.ok(fs.existsSync(scopeDir), 'Expected @xxhash-addon scope directory to be installed via optionalDependencies');
    const installedTargets = fs.readdirSync(scopeDir).sort();
    assert.deepEqual(
      installedTargets,
      [target],
      `Expected npm to select only @xxhash-addon/${target}, got: ${installedTargets.join(', ')}`
    );

    const installedTargetDir = path.join(scopeDir, target);
    assert.ok(fs.existsSync(path.join(installedTargetDir, 'index.cjs')), 'Installed platform package missing index.cjs');
    assert.ok(fs.existsSync(path.join(installedTargetDir, 'addon-napi.node')), 'Installed platform package missing addon-napi.node');
    assert.ok(fs.existsSync(path.join(installedTargetDir, 'LICENSE')), 'Installed platform package missing LICENSE');
    assert.ok(fs.existsSync(path.join(installedTargetDir, 'LICENSE-xxHash')), 'Installed platform package missing LICENSE-xxHash');

    const abi = process.versions.modules;
    const hasCurrentV8 = fs.existsSync(path.join(installedTargetDir, `addon-v8-${abi}.node`));

    fs.copyFileSync(path.join(rootDir, 'test', 'consumer', 'imports.mjs'), path.join(consumerDir, 'imports.mjs'));
    fs.copyFileSync(path.join(rootDir, 'xxhash-addon.test.js'), path.join(consumerDir, 'xxhash-addon.test.js'));

    const importsRes = await execFileAsync(process.execPath, ['imports.mjs'], {
      cwd: consumerDir,
    });
    if (importsRes.stdout) process.stdout.write(importsRes.stdout);
    if (importsRes.stderr) process.stderr.write(importsRes.stderr);

    // Verify default load selects V8 Fast API when the matching ABI binary is shipped
    const defaultEnv = {
      ...process.env,
      XXHASH_ADDON_ENTRY: 'xxhash-addon',
      NODE_PATH: path.join(consumerDir, 'node_modules'),
    };
    delete defaultEnv.XXHASH_FORCE_NAPI;
    const testDefaultRes = await execFileAsync(process.execPath, ['xxhash-addon.test.js'], {
      cwd: consumerDir,
      env: defaultEnv,
    });
    if (testDefaultRes.stdout) process.stdout.write(testDefaultRes.stdout);
    if (testDefaultRes.stderr) process.stderr.write(testDefaultRes.stderr);
    if (hasCurrentV8) {
      assert.match(
        testDefaultRes.stdout,
        /\[engine=v8,/,
        `Expected V8 Fast API engine to load when addon-v8-${abi}.node is packaged`
      );
    }

    // Verify XXHASH_FORCE_NAPI=1 loads the universal Node-API v8 fallback cleanly
    const testNapiRes = await execFileAsync(process.execPath, ['xxhash-addon.test.js'], {
      cwd: consumerDir,
      env: { ...defaultEnv, XXHASH_FORCE_NAPI: '1' },
    });
    if (testNapiRes.stdout) process.stdout.write(testNapiRes.stdout);
    if (testNapiRes.stderr) process.stderr.write(testNapiRes.stderr);
    assert.match(testNapiRes.stdout, /\[engine=napi,/, 'Expected N-API fallback engine under XXHASH_FORCE_NAPI=1');

    console.log(
      `Verified automatic optionalDependencies install for @xxhash-addon/${target} (${packed.length} packages served, V8=${hasCurrentV8 ? 'yes' : 'fallback-napi'}).`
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

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) target = args[++i];
    else if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--npm-dir' && args[i + 1]) npmDir = path.resolve(args[++i]);
    else if (args[i] === '--consumer-dir' && args[i + 1]) consumerDir = path.resolve(args[++i]);
  }
  if (!target) {
    console.error('Usage: node scripts/verify-packed-install.js --target <platform-target>');
    process.exit(1);
  }
  if (!npmDir) npmDir = path.join(rootDir, 'npm');

  verifyPackedInstall({ rootDir, npmDir, target, consumerDir }).catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { startMockRegistry, verifyPackedInstall };
