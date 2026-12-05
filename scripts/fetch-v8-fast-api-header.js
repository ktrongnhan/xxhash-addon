'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const HEADER_FILENAME = 'v8-fast-api-calls.h';

function normalizeVersion(version) {
  const raw = String(version || process.version).trim();
  if (!raw) {
    throw new Error('Node.js version must be a non-empty string');
  }
  const normalized = raw.startsWith('v') ? raw : `v${raw}`;
  if (!/^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(normalized)) {
    throw new Error(`Invalid Node.js version: ${raw}`);
  }
  return normalized;
}

function defaultOutDir(version) {
  return path.join(REPO_ROOT, '.v8-headers', normalizeVersion(version));
}

function defaultHeaderUrl(version) {
  const v = normalizeVersion(version);
  return `https://raw.githubusercontent.com/nodejs/node/${v}/deps/v8/include/${HEADER_FILENAME}`;
}

function validateHeaderContent(content, sourceLabel) {
  if (typeof content !== 'string' || content.length < 256) {
    throw new Error(`Invalid ${HEADER_FILENAME} from ${sourceLabel}: content too short`);
  }
  if (!content.includes('INCLUDE_V8_FAST_API_CALLS_H_')) {
    throw new Error(
      `Invalid ${HEADER_FILENAME} from ${sourceLabel}: missing include guard INCLUDE_V8_FAST_API_CALLS_H_`
    );
  }
  if (!/\bclass\b[^\n]*\bCFunction\b/.test(content)) {
    throw new Error(`Invalid ${HEADER_FILENAME} from ${sourceLabel}: missing class CFunction declaration`);
  }
}

function writeAtomic(destPath, content) {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, destPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

async function fetchV8FastApiHeader(options = {}) {
  const version = normalizeVersion(options.version || process.version);
  const outDir = path.resolve(options.outDir || process.env.XXHASH_V8_HEADERS_DIR || defaultOutDir(version));
  const destPath = path.join(outDir, HEADER_FILENAME);
  const localOverride =
    options.localPath !== undefined ? options.localPath : process.env.XXHASH_V8_HEADER_PATH || '';
  const force = Boolean(options.force);

  if (localOverride) {
    const resolvedLocal = path.resolve(localOverride);
    const content = fs.readFileSync(resolvedLocal, 'utf8');
    validateHeaderContent(content, resolvedLocal);
    if (!force && fs.existsSync(destPath)) {
      const existing = fs.readFileSync(destPath, 'utf8');
      if (existing === content) {
        return { destPath, source: 'override-cached', version };
      }
    }
    writeAtomic(destPath, content);
    return { destPath, source: 'override', version };
  }

  if (!force && fs.existsSync(destPath)) {
    const existing = fs.readFileSync(destPath, 'utf8');
    try {
      validateHeaderContent(existing, destPath);
      return { destPath, source: 'cache', version };
    } catch {
      // Fall through to re-download corrupted cache file
    }
  }

  const url = options.url || process.env.XXHASH_V8_HEADER_URL || defaultHeaderUrl(version);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('Global fetch is unavailable; Node.js >= 20 is required');
  }

  const maxAttempts = Number.isInteger(options.retries) && options.retries >= 0 ? options.retries + 1 : 3;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchImpl(url, {
        headers: { 'user-agent': 'xxhash-addon-build' },
        signal: AbortSignal.timeout(options.timeoutMs || 30000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText || ''} fetching ${url}`.trim());
      }
      const content = await response.text();
      validateHeaderContent(content, url);
      writeAtomic(destPath, content);
      return { destPath, source: 'downloaded', version, url };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }

  throw new Error(
    `Failed to acquire ${HEADER_FILENAME} for Node.js ${version} (${lastErr && lastErr.message}). ` +
      'For offline builds, set XXHASH_V8_HEADER_PATH=/path/to/v8-fast-api-calls.h or run npm run build:napi.'
  );
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version' && i + 1 < argv.length) {
      opts.version = argv[++i];
    } else if (arg === '--out' && i + 1 < argv.length) {
      opts.outDir = argv[++i];
    } else if (arg === '--url' && i + 1 < argv.length) {
      opts.url = argv[++i];
    } else if (arg === '--local' && i + 1 < argv.length) {
      opts.localPath = argv[++i];
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--quiet') {
      opts.quiet = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  fetchV8FastApiHeader(opts)
    .then((result) => {
      if (!opts.quiet) {
        console.log(`[v8-headers] ${result.source}: ${result.destPath}`);
      }
    })
    .catch((err) => {
      console.error(`[v8-headers] ${err.message}`);
      process.exitCode = 1;
    });
}

module.exports = {
  HEADER_FILENAME,
  normalizeVersion,
  defaultOutDir,
  defaultHeaderUrl,
  validateHeaderContent,
  fetchV8FastApiHeader,
  parseArgs,
};
