#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const CONSUMER_DIR = __dirname;
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const VALID_PMS = new Set(['npm', 'pnpm', 'yarn-classic', 'yarn-pnp', 'yarn-nm', 'bun', 'deno']);
const VALID_SCENARIOS = new Set([
  'prebuilt-default',
  'prebuilt-ignore-scripts',
  'spaces-unicode-prebuilt',
  'unsupported-platform',
  'corrupt-prebuild'
]);

const ALL_SCENARIOS = [
  ['prebuilt-default', 'xxhash-addon-prebuilt.tgz'],
  ['prebuilt-ignore-scripts', 'xxhash-addon-prebuilt.tgz'],
  ['spaces-unicode-prebuilt', 'xxhash-addon-prebuilt.tgz'],
  ['unsupported-platform', 'xxhash-addon-unsupported-platform.tgz'],
  ['corrupt-prebuild', 'xxhash-addon-corrupt-prebuild.tgz']
];

function parseArgs(argv) {
  const opts = {
    tarball: null,
    tarballDir: null,
    pm: null,
    scenario: null,
    allScenarios: false,
    failFast: false,
    pmBin: null,
    blockCompilers: false,
    runFullSuite: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tarball') opts.tarball = path.resolve(argv[++i]);
    else if (a === '--tarball-dir') opts.tarballDir = path.resolve(argv[++i]);
    else if (a === '--pm') opts.pm = argv[++i];
    else if (a === '--scenario') opts.scenario = argv[++i];
    else if (a === '--all-scenarios') opts.allScenarios = true;
    else if (a === '--fail-fast') opts.failFast = true;
    else if (a === '--pm-bin') opts.pmBin = argv[++i];
    else if (a === '--block-compilers') opts.blockCompilers = true;
    else if (a === '--run-full-suite') opts.runFullSuite = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  const singleValid = !opts.allScenarios && opts.tarball && VALID_SCENARIOS.has(opts.scenario);
  const allValid = opts.allScenarios && opts.tarballDir && !opts.scenario;
  if (!VALID_PMS.has(opts.pm) || (!singleValid && !allValid)) {
    throw new Error(
      `Usage:\n` +
      `  node test/consumer/verify-install.js --tarball <tgz> --pm <${[...VALID_PMS].join('|')}> --scenario <${[...VALID_SCENARIOS].join('|')}> [--pm-bin <cmd>] [--block-compilers] [--run-full-suite]\n` +
      `  node test/consumer/verify-install.js --tarball-dir <dir> --pm <${[...VALID_PMS].join('|')}> --all-scenarios [--pm-bin <cmd>] [--block-compilers] [--fail-fast]`
    );
  }
  return opts;
}

function runCmd(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const useShell = isWin && (!path.isAbsolute(cmd) || /\.(cmd|bat)$/i.test(cmd));
    console.log(`$ ${cmd} ${args.join(' ')} (cwd=${options.cwd || process.cwd()})`);
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: useShell,
      ...options
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      stdout += s;
      process.stdout.write(s);
    });
    child.stderr.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      stderr += s;
      process.stderr.write(s);
    });
    child.on('error', (err) => {
      reject(new Error(`Command failed to spawn (${cmd}): ${err.message}`));
    });
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Command failed with exit code ${code}: ${cmd} ${args.join(' ')}`));
      } else {
        resolve({ status: code, stdout, stderr });
      }
    });
  });
}

/**
 * Extracts package/package.json from a .tgz buffer using Node's built-in zlib
 * and minimal USTAR tar header parsing (zero external deps, cross-platform).
 */
function readPackageJsonFromTarball(tgzBuf) {
  const tar = zlib.gunzipSync(tgzBuf);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const sizeOctal = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = sizeOctal ? parseInt(sizeOctal, 8) : 0;
    const dataStart = offset + 512;
    if (fullName === 'package/package.json' || fullName === './package/package.json') {
      return JSON.parse(tar.subarray(dataStart, dataStart + size).toString('utf8'));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  throw new Error('Could not find package/package.json inside tarball');
}

/**
 * Starts a local HTTP npm registry serving the exact tarball under test while
 * proxying transitive dependencies (e.g. node-gyp-build) to registry.npmjs.org.
 * Used for Deno, whose `deno install` does not support local `file:*.tgz` specs
 * in package.json, so Deno exercises its real registry installer + lifecycle policy.
 */
async function startLocalRegistry(tarballPath) {
  const tgzBuf = fs.readFileSync(tarballPath);
  const pkgJson = readPackageJsonFromTarball(tgzBuf);
  const pkgName = pkgJson.name;
  const version = pkgJson.version;
  const tgzFile = `${pkgName}-${version}.tgz`;
  const shasum = crypto.createHash('sha1').update(tgzBuf).digest('hex');
  const integrity = `sha512-${crypto.createHash('sha512').update(tgzBuf).digest('base64')}`;
  const hasInstallScript = Boolean(
    pkgJson.scripts && (pkgJson.scripts.preinstall || pkgJson.scripts.install || pkgJson.scripts.postinstall)
  );

  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = new URL(req.url, 'http://127.0.0.1').pathname;
      const { port } = server.address();
      const baseUrl = `http://127.0.0.1:${port}`;

      if (reqPath === `/${pkgName}` || reqPath === `/${encodeURIComponent(pkgName)}`) {
        const versionDoc = {
          ...pkgJson,
          _id: `${pkgName}@${version}`,
          hasInstallScript,
          dist: {
            tarball: `${baseUrl}/${pkgName}/-/${tgzFile}`,
            shasum,
            integrity
          }
        };
        const packument = {
          _id: pkgName,
          name: pkgName,
          'dist-tags': { latest: version },
          versions: { [version]: versionDoc },
          time: {
            created: '2025-01-01T00:00:00.000Z',
            modified: '2025-01-01T00:00:00.000Z',
            [version]: '2025-01-01T00:00:00.000Z'
          }
        };
        const body = JSON.stringify(packument);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        });
        res.end(body);
        return;
      }

      if (reqPath === `/${pkgName}/-/${tgzFile}`) {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': tgzBuf.length
        });
        res.end(tgzBuf);
        return;
      }

      const upstream = await fetch(`https://registry.npmjs.org${req.url}`, {
        headers: { accept: req.headers.accept || '*/*' }
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      res.writeHead(upstream.status, {
        'Content-Type': contentType,
        'Content-Length': buf.length
      });
      res.end(buf);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end(`Local registry proxy error: ${err.message}`);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    version,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

/**
 * Creates a directory of poisoned compiler/node-gyp shims and prepends it to PATH
 * so that any unexpected attempt to invoke a C compiler or node-gyp fails loudly.
 */
function createCompilerBlockerDir(parentDir) {
  const binDir = path.join(parentDir, 'blocked-compilers');
  fs.mkdirSync(binDir, { recursive: true });
  const tools = ['cc', 'gcc', 'g++', 'clang', 'clang++', 'clang-cl', 'cl', 'make', 'nmake', 'msbuild', 'node-gyp'];
  for (const tool of tools) {
    if (process.platform === 'win32') {
      fs.writeFileSync(
        path.join(binDir, `${tool}.cmd`),
        `@echo off\r\necho ERROR: Compiler/build tool "${tool}" was unexpectedly invoked during prebuilt install 1>&2\r\nexit /b 99\r\n`
      );
    } else {
      const p = path.join(binDir, tool);
      fs.writeFileSync(
        p,
        `#!/bin/sh\necho 'ERROR: Compiler/build tool "${tool}" was unexpectedly invoked during prebuilt install' >&2\nexit 99\n`,
        { mode: 0o755 }
      );
    }
  }
  return binDir;
}

function defaultPmBin(pm) {
  if (pm === 'npm') return 'npm';
  if (pm === 'pnpm') return 'pnpm';
  if (pm === 'yarn-classic' || pm === 'yarn-pnp' || pm === 'yarn-nm') return 'yarn';
  if (pm === 'bun') return 'bun';
  if (pm === 'deno') return 'deno';
  throw new Error(`Unexpected pm: ${pm}`);
}

function getInstallSpec(workDir, tarballPath) {
  // Copy tarball inside workspace parent to avoid cross-drive / relative path quirks on Windows
  // while keeping realistic local tarball installation.
  const localTgz = path.join(workDir, path.basename(tarballPath));
  fs.copyFileSync(tarballPath, localTgz);
  return `./${path.basename(localTgz)}`;
}

function setupYarnModern(workDir, pmBin, linker, ignoreScripts) {
  // Prevent Yarn Berry from walking up to any ancestor git/package directory
  fs.writeFileSync(path.join(workDir, 'yarn.lock'), '');
  const yamlLines = [
    `nodeLinker: ${linker}`,
    'enableTelemetry: false',
    'enableGlobalCache: false'
  ];
  if (linker === 'pnp') {
    yamlLines.push('pnpEnableEsmLoader: true');
  }
  if (ignoreScripts) {
    yamlLines.push('enableScripts: false');
  }
  fs.writeFileSync(path.join(workDir, '.yarnrc.yml'), yamlLines.join('\n') + '\n');
}

async function verifyBuildArtifactPresence(workDir, pm, pmBin, env, expectCompiled) {
  let res;
  if (pm === 'deno') {
    const denoCheck = [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { createRequire } from 'node:module';",
      "const req = createRequire(import.meta.url);",
      "const pkgDir = path.dirname(req.resolve('xxhash-addon/package.json'));",
      "const built = fs.existsSync(path.join(pkgDir, 'build', 'Release', 'addon.node'));",
      "console.log(JSON.stringify({ pkgDir, built }));"
    ].join('\n');
    fs.writeFileSync(path.join(workDir, '_check_artifact.mjs'), denoCheck);
    res = await runCmd(pmBin, ['run', '--allow-read', '--allow-env', '_check_artifact.mjs'], { cwd: workDir, env });
  } else {
    const cjsCheck = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const pkgDir = path.dirname(require.resolve('xxhash-addon/package.json'));",
      "const built = fs.existsSync(path.join(pkgDir, 'build', 'Release', 'addon.node'));",
      "console.log(JSON.stringify({ pkgDir, built }));"
    ].join('\n');
    fs.writeFileSync(path.join(workDir, '_check_artifact.cjs'), cjsCheck);
    if (pm === 'yarn-pnp') {
      res = await runCmd(pmBin, ['node', '_check_artifact.cjs'], { cwd: workDir, env });
    } else if (pm === 'bun') {
      res = await runCmd(pmBin, ['run', '_check_artifact.cjs'], { cwd: workDir, env });
    } else {
      res = await runCmd(process.execPath, ['_check_artifact.cjs'], { cwd: workDir, env });
    }
  }

  const lastJsonLine = res.stdout.trim().split(/\r?\n/).reverse().find((l) => l.startsWith('{'));
  assert.ok(lastJsonLine, `Could not parse artifact check JSON from output:\n${res.stdout}`);
  const info = JSON.parse(lastJsonLine);
  if (expectCompiled) {
    assert.equal(
      info.built,
      true,
      `Expected source compilation to produce build/Release/addon.node in ${info.pkgDir}, but it was NOT created`
    );
  } else {
    assert.equal(
      info.built,
      false,
      `Expected prebuilt binary to be used WITHOUT compiling build/Release/addon.node in ${info.pkgDir}, but a build occurred`
    );
  }
}

async function runConsumerChecks(workDir, pm, pmBin, env, runFullSuite) {
  fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-cjs.cjs'), path.join(workDir, 'check-imports-cjs.cjs'));
  fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-esm.mjs'), path.join(workDir, 'check-imports-esm.mjs'));

  if (runFullSuite) {
    fs.copyFileSync(path.join(REPO_ROOT, 'xxhash-addon.test.js'), path.join(workDir, 'xxhash-addon.test.cjs'));
  }

  if (pm === 'yarn-pnp') {
    await runCmd(pmBin, ['node', 'check-imports-cjs.cjs'], { cwd: workDir, env });
    await runCmd(pmBin, ['node', 'check-imports-esm.mjs'], { cwd: workDir, env });
    if (runFullSuite) {
      await runCmd(pmBin, ['node', 'xxhash-addon.test.cjs'], {
        cwd: workDir,
        env: { ...env, XXHASH_ADDON_PATH: 'xxhash-addon' }
      });
    }
  } else if (pm === 'bun') {
    await runCmd(pmBin, ['run', 'check-imports-cjs.cjs'], { cwd: workDir, env });
    await runCmd(pmBin, ['run', 'check-imports-esm.mjs'], { cwd: workDir, env });
  } else if (pm === 'deno') {
    await runCmd(pmBin, ['run', '--allow-read', '--allow-ffi', '--allow-env', 'check-imports-cjs.cjs'], { cwd: workDir, env });
    await runCmd(pmBin, ['run', '--allow-read', '--allow-ffi', '--allow-env', 'check-imports-esm.mjs'], { cwd: workDir, env });
  } else {
    await runCmd(process.execPath, ['check-imports-cjs.cjs'], { cwd: workDir, env });
    await runCmd(process.execPath, ['check-imports-esm.mjs'], { cwd: workDir, env });
    if (runFullSuite) {
      await runCmd(process.execPath, ['xxhash-addon.test.cjs'], {
        cwd: workDir,
        env: { ...env, XXHASH_ADDON_PATH: 'xxhash-addon' }
      });
    }
  }
}

const FORBIDDEN_INSTALL_WARNINGS = [
  /ERR_PNPM_IGNORED_BUILDS/i,
  /Ignored build scripts/i,
  /build scripts were ignored/i,
  /install scripts blocked/i,
  /blocked \d+ postinstall/i,
  /lifecycle scripts? (?:were |are )?(?:blocked|ignored|disabled)/i
];

function assertNoScriptWarnings(installRes, pm, scenario) {
  const combined = `${installRes.stdout || ''}\n${installRes.stderr || ''}`;
  for (const re of FORBIDDEN_INSTALL_WARNINGS) {
    assert.ok(
      !re.test(combined),
      `Unexpected blocked-script warning during ${pm} (${scenario}) matching ${re}:\n${combined}`
    );
  }
}

async function verifyLoadFailure(workDir, pm, pmBin, env, scenario) {
  const cjsCode = [
    "const assert = require('node:assert/strict');",
    'let caught = null;',
    "try { require('xxhash-addon'); } catch (err) { caught = err; }",
    'assert.ok(caught instanceof Error, "Expected CJS require to throw an Error");',
    'assert.ok(caught.message.includes(`${process.platform}-${process.arch}`), `Missing platform-arch in message: ${caught.message}`);',
    'assert.ok(caught.message.includes("xxhash-addon ships prebuilt binaries"), `Missing supported platforms summary: ${caught.message}`);',
    'assert.ok(caught.message.includes("https://github.com/ktrongnhan/xxhash-addon/issues"), `Missing issues URL: ${caught.message}`);',
    'assert.ok(caught.cause instanceof Error || (caught.cause && caught.cause.message), `Expected underlying cause on error: ${caught.stack}`);',
    `console.log('CJS load-failure check PASS (${scenario}): ' + caught.message.split('\\n')[0]);`
  ].join('\n') + '\n';

  const esmCode = [
    "import assert from 'node:assert/strict';",
    'let caught = null;',
    "try { await import('xxhash-addon'); } catch (err) { caught = err; }",
    'assert.ok(caught instanceof Error, "Expected ESM import to throw an Error");',
    'assert.ok(caught.message.includes(`${process.platform}-${process.arch}`), `Missing platform-arch in message: ${caught.message}`);',
    'assert.ok(caught.message.includes("xxhash-addon ships prebuilt binaries"), `Missing supported platforms summary: ${caught.message}`);',
    'assert.ok(caught.message.includes("https://github.com/ktrongnhan/xxhash-addon/issues"), `Missing issues URL: ${caught.message}`);',
    'assert.ok(caught.cause instanceof Error || (caught.cause && caught.cause.message), `Expected underlying cause on error: ${caught.stack}`);',
    `console.log('ESM load-failure check PASS (${scenario}): ' + caught.message.split('\\n')[0]);`
  ].join('\n') + '\n';

  fs.writeFileSync(path.join(workDir, '_check_load_fail.cjs'), cjsCode);
  fs.writeFileSync(path.join(workDir, '_check_load_fail.mjs'), esmCode);

  if (pm === 'yarn-pnp') {
    await runCmd(pmBin, ['node', '_check_load_fail.cjs'], { cwd: workDir, env });
    await runCmd(pmBin, ['node', '_check_load_fail.mjs'], { cwd: workDir, env });
  } else if (pm === 'bun') {
    await runCmd(pmBin, ['run', '_check_load_fail.cjs'], { cwd: workDir, env });
    await runCmd(pmBin, ['run', '_check_load_fail.mjs'], { cwd: workDir, env });
  } else if (pm === 'deno') {
    await runCmd(pmBin, ['run', '--allow-read', '--allow-ffi', '--allow-env', '_check_load_fail.cjs'], { cwd: workDir, env });
    await runCmd(pmBin, ['run', '--allow-read', '--allow-ffi', '--allow-env', '_check_load_fail.mjs'], { cwd: workDir, env });
  } else {
    await runCmd(process.execPath, ['_check_load_fail.cjs'], { cwd: workDir, env });
    await runCmd(process.execPath, ['_check_load_fail.mjs'], { cwd: workDir, env });
  }
}

async function runScenario(opts) {
  const pmBin = opts.pmBin || defaultPmBin(opts.pm);

  const expectLoadFailure =
    opts.scenario === 'unsupported-platform' ||
    opts.scenario === 'corrupt-prebuild';
  const ignoreScripts = opts.scenario === 'prebuilt-ignore-scripts';
  const useSpacesUnicode = opts.scenario === 'spaces-unicode-prebuilt';

  const tmpRoot = fs.realpathSync.native(os.tmpdir());
  const baseTmp = fs.mkdtempSync(path.join(tmpRoot, `xxhash-pm-${opts.pm}-`));
  const workDir = useSpacesUnicode
    ? path.join(baseTmp, 'my app café 日本語', 'consumer pkg')
    : path.join(baseTmp, 'consumer');
  fs.mkdirSync(workDir, { recursive: true });

  const env = { ...process.env };
  // Ensure clean npm/pnpm/yarn/bun behavior without leaking parent npm_config_* vars
  for (const key of Object.keys(env)) {
    if (/^npm_config_|^pnpm_config_|^YARN_/i.test(key)) {
      delete env[key];
    }
  }
  if (opts.blockCompilers) {
    const blockerDir = createCompilerBlockerDir(baseTmp);
    env.PATH = blockerDir + path.delimiter + (env.PATH || '');
  }

  let localRegistry = null;
  try {
    console.log(`\n=== PM=${opts.pm} (${pmBin}) | SCENARIO=${opts.scenario} | DIR=${workDir} ===`);

    let installRes;
    if (opts.pm === 'deno') {
      localRegistry = await startLocalRegistry(opts.tarball);
      env.DENO_DIR = path.join(baseTmp, 'deno-cache');
      env.NPM_CONFIG_REGISTRY = localRegistry.url;
      fs.writeFileSync(path.join(workDir, '.npmrc'), `registry=${localRegistry.url}\n`);
      fs.writeFileSync(
        path.join(workDir, 'package.json'),
        JSON.stringify({
          name: 'consumer-deno',
          private: true,
          dependencies: { 'xxhash-addon': localRegistry.version }
        }, null, 2) + '\n'
      );
      fs.writeFileSync(
        path.join(workDir, 'deno.json'),
        JSON.stringify({ nodeModulesDir: 'auto' }, null, 2) + '\n'
      );
      installRes = await runCmd(pmBin, ['install'], { cwd: workDir, env });
    } else {
      const spec = getInstallSpec(workDir, opts.tarball);
      fs.writeFileSync(
        path.join(workDir, 'package.json'),
        JSON.stringify({ name: `consumer-${opts.pm}`, private: true }, null, 2) + '\n'
      );

      if (opts.pm === 'npm') {
        const args = ['install', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        installRes = await runCmd(pmBin, args, { cwd: workDir, env });
      } else if (opts.pm === 'pnpm') {
        const args = ['add', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        installRes = await runCmd(pmBin, args, { cwd: workDir, env });
      } else if (opts.pm === 'yarn-classic') {
        const args = ['add', spec, '--cache-folder', path.join(baseTmp, 'yarn-cache')];
        if (ignoreScripts) args.push('--ignore-scripts');
        installRes = await runCmd(pmBin, args, { cwd: workDir, env });
      } else if (opts.pm === 'yarn-pnp' || opts.pm === 'yarn-nm') {
        setupYarnModern(workDir, pmBin, opts.pm === 'yarn-pnp' ? 'pnp' : 'node-modules', ignoreScripts);
        installRes = await runCmd(pmBin, ['add', spec], { cwd: workDir, env });
      } else if (opts.pm === 'bun') {
        env.BUN_INSTALL_CACHE_DIR = path.join(baseTmp, 'bun-cache');
        const args = ['add', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        installRes = await runCmd(pmBin, args, { cwd: workDir, env });
      }
    }

    // Zero lifecycle scripts means no PM should ever warn about blocked/ignored build scripts
    assertNoScriptWarnings(installRes, opts.pm, opts.scenario);

    // Prebuilds-only tarball must never produce build/Release/addon.node during install
    await verifyBuildArtifactPresence(workDir, opts.pm, pmBin, env, false);

    if (expectLoadFailure) {
      await verifyLoadFailure(workDir, opts.pm, pmBin, env, opts.scenario);
    } else {
      await runConsumerChecks(workDir, opts.pm, pmBin, env, opts.runFullSuite);
    }

    console.log(`PASS: PM=${opts.pm} | SCENARIO=${opts.scenario}`);
  } finally {
    if (localRegistry) await localRegistry.close();
    fs.rmSync(baseTmp, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.allScenarios) {
    await runScenario(opts);
    return;
  }

  const failed = [];
  for (const [scenario, tarballFile] of ALL_SCENARIOS) {
    try {
      await runScenario({
        ...opts,
        scenario,
        tarball: path.join(opts.tarballDir, tarballFile)
      });
    } catch (err) {
      console.error(`FAIL: PM=${opts.pm} | SCENARIO=${scenario}\n${err && err.stack ? err.stack : err}`);
      failed.push(scenario);
      if (opts.failFast) break;
    }
  }
  console.log(`\nSummary for PM=${opts.pm}: ${ALL_SCENARIOS.length - failed.length}/${ALL_SCENARIOS.length} scenarios passed.`);
  if (failed.length > 0) {
    throw new Error(`Failed scenarios for PM=${opts.pm}: ${failed.join(', ')}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
