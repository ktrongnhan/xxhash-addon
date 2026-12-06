'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { PLATFORMS } = require('./platforms.js');
const { startMockRegistry } = require('./verify-packed-install.js');
const { tarballFilename } = require('./verify-release.js');
const crypto = require('node:crypto');

const execFileAsync = promisify(execFile);

function runCmd(cmd, args, options = {}) {
  return execFileAsync(cmd, args, {
    shell: process.platform === 'win32',
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

async function packToDir(pkgDir, destDir, cacheDir) {
  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const tgzName = tarballFilename(pkgJson.name, pkgJson.version);
  await runCmd('npm', ['pack', '--quiet', '--pack-destination', destDir], {
    cwd: pkgDir,
    env: { ...process.env, npm_config_cache: cacheDir },
  });
  const tgzPath = path.join(destDir, tgzName);
  const tgzBuf = fs.readFileSync(tgzPath);
  const shasum = crypto.createHash('sha1').update(tgzBuf).digest('hex');
  const integrity = 'sha512-' + crypto.createHash('sha512').update(tgzBuf).digest('base64');
  return { pkgJson, tgzName, tgzBuf, shasum, integrity };
}

async function main() {
  const args = process.argv.slice(2);
  let runtime = null;
  let target = null;
  let rootDir = path.resolve(__dirname, '..');
  let npmDir = null;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--runtime' && args[i + 1]) runtime = args[++i];
    else if (args[i] === '--target' && args[i + 1]) target = args[++i];
    else if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--npm-dir' && args[i + 1]) npmDir = path.resolve(args[++i]);
  }
  if (!runtime || !target || !['bun', 'deno'].includes(runtime)) {
    console.error('Usage: node scripts/verify-runtimes.js --runtime <bun|deno> --target <platform-target>');
    process.exit(1);
  }
  if (!npmDir) npmDir = path.join(rootDir, 'npm');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `xxhash-runtime-${runtime}-`));
  const tarballsDir = path.join(tmpRoot, 'tarballs');
  const packCacheDir = path.join(tmpRoot, 'pack-cache');
  const installCacheDir = path.join(tmpRoot, 'install-cache');
  const stubsDir = path.join(tmpRoot, 'stubs');
  const consumerDir = path.join(tmpRoot, 'consumer');
  for (const d of [tarballsDir, packCacheDir, installCacheDir, stubsDir, consumerDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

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

    for (const spec of PLATFORMS) {
      if (packedNames.has(spec.name)) continue;
      const stubDir = path.join(stubsDir, spec.target);
      fs.mkdirSync(stubDir, { recursive: true });
      fs.writeFileSync(
        path.join(stubDir, 'package.json'),
        JSON.stringify({
          name: spec.name,
          version: mainVersion,
          main: 'index.cjs',
          os: spec.os,
          cpu: spec.cpu,
          ...(spec.libc ? { libc: spec.libc } : {}),
        }, null, 2) + '\n'
      );
      fs.writeFileSync(path.join(stubDir, 'index.cjs'), `throw new Error('Stub ${spec.name}');\n`);
      packed.push(await packToDir(stubDir, tarballsDir, packCacheDir));
    }

    registry = await startMockRegistry(packed);
    fs.writeFileSync(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'runtime-consumer', private: true, version: '1.0.0' }, null, 2) + '\n'
    );

    if (runtime === 'bun') {
      fs.writeFileSync(
        path.join(consumerDir, 'bunfig.toml'),
        `[install]\nregistry = "${registry.url}"\n`,
        'utf8'
      );
      const addRes = await runCmd('bun', ['add', '--ignore-scripts', `xxhash-addon@${mainVersion}`], {
        cwd: consumerDir,
        env: { ...process.env, BUN_INSTALL_CACHE_DIR: installCacheDir },
      });
      if (addRes.stdout) process.stdout.write(addRes.stdout);
      if (addRes.stderr) process.stderr.write(addRes.stderr);
    } else {
      // Deno resolves locally installed node_modules via --node-modules-dir=auto
      const addRes = await runCmd(
        'npm',
        ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry', registry.url, `xxhash-addon@${mainVersion}`],
        {
          cwd: consumerDir,
          env: { ...process.env, npm_config_cache: installCacheDir },
        }
      );
      if (addRes.stdout) process.stdout.write(addRes.stdout);
      if (addRes.stderr) process.stderr.write(addRes.stderr);
    }

    fs.copyFileSync(
      path.join(rootDir, 'test', 'consumer', 'runtime-smoke.mjs'),
      path.join(consumerDir, 'runtime-smoke.mjs')
    );

    const runRes =
      runtime === 'bun'
        ? await runCmd('bun', ['run', 'runtime-smoke.mjs'], { cwd: consumerDir })
        : await runCmd('deno', ['run', '--allow-all', '--node-modules-dir=manual', 'runtime-smoke.mjs'], {
            cwd: consumerDir,
            env: { ...process.env, NPM_CONFIG_REGISTRY: registry.url },
          });
    if (runRes.stdout) process.stdout.write(runRes.stdout);
    if (runRes.stderr) process.stderr.write(runRes.stderr);
    assert.match(runRes.stdout, /Runtime smoke suite passed on /);

    console.log(`Verified [${runtime}] runtime compatibility for @xxhash-addon/${target}.`);
  } finally {
    if (registry) await registry.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
