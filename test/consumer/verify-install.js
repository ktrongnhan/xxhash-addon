#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CONSUMER_DIR = __dirname;
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const VALID_PMS = new Set(['npm', 'pnpm', 'yarn-classic', 'yarn-pnp', 'yarn-nm', 'bun', 'deno']);
const VALID_SCENARIOS = new Set([
  'prebuilt-default',
  'prebuilt-ignore-scripts',
  'source-fallback',
  'corrupt-prebuild-fallback',
  'spaces-unicode-prebuilt',
  'spaces-unicode-source'
]);

function parseArgs(argv) {
  const opts = {
    tarball: null,
    pm: null,
    scenario: null,
    pmBin: null,
    blockCompilers: false,
    runFullSuite: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--tarball') opts.tarball = path.resolve(argv[++i]);
    else if (a === '--pm') opts.pm = argv[++i];
    else if (a === '--scenario') opts.scenario = argv[++i];
    else if (a === '--pm-bin') opts.pmBin = argv[++i];
    else if (a === '--block-compilers') opts.blockCompilers = true;
    else if (a === '--run-full-suite') opts.runFullSuite = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  if (!opts.tarball || !VALID_PMS.has(opts.pm) || !VALID_SCENARIOS.has(opts.scenario)) {
    throw new Error(
      `Usage: node test/consumer/verify-install.js --tarball <tgz> ` +
      `--pm <${[...VALID_PMS].join('|')}> --scenario <${[...VALID_SCENARIOS].join('|')}> ` +
      `[--pm-bin <cmd>] [--block-compilers] [--run-full-suite]`
    );
  }
  return opts;
}

function runCmd(cmd, args, options = {}) {
  const isWin = process.platform === 'win32';
  const useShell = isWin && (!path.isAbsolute(cmd) || /\.(cmd|bat)$/i.test(cmd));
  console.log(`$ ${cmd} ${args.join(' ')} (cwd=${options.cwd || process.cwd()})`);
  const res = spawnSync(cmd, args, {
    stdio: 'pipe',
    encoding: 'utf8',
    shell: useShell,
    ...options
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.error) {
    throw new Error(`Command failed to spawn (${cmd}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(
      `Command failed with exit code ${res.status}: ${cmd} ${args.join(' ')}`
    );
  }
  return res;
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

function getInstallSpec(workDir, tarballPath, pm) {
  // Copy tarball inside workspace parent to avoid cross-drive / relative path quirks on Windows
  // while keeping realistic file: tarball installation.
  const localTgz = path.join(workDir, path.basename(tarballPath));
  fs.copyFileSync(tarballPath, localTgz);
  if (pm === 'deno') {
    return `file:./${path.basename(localTgz)}`;
  }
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

function verifyBuildArtifactPresence(workDir, pm, pmBin, env, expectCompiled) {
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
    res = runCmd(pmBin, ['run', '--allow-read', '--allow-env', '_check_artifact.mjs'], { cwd: workDir, env });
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
      res = runCmd(pmBin, ['node', '_check_artifact.cjs'], { cwd: workDir, env });
    } else if (pm === 'bun') {
      res = runCmd(pmBin, ['run', '_check_artifact.cjs'], { cwd: workDir, env });
    } else {
      res = runCmd(process.execPath, ['_check_artifact.cjs'], { cwd: workDir, env });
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

function runConsumerChecks(workDir, pm, pmBin, env, runFullSuite) {
  fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-cjs.cjs'), path.join(workDir, 'check-imports-cjs.cjs'));
  fs.copyFileSync(path.join(CONSUMER_DIR, 'check-imports-esm.mjs'), path.join(workDir, 'check-imports-esm.mjs'));

  if (runFullSuite) {
    fs.copyFileSync(path.join(REPO_ROOT, 'xxhash-addon.test.js'), path.join(workDir, 'xxhash-addon.test.cjs'));
  }

  if (pm === 'yarn-pnp') {
    runCmd(pmBin, ['node', 'check-imports-cjs.cjs'], { cwd: workDir, env });
    runCmd(pmBin, ['node', 'check-imports-esm.mjs'], { cwd: workDir, env });
    if (runFullSuite) {
      runCmd(pmBin, ['node', 'xxhash-addon.test.cjs'], {
        cwd: workDir,
        env: { ...env, XXHASH_ADDON_PATH: 'xxhash-addon' }
      });
    }
  } else if (pm === 'bun') {
    runCmd(pmBin, ['run', 'check-imports-cjs.cjs'], { cwd: workDir, env });
    runCmd(pmBin, ['run', 'check-imports-esm.mjs'], { cwd: workDir, env });
  } else if (pm === 'deno') {
    // Deno runs ESM natively against node_modules; also verifies CJS via createRequire inside check-imports-esm.mjs
    runCmd(pmBin, ['run', '--allow-read', '--allow-ffi', '--allow-env', 'check-imports-esm.mjs'], { cwd: workDir, env });
  } else {
    runCmd(process.execPath, ['check-imports-cjs.cjs'], { cwd: workDir, env });
    runCmd(process.execPath, ['check-imports-esm.mjs'], { cwd: workDir, env });
    if (runFullSuite) {
      runCmd(process.execPath, ['xxhash-addon.test.cjs'], {
        cwd: workDir,
        env: { ...env, XXHASH_ADDON_PATH: 'xxhash-addon' }
      });
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pmBin = opts.pmBin || defaultPmBin(opts.pm);

  const isPrebuiltScenario =
    opts.scenario === 'prebuilt-default' ||
    opts.scenario === 'prebuilt-ignore-scripts' ||
    opts.scenario === 'spaces-unicode-prebuilt';
  const ignoreScripts = opts.scenario === 'prebuilt-ignore-scripts';
  const useSpacesUnicode =
    opts.scenario === 'spaces-unicode-prebuilt' ||
    opts.scenario === 'spaces-unicode-source';

  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), `xxhash-pm-${opts.pm}-`));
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
  if (opts.blockCompilers && isPrebuiltScenario) {
    const blockerDir = createCompilerBlockerDir(baseTmp);
    env.PATH = blockerDir + path.delimiter + (env.PATH || '');
  }

  try {
    console.log(`\n=== PM=${opts.pm} (${pmBin}) | SCENARIO=${opts.scenario} | DIR=${workDir} ===`);
    const spec = getInstallSpec(workDir, opts.tarball, opts.pm);

    if (opts.pm === 'deno') {
      fs.writeFileSync(
        path.join(workDir, 'package.json'),
        JSON.stringify({
          name: 'consumer-deno',
          private: true,
          dependencies: { 'xxhash-addon': spec }
        }, null, 2) + '\n'
      );
      fs.writeFileSync(
        path.join(workDir, 'deno.json'),
        JSON.stringify({ nodeModulesDir: 'auto' }, null, 2) + '\n'
      );
      runCmd(pmBin, ['install'], { cwd: workDir, env });
    } else {
      fs.writeFileSync(
        path.join(workDir, 'package.json'),
        JSON.stringify({ name: `consumer-${opts.pm}`, private: true }, null, 2) + '\n'
      );

      if (opts.pm === 'npm') {
        const args = ['install', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        runCmd(pmBin, args, { cwd: workDir, env });
      } else if (opts.pm === 'pnpm') {
        const args = ['add', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        runCmd(pmBin, args, { cwd: workDir, env });
      } else if (opts.pm === 'yarn-classic') {
        const args = ['add', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        runCmd(pmBin, args, { cwd: workDir, env });
      } else if (opts.pm === 'yarn-pnp' || opts.pm === 'yarn-nm') {
        setupYarnModern(workDir, pmBin, opts.pm === 'yarn-pnp' ? 'pnp' : 'node-modules', ignoreScripts);
        runCmd(pmBin, ['add', spec], { cwd: workDir, env });
      } else if (opts.pm === 'bun') {
        const args = ['add', spec];
        if (ignoreScripts) args.push('--ignore-scripts');
        runCmd(pmBin, args, { cwd: workDir, env });
      }
    }

    // Verify whether source compilation happened or prebuild was used directly
    verifyBuildArtifactPresence(workDir, opts.pm, pmBin, env, !isPrebuiltScenario);

    // Run consumer CJS + ESM import & API tests
    runConsumerChecks(workDir, opts.pm, pmBin, env, opts.runFullSuite);

    console.log(`PASS: PM=${opts.pm} | SCENARIO=${opts.scenario}`);
  } finally {
    fs.rmSync(baseTmp, { recursive: true, force: true });
  }
}

main();
