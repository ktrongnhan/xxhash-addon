/// <reference types="node" />

export type BinaryInput = ArrayBufferView | ArrayBufferLike;
export type HashInput = BinaryInput | string;
export type StreamInput = AsyncIterable<HashInput> | Iterable<HashInput>;
export type Seed32 = number;
export type Seed64 = bigint | number;

export interface HashFunction<
  T extends number | bigint = number | bigint,
  Name extends 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128' = 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128',
  ByteLength extends 4 | 8 | 16 = 4 | 8 | 16,
> {
  readonly name: Name;
  readonly byteLength: ByteLength;

  hash(input: HashInput): T;
  hashHex(input: HashInput): string;
  hashBytes(input: HashInput): Buffer;
  hashInto<B extends Uint8Array>(input: HashInput, out: B, offset?: number): B;

  hashStream(stream: StreamInput): Promise<T>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  hashStreamBytes(stream: StreamInput): Promise<Buffer>;

  createHasher(): Hasher<T, ByteLength>;
}

export interface Hasher<
  T extends number | bigint = number | bigint,
  ByteLength extends 4 | 8 | 16 = 4 | 8 | 16,
> {
  readonly byteLength: ByteLength;

  update(input: HashInput): this;
  digest(): T;
  digestHex(): string;
  digestBytes(): Buffer;
  digestInto<B extends Uint8Array>(out: B, offset?: number): B;

  reset(): this;
  clone(): Hasher<T, ByteLength>;
}

export interface XXH32Algorithm extends HashFunction<number, 'xxh32', 4> {
  withSeed(seed: Seed32): HashFunction<number, 'xxh32', 4>;
}

export interface XXH64Algorithm extends HashFunction<bigint, 'xxh64', 8> {
  withSeed(seed: Seed64): HashFunction<bigint, 'xxh64', 8>;
}

export interface XXH3Algorithm extends HashFunction<bigint, 'xxh3', 8> {
  withSeed(seed: Seed64): HashFunction<bigint, 'xxh3', 8>;
  /**
   * Bind a custom secret (>= 136 bytes) for XXH3 64-bit (`XXH3_64bits_withSecret`).
   * The secret affects inputs of all lengths.
   */
  withSecret(secret: BinaryInput): HashFunction<bigint, 'xxh3', 8>;
  /**
   * Bind a custom secret (>= 136 bytes) and 64-bit seed (`XXH3_64bits_withSecretandSeed`).
   *
   * Note: Matches upstream XXH3 semantics — uses `seed` for inputs <= 240 bytes
   * and `secret` for inputs > 240 bytes. Use `withSecret(secret)` if the secret
   * should affect short inputs.
   */
  withSecretAndSeed(secret: BinaryInput, seed: Seed64): HashFunction<bigint, 'xxh3', 8>;
}

export interface XXH128Algorithm extends HashFunction<bigint, 'xxh128', 16> {
  withSeed(seed: Seed64): HashFunction<bigint, 'xxh128', 16>;
  /**
   * Bind a custom secret (>= 136 bytes) for XXH3 128-bit (`XXH3_128bits_withSecret`).
   * The secret affects inputs of all lengths.
   */
  withSecret(secret: BinaryInput): HashFunction<bigint, 'xxh128', 16>;
  /**
   * Bind a custom secret (>= 136 bytes) and 64-bit seed (`XXH3_128bits_withSecretandSeed`).
   *
   * Note: Matches upstream XXH3 semantics — uses `seed` for inputs <= 240 bytes
   * and `secret` for inputs > 240 bytes. Use `withSecret(secret)` if the secret
   * should affect short inputs.
   */
  withSecretAndSeed(secret: BinaryInput, seed: Seed64): HashFunction<bigint, 'xxh128', 16>;
}

export declare const xxh32: XXH32Algorithm;
export declare const xxh64: XXH64Algorithm;
export declare const xxh3: XXH3Algorithm;
export declare const xxh128: XXH128Algorithm;

declare const _default: Readonly<{
  xxh32: XXH32Algorithm;
  xxh64: XXH64Algorithm;
  xxh3: XXH3Algorithm;
  xxh128: XXH128Algorithm;
}>;

export default _default;
