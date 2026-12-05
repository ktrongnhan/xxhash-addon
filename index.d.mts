/// <reference types="node" />

export type BinaryInput = ArrayBufferView | ArrayBufferLike;
export type HashInput = BinaryInput | string;
export type StreamInput = AsyncIterable<HashInput> | Iterable<HashInput>;
export type Seed32 = number;
export type Seed64 = bigint | number;

export interface HashFunction<T extends number | bigint = number | bigint> {
  readonly name: 'xxh32' | 'xxh64' | 'xxh3' | 'xxh128';
  readonly byteLength: 4 | 8 | 16;

  hash(input: HashInput): T;
  hashHex(input: HashInput): string;
  hashBytes(input: HashInput): Buffer;
  hashInto<B extends Uint8Array>(input: HashInput, out: B, offset?: number): B;

  hashStream(stream: StreamInput): Promise<T>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  hashStreamBytes(stream: StreamInput): Promise<Buffer>;

  createHasher(): Hasher<T>;
}

export interface Hasher<T extends number | bigint = number | bigint> {
  readonly byteLength: 4 | 8 | 16;

  update(input: HashInput): this;
  digest(): T;
  digestHex(): string;
  digestBytes(): Buffer;
  digestInto<B extends Uint8Array>(out: B, offset?: number): B;

  reset(): this;
  clone(): Hasher<T>;
}

export interface XXH32Algorithm extends HashFunction<number> {
  readonly name: 'xxh32';
  readonly byteLength: 4;
  withSeed(seed: Seed32): HashFunction<number>;
}

export interface XXH64Algorithm extends HashFunction<bigint> {
  readonly name: 'xxh64';
  readonly byteLength: 8;
  withSeed(seed: Seed64): HashFunction<bigint>;
}

export interface XXH3Algorithm extends HashFunction<bigint> {
  readonly name: 'xxh3';
  readonly byteLength: 8;
  withSeed(seed: Seed64): HashFunction<bigint>;
  /**
   * Bind a custom secret (>= 136 bytes) and optional 64-bit seed.
   *
   * Note: When `seed` is provided (`XXH3_64bits_withSecretandSeed`), upstream XXH3 uses
   * only `seed` for inputs <= 240 bytes and only `secret` for inputs > 240 bytes. Omit
   * `seed` if `secret` should affect short inputs.
   */
  withSecret(secret: BinaryInput, seed?: Seed64): HashFunction<bigint>;
}

export interface XXH128Algorithm extends HashFunction<bigint> {
  readonly name: 'xxh128';
  readonly byteLength: 16;
  withSeed(seed: Seed64): HashFunction<bigint>;
  /**
   * Bind a custom secret (>= 136 bytes) and optional 64-bit seed.
   *
   * Note: When `seed` is provided (`XXH3_128bits_withSecretandSeed`), upstream XXH3 uses
   * only `seed` for inputs <= 240 bytes and only `secret` for inputs > 240 bytes. Omit
   * `seed` if `secret` should affect short inputs.
   */
  withSecret(secret: BinaryInput, seed?: Seed64): HashFunction<bigint>;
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
