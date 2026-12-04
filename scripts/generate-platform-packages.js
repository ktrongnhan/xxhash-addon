'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PLATFORMS } = require('./platforms.js');

function generatePlatformPackages(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const prebuildsDir = options.prebuildsDir || path.join(rootDir, 'prebuilds');
  const outDir = options.outDir || path.join(rootDir, 'npm');
  const targetsFilter = options.targets || null;

  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const licensePath = path.join(rootDir, 'LICENSE');
  const upstreamLicensePath = path.join(rootDir, 'xxHash', 'LICENSE');
  if (!fs.existsSync(licensePath)) {
    throw new Error(`Missing root LICENSE: ${licensePath}`);
  }
  if (!fs.existsSync(upstreamLicensePath)) {
    throw new Error(`Missing upstream xxHash LICENSE: ${upstreamLicensePath}`);
  }

  const selected = targetsFilter
    ? PLATFORMS.filter((p) => targetsFilter.includes(p.target))
    : PLATFORMS;

  if (selected.length === 0) {
    throw new Error('No matching platform targets selected.');
  }

  const generated = [];
  for (const spec of selected) {
    const srcBinary = path.join(prebuildsDir, spec.target, 'addon.node');
    if (!fs.existsSync(srcBinary)) {
      throw new Error(`Missing prebuilt binary: ${srcBinary}`);
    }

    const pkgDir = path.join(outDir, spec.target);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.copyFileSync(srcBinary, path.join(pkgDir, 'addon.node'));
    fs.copyFileSync(licensePath, path.join(pkgDir, 'LICENSE'));
    fs.copyFileSync(upstreamLicensePath, path.join(pkgDir, 'LICENSE-xxHash'));

    const manifest = {
      name: spec.name,
      version: rootPkg.version,
      description: `Prebuilt Node-API binary for xxhash-addon (${spec.target})`,
      main: 'addon.node',
      files: ['addon.node', 'LICENSE', 'LICENSE-xxHash'],
      os: spec.os,
      cpu: spec.cpu,
      ...(spec.libc ? { libc: spec.libc } : {}),
      engines: rootPkg.engines,
      repository: rootPkg.repository,
      homepage: rootPkg.homepage,
      bugs: rootPkg.bugs,
      author: rootPkg.author,
      license: rootPkg.license,
      publishConfig: {
        access: 'public',
      },
    };

    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify(manifest, null, 2) + '\n'
    );
    generated.push({ ...spec, dir: pkgDir, version: rootPkg.version });
  }

  return generated;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let prebuildsDir;
  let outDir;
  let targets;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--prebuilds' && args[i + 1]) {
      prebuildsDir = path.resolve(args[++i]);
    } else if (args[i] === '--out' && args[i + 1]) {
      outDir = path.resolve(args[++i]);
    } else if (args[i] === '--target' && args[i + 1]) {
      targets = (targets || []).concat(args[++i]);
    } else {
      throw new Error(`Unknown argument: ${args[i]}`);
    }
  }
  const generated = generatePlatformPackages({ prebuildsDir, outDir, targets });
  for (const item of generated) {
    console.log(`Generated ${item.name}@${item.version} -> ${item.dir}`);
  }
}

module.exports = { generatePlatformPackages };
