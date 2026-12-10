import {
  XXHash32,
  XXHash64,
  XXHash3,
  XXHash128,
  type XXHash,
  type HashInput,
  type BinaryInput,
  type BoundHashFunction
} from 'xxhash-addon';

// Backwards-compatible v2.1.2 checks
const digest: Buffer = XXHash3.hash(Buffer.alloc(0));
if (digest.toString('hex') !== '2d06800538d394c2') {
  throw new Error('Unexpected XXHash3 digest');
}

// Additive v2.2 static methods and types
const input: HashInput = 'hello world';
const bin: BinaryInput = new Uint8Array([1, 2, 3, 4]);

const i32: number = XXHash32.hashInt(input);
const h32: string = XXHash32.hashHex(bin);
const i64: bigint = XXHash64.hashInt(input);
const i3: bigint = XXHash3.hashInt(input);
const i128: bigint = XXHash128.hashInt(input);

const out8 = new Uint8Array(8);
const written: Uint8Array = XXHash3.hashInto(input, out8, 0);
if (written !== out8) throw new Error('hashInto must return out');

const bound3: BoundHashFunction<XXHash3, bigint, 8> = XXHash3.withSeed(42n);
const b3Hex: string = bound3.hashHex(input);

const secret = new Uint8Array(192);
const boundSec = XXHash3.withSecret(secret);
const boundSecSeed = XXHash128.withSecretAndSeed(secret, 7n);

const hasher: XXHash = bound3.createHasher();
hasher.update('hello ').update('world');
if (hasher.digestHex() !== b3Hex) {
  throw new Error('Streaming mismatch');
}
const cloned = hasher.clone();
if (cloned.digestHex() !== b3Hex) {
  throw new Error('Clone mismatch');
}

// Silence unused local checks
void [i32, h32, i64, i3, i128, boundSec, boundSecSeed];
