'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { fetchV8FastApiHeader } = require('./fetch-v8-fast-api-header.js');

const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    buildV8: true,
    buildNapi: true,
    debug: process.env.DEBUG === '1',
    verbose: false,
    ensure: false,
    gypExtra: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--napi') {
      opts.buildNapi = true;
      opts.buildV8 = false;
    } else if (arg === '--v8') {
      opts.buildV8 = true;
      opts.buildNapi = false;
    } else if (arg === '--all') {
      opts.buildV8 = true;
      opts.buildNapi = true;
    } else if (arg === '--debug') {
      opts.debug = true;
    } else if (arg === '--verbose') {
      opts.verbose = true;
    } else if (arg === '--ensure') {
      opts.ensure = true;
    } else {
      opts.gypExtra.push(arg);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const env = {
    ...process.env,
    BUILD_V8: opts.buildV8 ? '1' : '0',
    BUILD_NAPI: opts.buildNapi ? '1' : '0',
    DEBUG: opts.debug ? '1' : '0',
  };

  if (opts.buildV8) {
    const res = await fetchV8FastApiHeader({
      version: process.version,
      outDir: process.env.XXHASH_V8_HEADERS_DIR || undefined,
    });
    env.XXHASH_V8_HEADERS_DIR = path.dirname(res.destPath);
    console.log(`[build] v8-fast-api-calls.h (${res.source}): ${res.destPath}`);
  }

  const gypArgs = ['rebuild'];
  if (opts.debug) gypArgs.push('--debug');
  if (opts.verbose) gypArgs.push('--verbose');
  if (opts.ensure) gypArgs.push('--ensure');
  if (process.platform === 'win32') gypArgs.push('--enable_pgo_use=false');
  gypArgs.push('--jobs', 'max');
  gypArgs.push(...opts.gypExtra);

  const customGyp = (process.env.XXHASH_NODE_GYP || '').trim();
  const gypBin = process.platform === 'win32' ? 'node-gyp.cmd' : 'node-gyp';
  const result = customGyp
    ? spawnSync(process.execPath, [customGyp, ...gypArgs], {
        cwd: REPO_ROOT,
        env,
        stdio: 'inherit',
      })
    : spawnSync(gypBin, gypArgs, {
        cwd: REPO_ROOT,
        env,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });

  if (result.error) {
    console.error(`[build] Failed to run ${gypBin}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status == null ? 1 : result.status);
}

main().catch((err) => {
  console.error(`[build] ${err.message}`);
  process.exit(1);
});
