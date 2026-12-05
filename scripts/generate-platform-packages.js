'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PLATFORMS } = require('./platforms.js');

const PLATFORM_INDEX_CJS = `'use strict';

const path = require('node:path');
const fs = require('node:fs');

function load(abi, useV8) {
  if (useV8 && abi) {
    const v8Path = path.join(__dirname, \`addon-v8-\${abi}.node\`);
    if (fs.existsSync(v8Path)) {
      try {
        return require(v8Path);
      } catch (_) {
        // Fall back to universal Node-API v8 binary on ABI mismatch.
      }
    }
  }
  return require(path.join(__dirname, 'addon-napi.node'));
}

module.exports = { load };
`;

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
    const targetPrebuildDir = path.join(prebuildsDir, spec.target);
    const srcNapi = path.join(targetPrebuildDir, 'addon-napi.node');
    if (!fs.existsSync(srcNapi)) {
      throw new Error(`Missing prebuilt N-API binary: ${srcNapi}`);
    }

    const v8Binaries = fs
      .readdirSync(targetPrebuildDir)
      .filter((name) => /^addon-v8-\d+\.node$/.test(name))
      .sort();

    const pkgDir = path.join(outDir, spec.target);
    fs.rmSync(pkgDir, { recursive: true, force: true });
    fs.mkdirSync(pkgDir, { recursive: true });

    fs.writeFileSync(path.join(pkgDir, 'index.cjs'), PLATFORM_INDEX_CJS, 'utf8');
    fs.copyFileSync(srcNapi, path.join(pkgDir, 'addon-napi.node'));
    for (const v8File of v8Binaries) {
      fs.copyFileSync(path.join(targetPrebuildDir, v8File), path.join(pkgDir, v8File));
    }
    fs.copyFileSync(licensePath, path.join(pkgDir, 'LICENSE'));
    fs.copyFileSync(upstreamLicensePath, path.join(pkgDir, 'LICENSE-xxHash'));

    const files = ['index.cjs', 'addon-napi.node', ...v8Binaries, 'LICENSE', 'LICENSE-xxHash'];
    const manifest = {
      name: spec.name,
      version: rootPkg.version,
      description: `Prebuilt native binaries (V8 Fast API + Node-API v8) for xxhash-addon (${spec.target})`,
      main: 'index.cjs',
      files,
      preferUnplugged: true,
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
    generated.push({ ...spec, dir: pkgDir, version: rootPkg.version, v8Binaries });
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
    console.log(
      `Generated ${item.name}@${item.version} (${item.v8Binaries.length} V8 + 1 N-API) -> ${item.dir}`
    );
  }
}

module.exports = { generatePlatformPackages, PLATFORM_INDEX_CJS };
