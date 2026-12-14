'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

function run(cmd, args, cwd, env) {
  const isWin = process.platform === 'win32';
  return spawnSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    shell: isWin && (!path.isAbsolute(cmd) || /\.(cmd|bat)$/i.test(cmd)),
    stdio: 'pipe'
  });
}

function binPath(dir, name) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  return path.join(dir, 'node_modules', '.bin', name + ext);
}

function cleanNpmEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^npm_config_/i.test(key)) delete env[key];
  }
  return env;
}

function createRecorder() {
  const passes = [];
  const failures = [];
  function record(name, ok, detail = '') {
    if (ok) {
      passes.push(name);
      console.log(`  PASS: ${name}`);
    } else {
      failures.push({ name, detail });
      console.error(`  FAIL: ${name}\n${detail}`);
    }
  }
  return { passes, failures, record };
}

module.exports = { run, binPath, cleanNpmEnv, createRecorder };
