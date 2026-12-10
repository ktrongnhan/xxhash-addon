/// <reference types="node" />

/** Binary buffer types accepted by all hashing, seed, and secret APIs. */
export type BinaryInput =
  | ArrayBufferView
  | ArrayBuffer
  | SharedArrayBuffer;

/** Input accepted by one-shot `hash*` and streaming `update` methods. Strings are UTF-8 encoded. */
export type HashInput = BinaryInput | string;

/** Stream or iterable of hashable chunks accepted by `hashStream*` methods. */
export type StreamInput =
  | NodeJS.ReadableStream
  | ReadableStream<HashInput>
  | AsyncIterable<HashInput>
  | Iterable<HashInput>;

/** Seed accepted by `XXHash32`: unsigned 32-bit integer, 32-bit BigInt, or 4-byte canonical big-endian binary buffer. */
export type Seed32 = number | bigint | BinaryInput;

/** Seed accepted by `XXHash64`, `XXHash3`, and `XXHash128`: non-negative safe integer, unsigned 64-bit BigInt, or 4-/8-byte canonical big-endian binary buffer. */
export type Seed64 = number | bigint | BinaryInput;

/** Streaming hasher interface implemented by all four XXHash classes. */
export interface XXHash<
  TInt extends number | bigint = number | bigint,
  TByteLength extends number = number
> {
  /** Digest width in bytes (`4`, `8`, or `16`). */
  readonly byteLength: TByteLength;
  /** Feeds additional data into the hash state. Returns `this` for chaining. */
  update(data: HashInput): this;
  /**
   * Computes the canonical big-endian digest as a `Buffer`.
   * Backed by Node's internal non-transferable pool; use `digestInto(new Uint8Array(byteLength))`
   * if you need a transferable `ArrayBuffer`.
   */
  digest(): Buffer;
  /** Computes the digest as an unsigned integer (`number` for XXHash32, `bigint` for 64/128-bit). */
  digestInt(): TInt;
  /** Computes the canonical big-endian digest as a fixed-width lowercase hex string. */
  digestHex(): string;
  /** Writes the canonical big-endian digest into `out` at `offset` (default `0`) and returns `out`. */
  digestInto<T extends Uint8Array>(out: T, offset?: number): T;
  /** Resets the hasher back to its initial seed/secret state. Returns `this` for chaining. */
  reset(): this;
  /** Returns an independent deep copy of this hasher at its current streaming state. */
  clone(): this;
}

/** Bound one-shot, streaming, and hasher-factory facade returned by `withSeed`, `withSecret`, and `withSecretAndSeed`. */
export interface BoundHashFunction<
  THasher extends XXHash<TInt, TByteLength>,
  TInt extends number | bigint,
  TByteLength extends number
> {
  readonly byteLength: TByteLength;
  hash(data: HashInput): Buffer;
  hashInt(data: HashInput): TInt;
  hashHex(data: HashInput): string;
  hashInto<T extends Uint8Array>(data: HashInput, out: T, offset?: number): T;
  hashStream(stream: StreamInput): Promise<Buffer>;
  hashStreamInt(stream: StreamInput): Promise<TInt>;
  hashStreamHex(stream: StreamInput): Promise<string>;
  createHasher(): THasher;
}

export class XXHash32 implements XXHash<number, 4> {
  constructor(seed?: Seed32);
  readonly byteLength: 4;
  update(data: HashInput): this;
  digest(): Buffer;
  digestInt(): number;
  digestHex(): string;
  digestInto<T extends Uint8Array>(out: T, offset?: number): T;
  reset(): this;
  clone(): this;

  static readonly byteLength: 4;
  static hash(data: HashInput): Buffer;
  static hashInt(data: HashInput): number;
  static hashHex(data: HashInput): string;
  static hashInto<T extends Uint8Array>(data: HashInput, out: T, offset?: number): T;
  static hashStream(stream: StreamInput): Promise<Buffer>;
  static hashStreamInt(stream: StreamInput): Promise<number>;
  static hashStreamHex(stream: StreamInput): Promise<string>;
  static createHasher(seed?: Seed32): XXHash32;
  static withSeed(seed?: Seed32): BoundHashFunction<XXHash32, number, 4>;
}

export class XXHash64 implements XXHash<bigint, 8> {
  constructor(seed?: Seed64);
  readonly byteLength: 8;
  update(data: HashInput): this;
  digest(): Buffer;
  digestInt(): bigint;
  digestHex(): string;
  digestInto<T extends Uint8Array>(out: T, offset?: number): T;
  reset(): this;
  clone(): this;

  static readonly byteLength: 8;
  static hash(data: HashInput): Buffer;
  static hashInt(data: HashInput): bigint;
  static hashHex(data: HashInput): string;
  static hashInto<T extends Uint8Array>(data: HashInput, out: T, offset?: number): T;
  static hashStream(stream: StreamInput): Promise<Buffer>;
  static hashStreamInt(stream: StreamInput): Promise<bigint>;
  static hashStreamHex(stream: StreamInput): Promise<string>;
  static createHasher(seed?: Seed64): XXHash64;
  static withSeed(seed?: Seed64): BoundHashFunction<XXHash64, bigint, 8>;
}

export class XXHash3 implements XXHash<bigint, 8> {
  constructor(seedOrSecret?: Seed64 | BinaryInput);
  readonly byteLength: 8;
  update(data: HashInput): this;
  digest(): Buffer;
  digestInt(): bigint;
  digestHex(): string;
  digestInto<T extends Uint8Array>(out: T, offset?: number): T;
  reset(): this;
  clone(): this;

  static readonly byteLength: 8;
  static hash(data: HashInput): Buffer;
  static hashInt(data: HashInput): bigint;
  static hashHex(data: HashInput): string;
  static hashInto<T extends Uint8Array>(data: HashInput, out: T, offset?: number): T;
  static hashStream(stream: StreamInput): Promise<Buffer>;
  static hashStreamInt(stream: StreamInput): Promise<bigint>;
  static hashStreamHex(stream: StreamInput): Promise<string>;
  static createHasher(seedOrSecret?: Seed64 | BinaryInput): XXHash3;
  static withSeed(seed?: Seed64): BoundHashFunction<XXHash3, bigint, 8>;
  static withSecret(secret: BinaryInput): BoundHashFunction<XXHash3, bigint, 8>;
  static withSecretAndSeed(secret: BinaryInput, seed: Seed64): BoundHashFunction<XXHash3, bigint, 8>;
}

export class XXHash128 implements XXHash<bigint, 16> {
  constructor(seedOrSecret?: Seed64 | BinaryInput);
  readonly byteLength: 16;
  update(data: HashInput): this;
  digest(): Buffer;
  digestInt(): bigint;
  digestHex(): string;
  digestInto<T extends Uint8Array>(out: T, offset?: number): T;
  reset(): this;
  clone(): this;

  static readonly byteLength: 16;
  static hash(data: HashInput): Buffer;
  static hashInt(data: HashInput): bigint;
  static hashHex(data: HashInput): string;
  static hashInto<T extends Uint8Array>(data: HashInput, out: T, offset?: number): T;
  static hashStream(stream: StreamInput): Promise<Buffer>;
  static hashStreamInt(stream: StreamInput): Promise<bigint>;
  static hashStreamHex(stream: StreamInput): Promise<string>;
  static createHasher(seedOrSecret?: Seed64 | BinaryInput): XXHash128;
  static withSeed(seed?: Seed64): BoundHashFunction<XXHash128, bigint, 16>;
  static withSecret(secret: BinaryInput): BoundHashFunction<XXHash128, bigint, 16>;
  static withSecretAndSeed(secret: BinaryInput, seed: Seed64): BoundHashFunction<XXHash128, bigint, 16>;
}
