import { xxh32, xxh64, xxh3, xxh128, type HashFunction, type Hasher } from 'xxhash-addon';

const int32: number = xxh32.hash('hello');
const int64: bigint = xxh64.hash(Buffer.alloc(0));
const int3: bigint = xxh3.hash(Buffer.alloc(0));
const int128: bigint = xxh128.hash(Buffer.alloc(0));

const hex: string = xxh3.hashHex(Buffer.alloc(0));
const bytes: Buffer = xxh3.hashBytes(Buffer.alloc(0));
const out: Uint8Array = xxh3.hashInto('hello', new Uint8Array(8));
const bufOut: Buffer = xxh3.hashInto('hello', Buffer.alloc(16), 4);

const mapped: bigint[] = [Buffer.alloc(0), 'abc'].map(xxh3.hash);
const etagCb: (payload: string | Buffer) => string = xxh3.hashHex;

const seeded: HashFunction<bigint> = xxh3.withSeed(42n);
const seededLiteralName: 'xxh3' = xxh3.withSeed(42n).name;
const seededLiteralLen: 8 = xxh3.withSeed(42n).byteLength;
const hasher: Hasher<bigint> = seeded.createHasher().update('a').reset();
const cloned: Hasher<bigint> = hasher.clone();

const secret = Buffer.alloc(136, 0x5a);
const withSec3: HashFunction<bigint, 'xxh3', 8> = xxh3.withSecret(secret);
const withSecSeed3: HashFunction<bigint, 'xxh3', 8> = xxh3.withSecretAndSeed(secret, 42n);
const withSec128: HashFunction<bigint, 'xxh128', 16> = xxh128.withSecret(secret);
const withSecSeed128: HashFunction<bigint, 'xxh128', 16> = xxh128.withSecretAndSeed(secret, 42n);

if (
  typeof int32 !== 'number' ||
  typeof int64 !== 'bigint' ||
  int3 !== 0x2d06800538d394c2n ||
  typeof int128 !== 'bigint' ||
  hex !== '2d06800538d394c2' ||
  bytes.toString('hex') !== hex ||
  out.length !== 8 ||
  bufOut.length !== 16 ||
  mapped[0] !== int3 ||
  etagCb('abc') !== xxh3.hashHex('abc') ||
  seededLiteralName !== 'xxh3' ||
  seededLiteralLen !== 8 ||
  cloned.digest() !== seeded.hash(Buffer.alloc(0)) ||
  typeof withSec3.hash('abc') !== 'bigint' ||
  withSecSeed3.hash('abc') !== seeded.hash('abc') ||
  typeof withSec128.hash('abc') !== 'bigint' ||
  withSecSeed128.hash('abc') !== xxh128.withSeed(42n).hash('abc')
) {
  throw new Error('Unexpected v3 TypeScript consumer check result');
}
