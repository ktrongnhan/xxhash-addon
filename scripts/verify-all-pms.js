'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { verifyPackedInstall } = require('./verify-packed-install.js');

const execFileAsync = promisify(execFile);

const PM_PACKAGES = {
  pnpm: { pkg: 'pnpm@10', entry: ['node_modules', 'pnpm', 'bin', 'pnpm.cjs'] },
  'yarn-v1': { pkg: 'yarn@1', entry: ['node_modules', 'yarn', 'bin', 'yarn.js'] },
  'yarn-berry': { pkg: '@yarnpkg/cli-dist@4', entry: ['node_modules', '@yarnpkg', 'cli-dist', 'bin', 'yarn.js'] },
};

async function installTool(prefixDir, pkgSpec) {
  fs.mkdirSync(prefixDir, { recursive: true });
  await execFileAsync(
    'npm',
    ['install', '--no-save', '--no-audit', '--no-fund', '--prefix', prefixDir, pkgSpec],
    { shell: process.platform === 'win32', maxBuffer: 16 * 1024 * 1024 }
  );
}

async function main() {
  const args = process.argv.slice(2);
  let target = null;
  let rootDir = path.resolve(__dirname, '..');
  let npmDir = null;
  let pms = ['pnpm', 'yarn-v1', 'yarn-nm', 'yarn-pnp'];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) target = args[++i];
    else if (args[i] === '--root' && args[i + 1]) rootDir = path.resolve(args[++i]);
    else if (args[i] === '--npm-dir' && args[i + 1]) npmDir = path.resolve(args[++i]);
    else if (args[i] === '--pms' && args[i + 1]) pms = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (!target) {
    console.error('Usage: node scripts/verify-all-pms.js --target <platform-target> [--pms pnpm,yarn-v1,yarn-nm,yarn-pnp]');
    process.exit(1);
  }
  if (!npmDir) npmDir = path.join(rootDir, 'npm');

  const toolsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xxhash-pm-tools-'));
  try {
    const neededTools = new Set();
    for (const pm of pms) {
      if (pm === 'pnpm') neededTools.add('pnpm');
      else if (pm === 'yarn-v1') neededTools.add('yarn-v1');
      else if (pm === 'yarn-nm' || pm === 'yarn-pnp') neededTools.add('yarn-berry');
    }

    const binPaths = {};
    for (const key of neededTools) {
      const spec = PM_PACKAGES[key];
      const prefixDir = path.join(toolsRoot, key);
      console.log(`[verify-all-pms] Installing ${spec.pkg} into isolated prefix...`);
      await installTool(prefixDir, spec.pkg);
      const binPath = path.join(prefixDir, ...spec.entry);
      if (!fs.existsSync(binPath)) {
        throw new Error(`Expected CLI entrypoint at ${binPath}`);
      }
      binPaths[key] = binPath;
    }

    for (const pm of pms) {
      console.log(`\n=== Verifying packed install with [${pm}] on ${target} (Node ${process.version}) ===`);
      let pmBin = null;
      if (pm === 'pnpm') pmBin = binPaths.pnpm;
      else if (pm === 'yarn-v1') pmBin = binPaths['yarn-v1'];
      else if (pm === 'yarn-nm' || pm === 'yarn-pnp') pmBin = binPaths['yarn-berry'];

      await verifyPackedInstall({ rootDir, npmDir, target, pm, pmBin });
    }
  } finally {
    fs.rmSync(toolsRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
