import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mod = require('./index.cjs');

export const { xxh32, xxh64, xxh3, xxh128 } = mod;
export default mod;
