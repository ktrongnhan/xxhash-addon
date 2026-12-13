'use strict';
const assert = require('assert');
const addonSpecifier = process.env.XXHASH_ADDON_PATH || './xxhash-addon';
const { XXHash32, XXHash64, XXHash3, XXHash128 } = require(addonSpecifier);

// Exact upstream XSUM_fillTestBuffer(buf, len) from xxHash/cli/xsum_sanity_check.c
const PRIME32 = 2654435761;
const PRIME32_BIG = 2654435761n;
const PRIME64_BIG = 11400714785074694797n;
const U64_MASK = 0xffffffffffffffffn;

function fillUpstreamSanityBuffer(len) {
  const buf = Buffer.allocUnsafe(len);
  let byteGen = PRIME32_BIG;
  for (let i = 0; i < len; i++) {
    buf[i] = Number((byteGen >> 56n) & 0xffn);
    byteGen = (byteGen * PRIME64_BIG) & U64_MASK;
  }
  return buf;
}

const SANITY_BUFFER_SIZE = 2367;
const sanityBuffer = fillUpstreamSanityBuffer(SANITY_BUFFER_SIZE);

const XXH3_SECRET_SIZE_MIN = 136;
const startByte = 7;
const endByte = startByte + XXH3_SECRET_SIZE_MIN + 11; // 147 bytes (upstream secretSize)
const secret = sanityBuffer.subarray(startByte, endByte);

const seed = PRIME32;
const buf_seed = Buffer.alloc(4);
buf_seed.writeUInt32BE(seed);
// big_seed is simply the UInt64 11400714785074694797 (PRIME64)
const big_seed = Buffer.from([0x9e, 0x37, 0x79, 0xb1, 0x85, 0xeb, 0xca, 0x8d]);

function hex(buf) { return buf.toString('hex').toUpperCase(); }
function u32Hex(v) { return (v >>> 0).toString(16).padStart(8, '0').toUpperCase(); }
function u64Hex(v) { return (BigInt(v) & U64_MASK).toString(16).padStart(16, '0').toUpperCase(); }
function u128Hex(low64, high64) { return u64Hex(high64) + u64Hex(low64); }

// ══════════════════════════════════════════════════════════════════════
// Complete Official Upstream xxHash Sanity Vectors
// Source: xxHash/cli/xsum_sanity_check.c (xxHash v0.8.4)
// Runs in every environment — including compiler-less prebuild containers
// ══════════════════════════════════════════════════════════════════════

console.log('Upstream xsum_sanity_check - XXHash32 (all official vectors)');
const XSUM_XXH32 = [
  [0, 0, 0x02CC5D05],
  [0, PRIME32, 0x36B78AE7],
  [1, 0, 0xCF65B03E],
  [1, PRIME32, 0xB4545AA4],
  [14, 0, 0x1208E7E2],
  [14, PRIME32, 0x6AF1D1FE],
  [222, 0, 0x5BD11DBD],
  [222, PRIME32, 0x58803C5F]
];
for (const [len, s, expectedNum] of XSUM_XXH32) {
  const exp = u32Hex(expectedNum);
  const data = sanityBuffer.subarray(0, len);
  if (s === 0) {
    assert.strictEqual(hex(XXHash32.hash(data)), exp);
    assert.strictEqual(XXHash32.hashInt(data), expectedNum >>> 0);
    assert.strictEqual(XXHash32.hashHex(data).toUpperCase(), exp);
  }
  const bound = XXHash32.withSeed(s);
  assert.strictEqual(hex(bound.hash(data)), exp);
  assert.strictEqual(bound.hashInt(data), expectedNum >>> 0);
  assert.strictEqual(bound.hashHex(data).toUpperCase(), exp);

  // Streaming: single update + split + empty chunk + reset
  const h = new XXHash32(s === PRIME32 ? buf_seed : s);
  h.update(data);
  assert.strictEqual(hex(h.digest()), exp);
  h.reset();
  if (len > 0) {
    h.update(data.subarray(0, 1));
    h.update(Buffer.alloc(0));
    h.update(data.subarray(1));
  } else {
    h.update(Buffer.alloc(0));
  }
  assert.strictEqual(hex(h.digest()), exp);
}

console.log('Upstream xsum_sanity_check - XXHash64 (all official vectors)');
const XSUM_XXH64 = [
  [0, 0n, 0xEF46DB3751D8E999n],
  [0, PRIME32_BIG, 0xAC75FDA2929B17EFn],
  [1, 0n, 0xE934A84ADB052768n],
  [1, PRIME32_BIG, 0x5014607643A9B4C3n],
  [4, 0n, 0x9136A0DCA57457EEn],
  [14, 0n, 0x8282DCC4994E35C8n],
  [14, PRIME32_BIG, 0xC3BD6BF63DEB6DF0n],
  [222, 0n, 0xB641AE8CB691C174n],
  [222, PRIME32_BIG, 0x20CB8AB7AE10C14An]
];
for (const [len, s, expectedBig] of XSUM_XXH64) {
  const exp = u64Hex(expectedBig);
  const data = sanityBuffer.subarray(0, len);
  if (s === 0n) {
    assert.strictEqual(hex(XXHash64.hash(data)), exp);
    assert.strictEqual(XXHash64.hashInt(data), expectedBig);
    assert.strictEqual(XXHash64.hashHex(data).toUpperCase(), exp);
  }
  const bound = XXHash64.withSeed(s);
  assert.strictEqual(hex(bound.hash(data)), exp);
  assert.strictEqual(bound.hashInt(data), expectedBig);
  assert.strictEqual(bound.hashHex(data).toUpperCase(), exp);

  const h = new XXHash64(s === PRIME32_BIG ? buf_seed : s);
  h.update(data);
  assert.strictEqual(hex(h.digest()), exp);
  h.reset();
  if (len > 0) {
    h.update(data.subarray(0, 1));
    h.update(Buffer.alloc(0));
    h.update(data.subarray(1));
  }
  assert.strictEqual(hex(h.digest()), exp);
}

console.log('Upstream xsum_sanity_check - XXHash3 default & seeded (all 28 official vectors)');
const XSUM_XXH3 = [
  [0, 0n, 0x2D06800538D394C2n],
  [0, PRIME64_BIG, 0xA8A6B918B2F0364An],
  [1, 0n, 0xC44BDFF4074EECDBn],
  [1, PRIME64_BIG, 0x032BE332DD766EF8n],
  [6, 0n, 0x27B56A84CD2D7325n],
  [6, PRIME64_BIG, 0x84589C116AB59AB9n],
  [12, 0n, 0xA713DAF0DFBB77E7n],
  [12, PRIME64_BIG, 0xE7303E1B2336DE0En],
  [24, 0n, 0xA3FE70BF9D3510EBn],
  [24, PRIME64_BIG, 0x850E80FC35BDD690n],
  [48, 0n, 0x397DA259ECBA1F11n],
  [48, PRIME64_BIG, 0xADC2CBAA44ACC616n],
  [80, 0n, 0xBCDEFBBB2C47C90An],
  [80, PRIME64_BIG, 0xC6DD0CB699532E73n],
  [195, 0n, 0xCD94217EE362EC3An],
  [195, PRIME64_BIG, 0xBA68003D370CB3D9n],
  [403, 0n, 0xCDEB804D65C6DEA4n],
  [403, PRIME64_BIG, 0x6259F6ECFD6443FDn],
  [512, 0n, 0x617E49599013CB6Bn],
  [512, PRIME64_BIG, 0x3CE457DE14C27708n],
  [2048, 0n, 0xDD59E2C3A5F038E0n],
  [2048, PRIME64_BIG, 0x66F81670669ABABCn],
  [2099, 0n, 0xC6B9D9B3FC9AC765n],
  [2099, PRIME64_BIG, 0x184F316843663974n],
  [2240, 0n, 0x6E73A90539CF2948n],
  [2240, PRIME64_BIG, 0x757BA8487D1B5247n],
  [2367, 0n, 0xCB37AEB9E5D361EDn],
  [2367, PRIME64_BIG, 0xD2DB3415B942B42An]
];
for (const [len, s, expectedBig] of XSUM_XXH3) {
  const exp = u64Hex(expectedBig);
  const data = sanityBuffer.subarray(0, len);
  if (s === 0n) {
    assert.strictEqual(hex(XXHash3.hash(data)), exp);
    assert.strictEqual(XXHash3.hashInt(data), expectedBig);
    assert.strictEqual(XXHash3.hashHex(data).toUpperCase(), exp);
  }
  const bound = XXHash3.withSeed(s);
  assert.strictEqual(hex(bound.hash(data)), exp);
  assert.strictEqual(bound.hashInt(data), expectedBig);
  assert.strictEqual(bound.hashHex(data).toUpperCase(), exp);

  const h = new XXHash3(s === PRIME64_BIG ? big_seed : s);
  h.update(data);
  assert.strictEqual(hex(h.digest()), exp);
  h.reset();
  if (len > 0) {
    h.update(data.subarray(0, 1));
    h.update(Buffer.alloc(0));
    h.update(data.subarray(1));
  }
  assert.strictEqual(hex(h.digest()), exp);
}

console.log('Upstream xsum_sanity_check - XXHash3 custom secret (all 13 official vectors)');
const XSUM_XXH3_SECRET = [
  [0, 0x3559D64878C5C66Cn],
  [1, 0x8A52451418B2DA4Dn],
  [6, 0x82C90AB0519369ADn],
  [12, 0x14631E773B78EC57n],
  [24, 0xCDD5542E4A9D9FE8n],
  [48, 0x33ABD54D094B2534n],
  [80, 0xE687BA1684965297n],
  [195, 0xA057273F5EECFB20n],
  [403, 0x14546019124D43B8n],
  [512, 0x7564693DD526E28Dn],
  [2048, 0xD32E975821D6519Fn],
  [2367, 0x293FA8E5173BB5E7n],
  [64 * 10 * 3, 0x751D2EC54BC6038Bn]
];
const xxh3SecBound = XXHash3.withSecret(secret);
const xxh3SecSeed0 = XXHash3.withSecretAndSeed(secret, 0n);
for (const [len, expectedBig] of XSUM_XXH3_SECRET) {
  const exp = u64Hex(expectedBig);
  const data = sanityBuffer.subarray(0, len);
  assert.strictEqual(hex(xxh3SecBound.hash(data)), exp);
  assert.strictEqual(xxh3SecBound.hashInt(data), expectedBig);
  assert.strictEqual(xxh3SecBound.hashHex(data).toUpperCase(), exp);
  if (len > 240) {
    assert.strictEqual(hex(xxh3SecSeed0.hash(data)), exp);
    assert.strictEqual(hex(xxh3SecSeed0.createHasher().update(data).digest()), exp);
  }

  const h = new XXHash3(secret);
  h.update(data);
  assert.strictEqual(hex(h.digest()), exp);
  h.reset();
  if (len > 0) {
    h.update(data.subarray(0, 1));
    h.update(Buffer.alloc(0));
    h.update(data.subarray(1));
  }
  assert.strictEqual(hex(h.digest()), exp);
}

console.log('Upstream xsum_sanity_check - XXHash128 default & seeded (all 26 official vectors)');
const XSUM_XXH128 = [
  [0, 0n, 0x6001C324468D497Fn, 0x99AA06D3014798D8n],
  [0, PRIME32_BIG, 0x5444F7869C671AB0n, 0x92220AE55E14AB50n],
  [1, 0n, 0xC44BDFF4074EECDBn, 0xA6CD5E9392000F6An],
  [1, PRIME32_BIG, 0xB53D5557E7F76F8Dn, 0x89B99554BA22467Cn],
  [6, 0n, 0x3E7039BDDA43CFC6n, 0x082AFE0B8162D12An],
  [6, PRIME32_BIG, 0x269D8F70BE98856En, 0x5A865B5389ABD2B1n],
  [12, 0n, 0x061A192713F69AD9n, 0x6E3EFD8FC7802B18n],
  [12, PRIME32_BIG, 0x9BE9F9A67F3C7DFBn, 0xD7E09D518A3405D3n],
  [24, 0n, 0x1E7044D28B1B901Dn, 0x0CE966E4678D3761n],
  [24, PRIME32_BIG, 0xD7304C54EBAD40A9n, 0x3162026714A6A243n],
  [48, 0n, 0xF942219AED80F67Bn, 0xA002AC4E5478227En],
  [48, PRIME32_BIG, 0x7BA3C3E453A1934En, 0x163ADDE36C072295n],
  [81, 0n, 0x5E8BAFB9F95FB803n, 0x4952F58181AB0042n],
  [81, PRIME32_BIG, 0x703FBB3D7A5F755Cn, 0x2724EC7ADC750FB6n],
  [222, 0n, 0xF1AEBD597CEC6B3An, 0x337E09641B948717n],
  [222, PRIME32_BIG, 0xAE995BB8AF917A8Dn, 0x91820016621E97F1n],
  [403, 0n, 0xCDEB804D65C6DEA4n, 0x1B6DE21E332DD73Dn],
  [403, PRIME64_BIG, 0x6259F6ECFD6443FDn, 0xBED311971E0BE8F2n],
  [512, 0n, 0x617E49599013CB6Bn, 0x18D2D110DCC9BCA1n],
  [512, PRIME64_BIG, 0x3CE457DE14C27708n, 0x925D06B8EC5B8040n],
  [2048, 0n, 0xDD59E2C3A5F038E0n, 0xF736557FD47073A5n],
  [2048, PRIME32_BIG, 0x230D43F30206260Bn, 0x7FB03F7E7186C3EAn],
  [2240, 0n, 0x6E73A90539CF2948n, 0xCCB134FBFA7CE49Dn],
  [2240, PRIME32_BIG, 0xED385111126FBA6Fn, 0x50A1FE17B338995Fn],
  [2367, 0n, 0xCB37AEB9E5D361EDn, 0xE89C0F6FF369B427n],
  [2367, PRIME32_BIG, 0x6F5360AE69C2F406n, 0xD23AAE4B76C31ECBn]
];
for (const [len, s, low64, high64] of XSUM_XXH128) {
  const exp = u128Hex(low64, high64);
  const expInt = (high64 << 64n) | low64;
  const data = sanityBuffer.subarray(0, len);
  if (s === 0n) {
    assert.strictEqual(hex(XXHash128.hash(data)), exp);
    assert.strictEqual(XXHash128.hashInt(data), expInt);
    assert.strictEqual(XXHash128.hashHex(data).toUpperCase(), exp);
  }
  const bound = XXHash128.withSeed(s);
  assert.strictEqual(hex(bound.hash(data)), exp);
  assert.strictEqual(bound.hashInt(data), expInt);
  assert.strictEqual(bound.hashHex(data).toUpperCase(), exp);

  const seedArg = s === PRIME32_BIG ? buf_seed : s === PRIME64_BIG ? big_seed : s;
  const h = new XXHash128(seedArg);
  h.update(data);
  assert.strictEqual(hex(h.digest()), exp);
  h.reset();
  if (len > 0) {
    h.update(data.subarray(0, 1));
    h.update(Buffer.alloc(0));
    h.update(data.subarray(1));
  }
  assert.strictEqual(hex(h.digest()), exp);
}

console.log('Upstream xsum_sanity_check - XXHash128 custom secret (all 4 official vectors)');
const XSUM_XXH128_SECRET = [
  [0, 0x005923CCEECBE8AEn, 0x5F70F4EA232F1D38n],
  [1, 0x8A52451418B2DA4Dn, 0x3A66AF5A9819198En],
  [6, 0x0B61C8ACA7D4778Fn, 0x376BD91B6432F36Dn],
  [12, 0xAF82F6EBA263D7D8n, 0x90A3C2D839F57D0Fn]
];
const xxh128SecBound = XXHash128.withSecret(secret);
for (const [len, low64, high64] of XSUM_XXH128_SECRET) {
  const exp = u128Hex(low64, high64);
  const expInt = (high64 << 64n) | low64;
  const data = sanityBuffer.subarray(0, len);
  assert.strictEqual(hex(xxh128SecBound.hash(data)), exp);
  assert.strictEqual(xxh128SecBound.hashInt(data), expInt);
  assert.strictEqual(xxh128SecBound.hashHex(data).toUpperCase(), exp);
  const h = new XXHash128(secret);
  h.update(data);
  assert.strictEqual(hex(h.digest()), exp);
}


// ══════════════════════════════════════════════════════════════════════
// v2.2 Comprehensive Test Suite (API, inputs, streams, safety, threads)
// ══════════════════════════════════════════════════════════════════════

const vm = require('vm');
const { Readable, PassThrough } = require('stream');
const { Worker } = require('worker_threads');

const ALL_ALGOS = [
  { name: 'XXHash32', Cls: XXHash32, width: 4, is32: true, hasSecret: false },
  { name: 'XXHash64', Cls: XXHash64, width: 8, is32: false, hasSecret: false },
  { name: 'XXHash3', Cls: XXHash3, width: 8, is32: false, hasSecret: true },
  { name: 'XXHash128', Cls: XXHash128, width: 16, is32: false, hasSecret: true }
];

function checkDigestFormats(label, Cls, width, input) {
  const buf = Cls.hash(input);
  const intVal = Cls.hashInt(input);
  const hexVal = Cls.hashHex(input);

  assert.strictEqual(Cls.hashInto, undefined, `${label}: hashInto must not be exposed`);
  assert.ok(Buffer.isBuffer(buf), `${label}: hash returns Buffer`);
  assert.strictEqual(buf.length, width, `${label}: hash length`);
  assert.strictEqual(hexVal.length, width * 2, `${label}: hashHex length`);
  assert.strictEqual(hexVal, hexVal.toLowerCase(), `${label}: hashHex lowercase`);
  assert.strictEqual(buf.toString('hex'), hexVal, `${label}: hash vs hashHex`);
  assert.strictEqual(
    intVal.toString(16).padStart(width * 2, '0'),
    hexVal,
    `${label}: hashInt vs hashHex`
  );
  if (width === 4) {
    assert.strictEqual(typeof intVal, 'number', `${label}: XXHash32 hashInt is number`);
    assert.ok(intVal >= 0 && intVal <= 0xffffffff, `${label}: uint32 range`);
  } else {
    assert.strictEqual(typeof intVal, 'bigint', `${label}: 64/128-bit hashInt is bigint`);
    assert.ok(intVal >= 0n, `${label}: unsigned bigint`);
  }
  return hexVal;
}

console.log('v2.2 - byteLength, output formats, and boundary lengths');
const boundaryLengths = [0, 1, 3, 4, 8, 16, 17, 31, 32, 128, 129, 240, 241, 256, 257, 1024, 65536];
const bigBuf = Buffer.alloc(65536);
for (let i = 0; i < bigBuf.length; i++) bigBuf[i] = (i * 37 + 13) & 0xff;

for (const { name, Cls, width } of ALL_ALGOS) {
  assert.strictEqual(Cls.byteLength, width, `${name}.byteLength`);
  const inst = Cls.createHasher();
  assert.strictEqual(inst.byteLength, width, `${name} instance.byteLength`);
  assert.ok(inst instanceof Cls, `${name}.createHasher instanceof`);
  assert.strictEqual(inst.digestInto, undefined, `${name} instance.digestInto must not be exposed`);

  for (const len of boundaryLengths) {
    const slice = bigBuf.subarray(0, len);
    const expectedHex = checkDigestFormats(`${name}[${len}]`, Cls, width, slice);

    // Streaming equivalence (split in 2 chunks)
    const h = new Cls();
    const mid = len >> 1;
    assert.strictEqual(h.update(slice.subarray(0, mid)), h, 'update chainable');
    assert.strictEqual(h.update(slice.subarray(mid)), h, 'update chainable');
    assert.strictEqual(h.digest().toString('hex'), expectedHex);
    assert.strictEqual(h.digestHex(), expectedHex);
    assert.strictEqual(h.digestInt().toString(16).padStart(width * 2, '0'), expectedHex);
    // Repeated digest must not mutate state
    assert.strictEqual(h.digestHex(), expectedHex);
  }
}

console.log('v2.2 - all binary input types, all TypedArrays (incl. Float16Array), subclasses, and resizable buffers');
{
  const raw = new ArrayBuffer(48);
  const fullU8 = new Uint8Array(raw);
  for (let i = 0; i < fullU8.length; i++) fullU8[i] = (i * 7 + 3) & 0xff;

  class SubUint8Array extends Uint8Array {}

  const subBuf = Buffer.from(raw, 8, 32);
  const subU8 = new Uint8Array(raw, 8, 32);
  const ab32 = new ArrayBuffer(32);
  new Uint8Array(ab32).set(subU8);
  const sab32 = new SharedArrayBuffer(32);
  new Uint8Array(sab32).set(subU8);

  const views = [
    ['Int8Array(offset)', new Int8Array(raw, 8, 32)],
    ['Uint8Array(offset)', subU8],
    ['Uint8ClampedArray(offset)', new Uint8ClampedArray(raw, 8, 32)],
    ['SubUint8Array(offset)', new SubUint8Array(raw, 8, 32)],
    ['Int16Array(offset)', new Int16Array(raw, 8, 16)],
    ['Uint16Array(offset)', new Uint16Array(raw, 8, 16)],
    ['Int32Array(offset)', new Int32Array(raw, 8, 8)],
    ['Uint32Array(offset)', new Uint32Array(raw, 8, 8)],
    ['Float32Array(offset)', new Float32Array(raw, 8, 8)],
    ['Float64Array(offset)', new Float64Array(raw, 8, 4)],
    ['BigInt64Array(offset)', new BigInt64Array(raw, 8, 4)],
    ['BigUint64Array(offset)', new BigUint64Array(raw, 8, 4)],
    ['DataView(offset)', new DataView(raw, 8, 32)],
    ['ArrayBuffer', ab32],
    ['SharedArrayBuffer', sab32]
  ];
  if (typeof Float16Array === 'function') {
    views.push(['Float16Array(offset)', new Float16Array(raw, 8, 16)]);
  }

  for (const { name, Cls } of ALL_ALGOS) {
    const ref = Cls.hashHex(subBuf);
    for (const [label, val] of views) {
      assert.strictEqual(Cls.hashHex(val), ref, `${name} ${label} one-shot`);
      assert.strictEqual(Cls.hash(val).toString('hex'), ref, `${name} ${label} hash()`);
      assert.strictEqual(new Cls().update(val).digestHex(), ref, `${name} ${label} streaming`);
    }
    // Empty views/buffers
    const emptyRef = Cls.hashHex(Buffer.alloc(0));
    assert.strictEqual(Cls.hashHex(new Uint8Array(0)), emptyRef);
    assert.strictEqual(Cls.hashHex(new Int32Array(0)), emptyRef);
    assert.strictEqual(Cls.hashHex(new ArrayBuffer(0)), emptyRef);
    assert.strictEqual(Cls.hashHex(new SharedArrayBuffer(0)), emptyRef);
    assert.strictEqual(Cls.hashHex(new DataView(new ArrayBuffer(0))), emptyRef);
    if (typeof Float16Array === 'function') {
      assert.strictEqual(Cls.hashHex(new Float16Array(0)), emptyRef);
    }
  }

  // ES2024 Resizable ArrayBuffer & Growable SharedArrayBuffer (Node 20+)
  let rab = null;
  try {
    rab = new ArrayBuffer(16, { maxByteLength: 64 });
  } catch (_) {}
  if (rab && typeof rab.resize === 'function') {
    const rabView = new Uint8Array(rab); // length-tracking view
    rabView.set(subU8.subarray(0, 16));
    assert.strictEqual(XXHash3.hashHex(rab), XXHash3.hashHex(subBuf.subarray(0, 16)));
    assert.strictEqual(XXHash3.hashHex(rabView), XXHash3.hashHex(subBuf.subarray(0, 16)));
    rab.resize(32);
    rabView.set(subU8.subarray(16, 32), 16);
    assert.strictEqual(XXHash3.hashHex(rab), XXHash3.hashHex(subBuf));
    assert.strictEqual(XXHash3.hashHex(rabView), XXHash3.hashHex(subBuf));
    rab.resize(0);
    assert.strictEqual(XXHash3.hashHex(rab), XXHash3.hashHex(Buffer.alloc(0)));
    assert.strictEqual(XXHash3.hashHex(rabView), XXHash3.hashHex(Buffer.alloc(0)));
  }

  let gsab = null;
  try {
    gsab = new SharedArrayBuffer(16, { maxByteLength: 64 });
  } catch (_) {}
  if (gsab && typeof gsab.grow === 'function') {
    const gsabView = new Uint8Array(gsab);
    gsabView.set(subU8.subarray(0, 16));
    assert.strictEqual(XXHash3.hashHex(gsab), XXHash3.hashHex(subBuf.subarray(0, 16)));
    assert.strictEqual(XXHash3.hashHex(gsabView), XXHash3.hashHex(subBuf.subarray(0, 16)));
    gsab.grow(32);
    gsabView.set(subU8.subarray(16, 32), 16);
    assert.strictEqual(XXHash3.hashHex(gsab), XXHash3.hashHex(subBuf));
    assert.strictEqual(XXHash3.hashHex(gsabView), XXHash3.hashHex(subBuf));
  }
}

console.log('v2.2 - UTF-8 strings (empty, NUL, short, medium, long > 65536, multibyte, surrogates)');
{
  const testStrings = [
    '',
    'a',
    '\0',
    'a\0b\0\0c',
    'a'.repeat(31),
    'a'.repeat(32),
    'a'.repeat(240),
    'a'.repeat(241),
    'a'.repeat(4096),
    'a'.repeat(65536),
    'a'.repeat(65537),
    'a'.repeat(131072),
    'café résumé naïve über façade',
    '日本語のテスト文字列🔥🚀✨🎉',
    '日'.repeat(20) + '🚀'.repeat(20),
    'あ'.repeat(30000), // > 65536 UTF-8 bytes inside medium tier (30000 <= 65536 units, 90000 UTF-8 bytes)
    'hi\uD800there\uDFFFend', // unpaired surrogates -> U+FFFD matching Buffer.from(..., 'utf8')
    'z'.repeat(70000) + '🚀\0\uD800'
  ];

  for (const str of testStrings) {
    const refBuf = Buffer.from(str, 'utf8');
    for (const { name, Cls, width } of ALL_ALGOS) {
      const expected = Cls.hashHex(refBuf);
      assert.strictEqual(Cls.hashHex(str), expected, `${name} hashHex(str len=${str.length})`);
      assert.strictEqual(Cls.hash(str).toString('hex'), expected, `${name} hash(str len=${str.length})`);
      assert.strictEqual(
        Cls.hashInt(str).toString(16).padStart(width * 2, '0'),
        expected,
        `${name} hashInt(str len=${str.length})`
      );
      assert.strictEqual(new Cls().update(str).digestHex(), expected, `${name} stream(str len=${str.length})`);
    }
  }
}

console.log('v2.2 - seeds, secrets, withSeed, withSecret, withSecretAndSeed, and immutability');
{
  // Seeded XXHash32
  assert.strictEqual(XXHash32.withSeed(0), XXHash32.withSeed(0n));
  assert.strictEqual(XXHash32.withSeed(0), XXHash32.withSeed());
  assert.strictEqual(XXHash32.withSeed(0), XXHash32.withSeed(Buffer.alloc(4)));

  const s32Num = 0xdeadbeef;
  const s32Buf = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
  const b32a = XXHash32.withSeed(s32Num);
  const b32b = XXHash32.withSeed(BigInt(s32Num));
  const b32c = XXHash32.withSeed(s32Buf);
  const b32d = XXHash32.withSeed(new DataView(s32Buf.buffer, s32Buf.byteOffset, 4));
  for (const inp of [Buffer.from('hello'), 'hello', 'x'.repeat(100), 'y'.repeat(70000)]) {
    const h = b32a.hashHex(inp);
    assert.strictEqual(b32b.hashHex(inp), h);
    assert.strictEqual(b32c.hashHex(inp), h);
    assert.strictEqual(b32d.hashHex(inp), h);
    assert.strictEqual(b32a.hash(inp).toString('hex'), h);
    assert.strictEqual(b32a.hashInt(inp).toString(16).padStart(8, '0'), h);
    assert.strictEqual(b32a.createHasher().update(inp).digestHex(), h);
    assert.strictEqual(new XXHash32(s32Num).update(inp).digestHex(), h);
  }

  // Seeded XXHash64
  assert.strictEqual(XXHash64.withSeed(0), XXHash64.withSeed(0n));
  const s64Big = 0x9e3779b185ebca8dn;
  const b64a = XXHash64.withSeed(s64Big);
  const b64b = XXHash64.withSeed(big_seed);
  for (const inp of [Buffer.from('hello'), 'hello', 'x'.repeat(300), 'y'.repeat(70000)]) {
    const h = b64a.hashHex(inp);
    assert.strictEqual(b64b.hashHex(inp), h);
    assert.strictEqual(b64a.createHasher().update(inp).digestHex(), h);
    assert.strictEqual(new XXHash64(s64Big).update(inp).digestHex(), h);
  }
  // 4-byte binary seed widened to 64-bit matches number seed
  assert.strictEqual(XXHash64.withSeed(buf_seed).hashHex('test'), XXHash64.withSeed(seed).hashHex('test'));

  // XXHash3 & XXHash128: withSeed (lazy 192B secret boundary <= 240 vs > 240), withSecret, withSecretAndSeed
  for (const Cls of [XXHash3, XXHash128]) {
    assert.strictEqual(Cls.withSeed(0), Cls.withSeed(0n));
    assert.strictEqual(Cls.withSeed(0), Cls.withSeed());

    // Fresh withSeed: first short (<=240, no derived secret yet), then long (>240, triggers lazy derivation), then short again
    const ws = Cls.withSeed(s64Big);
    for (const inp of [
      Buffer.alloc(0),
      Buffer.alloc(32, 1),
      Buffer.alloc(240, 2),
      Buffer.alloc(241, 3),
      Buffer.alloc(2048, 4),
      'short',
      'm'.repeat(100),
      'm'.repeat(300),
      'L'.repeat(70000)
    ]) {
      const expected = new Cls(big_seed).update(inp).digestHex();
      assert.strictEqual(ws.hashHex(inp), expected);
      assert.strictEqual(ws.hash(inp).toString('hex'), expected);
      assert.strictEqual(ws.hashInt(inp).toString(16).padStart(Cls.byteLength * 2, '0'), expected);
      assert.strictEqual(ws.hashInto, undefined);
      assert.strictEqual(ws.createHasher().update(inp).digestHex(), expected);
    }

    // withSecret + caller mutation immutability
    const mutableSecret = Buffer.from(secret);
    const wsec = Cls.withSecret(mutableSecret);
    const hSec = new Cls(mutableSecret);
    const beforeShort = wsec.hashHex(sanityBuffer.subarray(0, 32));
    const beforeLong = wsec.hashHex(sanityBuffer.subarray(0, 2048));
    // Mutate caller's buffer AFTER creation -> digests must NOT change!
    mutableSecret.fill(0xff);
    assert.strictEqual(wsec.hashHex(sanityBuffer.subarray(0, 32)), beforeShort);
    assert.strictEqual(wsec.hashHex(sanityBuffer.subarray(0, 2048)), beforeLong);
    assert.strictEqual(hSec.reset().update(sanityBuffer.subarray(0, 2048)).digestHex(), beforeLong);
    assert.strictEqual(wsec.createHasher().update(sanityBuffer.subarray(0, 2048)).digestHex(), beforeLong);
    for (const str of ['short', 'm'.repeat(100), 'm'.repeat(300), 'L'.repeat(70000)]) {
      assert.strictEqual(wsec.hashHex(str), wsec.hashHex(Buffer.from(str)));
      assert.strictEqual(wsec.createHasher().update(str).digestHex(), wsec.hashHex(str));
    }

    // withSecretAndSeed (including seed = 0n and non-zero seed!)
    for (const testSeed of [0n, 42n, s64Big]) {
      const secCopy = Buffer.from(secret);
      const wss = Cls.withSecretAndSeed(secCopy, testSeed);
      secCopy.fill(0x00); // immutability check

      // Contract: <= 240 B matches withSeed(testSeed); > 240 B matches withSecret(secret)
      const shortBuf = sanityBuffer.subarray(0, 240);
      const longBuf = sanityBuffer.subarray(0, 241);
      const shortStr = 's'.repeat(240);
      const longStr = 's'.repeat(241);
      const veryLongStr = 'v'.repeat(70000);

      assert.strictEqual(wss.hashHex(shortBuf), Cls.withSeed(testSeed).hashHex(shortBuf));
      assert.strictEqual(wss.hashHex(longBuf), Cls.withSecret(secret).hashHex(longBuf));
      assert.strictEqual(wss.hashHex(shortStr), Cls.withSeed(testSeed).hashHex(shortStr));
      assert.strictEqual(wss.hashHex(longStr), Cls.withSecret(secret).hashHex(longStr));
      assert.strictEqual(wss.hashHex(veryLongStr), Cls.withSecret(secret).hashHex(veryLongStr));

      // Streaming withSecretAndSeed matches one-shot across <= 240 and > 240
      const sh = wss.createHasher();
      assert.strictEqual(sh.update(shortBuf).digestHex(), wss.hashHex(shortBuf));
      sh.reset();
      assert.strictEqual(sh.update(longBuf.subarray(0, 100)).update(longBuf.subarray(100)).digestHex(), wss.hashHex(longBuf));
      // Clone of secretAndSeed hasher
      const sh2 = sh.clone();
      sh.update('extra1');
      sh2.update('extra2');
      assert.notStrictEqual(sh.digestHex(), sh2.digestHex());
    }
  }
}

console.log('v2.2 - strictly 1-arg Array.prototype.map safety');
{
  const items = ['alpha', 'beta', Buffer.from('gamma')];
  for (const { Cls } of ALL_ALGOS) {
    assert.deepStrictEqual(items.map(Cls.hashHex), items.map((x) => Cls.hashHex(x)));
    assert.deepStrictEqual(items.map(Cls.hashInt), items.map((x) => Cls.hashInt(x)));
    assert.deepStrictEqual(
      items.map(Cls.hash).map((b) => b.toString('hex')),
      items.map((x) => Cls.hashHex(x))
    );
    const bound = Cls.withSeed(7);
    assert.deepStrictEqual(items.map(bound.hashHex), items.map((x) => bound.hashHex(x)));
    assert.deepStrictEqual(items.map(bound.hashInt), items.map((x) => bound.hashInt(x)));
    assert.deepStrictEqual(
      items.map(bound.hash).map((b) => b.toString('hex')),
      items.map((x) => bound.hashHex(x))
    );
  }
}

console.log('v2.2 - clone() independence & reset() chaining');
for (const { Cls, hasSecret } of ALL_ALGOS) {
  const configs = [
    () => new Cls(),
    () => new Cls(42),
    ...(hasSecret ? [() => new Cls(secret), () => Cls.withSecretAndSeed(secret, 99n).createHasher()] : [])
  ];
  for (const make of configs) {
    const h1 = make().update('prefix-').update(Buffer.alloc(300, 0x11));
    const h2 = h1.clone();
    assert.ok(h2 instanceof Cls);
    assert.strictEqual(h1.digestHex(), h2.digestHex());

    h1.update('branch-A');
    h2.update('branch-B');
    assert.notStrictEqual(h1.digestHex(), h2.digestHex());

    // Reset h1 and verify it matches fresh hasher
    assert.strictEqual(h1.reset(), h1);
    assert.strictEqual(h1.update('fresh').digestHex(), make().update('fresh').digestHex());
  }
}

console.log('v2.2 - security hardening (#private, Buffer transfer, detached buffers, bad args)');
{
  for (const { Cls } of ALL_ALGOS) {
    const h = new Cls();
    assert.deepStrictEqual(Object.getOwnPropertySymbols(h), []);
    assert.deepStrictEqual(Object.getOwnPropertyNames(h), []);
  }

  // Buffer transfer safety: on Node 22+, Buffer.allocUnsafe's pool cannot be transferred,
  // and copying via new Uint8Array(digest) yields an independent transferable ArrayBuffer on all Node versions.
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (typeof structuredClone === 'function') {
    const pooled1 = XXHash3.hash('hello');
    const pooled2 = new XXHash3().update('hello').digest();
    if (nodeMajor >= 22) {
      assert.throws(
        () => structuredClone(pooled1.buffer, { transfer: [pooled1.buffer] }),
        (err) => err && (err.name === 'DataCloneError' || /transfer/i.test(err.message))
      );
      assert.throws(
        () => structuredClone(pooled2.buffer, { transfer: [pooled2.buffer] }),
        (err) => err && (err.name === 'DataCloneError' || /transfer/i.test(err.message))
      );
    }

    const transferable = new Uint8Array(pooled1);
    const expectedHex = pooled1.toString('hex');
    const clonedBuf = structuredClone(transferable.buffer, { transfer: [transferable.buffer] });
    assert.strictEqual(transferable.byteLength, 0); // detached after transfer
    assert.strictEqual(Buffer.from(clonedBuf).toString('hex'), expectedHex);

    // Detached ArrayBuffer and Uint8Array hash as 0 bytes without crashing, and fail cleanly as seed/secret
    const ab = new ArrayBuffer(192);
    const u8 = new Uint8Array(ab);
    structuredClone(ab, { transfer: [ab] });
    assert.strictEqual(ab.byteLength, 0);
    assert.strictEqual(XXHash3.hashHex(ab), XXHash3.hashHex(Buffer.alloc(0)));
    assert.strictEqual(XXHash3.hashHex(u8), XXHash3.hashHex(Buffer.alloc(0)));
    assert.strictEqual(new XXHash3().update(u8).digestHex(), XXHash3.hashHex(Buffer.alloc(0)));
    assert.throws(() => XXHash32.withSeed(ab), RangeError);
    assert.throws(() => XXHash32.withSeed(u8), RangeError);
    assert.throws(() => XXHash3.withSecret(ab), RangeError);
    assert.throws(() => XXHash3.withSecret(u8), RangeError);
  }

  // Invalid inputs & seeds & secrets (including revoked/trapped Proxies)
  const { proxy: revokedProxy, revoke } = Proxy.revocable({}, {});
  revoke();
  const trappedProxy = new Proxy({}, {
    getPrototypeOf() {
      throw new Error('should-not-invoke-getPrototypeOf');
    }
  });
  for (const bad of [null, undefined, 123, {}, [], true, Symbol('x'), revokedProxy, trappedProxy]) {
    assert.throws(() => XXHash3.hash(bad), TypeError);
    assert.throws(() => XXHash3.hashInt(bad), TypeError);
    assert.throws(() => XXHash3.hashHex(bad), TypeError);
    assert.throws(() => new XXHash3().update(bad), TypeError);
  }

  // Bad seeds
  assert.throws(() => new XXHash32(-1), RangeError);
  assert.throws(() => new XXHash32(0x100000000), RangeError);
  assert.throws(() => new XXHash32(1.5), RangeError);
  assert.throws(() => new XXHash32(NaN), RangeError);
  assert.throws(() => new XXHash32(Buffer.alloc(3)), RangeError);
  assert.throws(() => new XXHash32(Buffer.alloc(8)), RangeError);
  assert.throws(() => new XXHash32('1234'), TypeError);

  assert.throws(() => new XXHash64(-1), RangeError);
  assert.throws(() => new XXHash64(-1n), RangeError);
  assert.throws(() => new XXHash64(1n << 64n), RangeError);
  assert.throws(() => new XXHash64(Number.MAX_SAFE_INTEGER + 1), RangeError);
  assert.throws(() => new XXHash64(Buffer.alloc(5)), RangeError);
  assert.throws(() => new XXHash64('seed'), TypeError);

  assert.throws(() => new XXHash3(Buffer.alloc(135)), RangeError);
  assert.throws(() => XXHash3.withSecret(Buffer.alloc(135)), RangeError);
  assert.throws(() => XXHash3.withSecret('not-binary'), TypeError);
  assert.throws(() => XXHash128.withSecretAndSeed(Buffer.alloc(100), 1n), RangeError);

  // Module reload (require.cache eviction) isolation
  {
    const modPath = require.resolve(addonSpecifier);
    const saved = require.cache[modPath];
    const mediumStr = 'm'.repeat(100);
    const longStr = 'g'.repeat(10000);
    const refMedium = XXHash3.hashHex(Buffer.from(mediumStr));
    const refLong = XXHash3.hashHex(Buffer.from(longStr));
    assert.strictEqual(XXHash3.hashHex(longStr), refLong);
    delete require.cache[modPath];
    const reloaded = require(addonSpecifier);
    require.cache[modPath] = saved;
    assert.strictEqual(XXHash3.hashHex(mediumStr), refMedium);
    assert.strictEqual(XXHash3.hashHex(longStr), refLong);
    assert.strictEqual(reloaded.XXHash3.hashHex(mediumStr), refMedium);
    assert.strictEqual(reloaded.XXHash3.hashHex(longStr), refLong);
  }
}

console.log('v2.2 - cross-realm node:vm inputs');
{
  const vmU8 = vm.runInNewContext('new Uint8Array([10, 20, 30, 40])');
  const vmAb = vm.runInNewContext('const b = new ArrayBuffer(4); new Uint8Array(b).set([10, 20, 30, 40]); b');
  const vmSab = vm.runInNewContext('const b = new SharedArrayBuffer(4); new Uint8Array(b).set([10, 20, 30, 40]); b');
  const ref = XXHash3.hashHex(Buffer.from([10, 20, 30, 40]));
  assert.strictEqual(XXHash3.hashHex(vmU8), ref);
  assert.strictEqual(XXHash3.hashHex(vmAb), ref);
  assert.strictEqual(XXHash3.hashHex(vmSab), ref);
  assert.strictEqual(new XXHash3().update(vmSab).digestHex(), ref);
  assert.strictEqual(XXHash32.withSeed(vmSab).hashHex('x'), XXHash32.withSeed(Buffer.from([10, 20, 30, 40])).hashHex('x'));
}

console.log('v2.2 - GC stress');
{
  const expected = XXHash3.withSecret(secret).hashHex('gc-stress-payload');
  for (let i = 0; i < 200; i++) {
    const h = new XXHash3(secret).update('gc-stress-').update('payload');
    assert.strictEqual(h.digestHex(), expected);
    if (i % 50 === 0 && typeof global.gc === 'function') {
      global.gc();
    }
  }
  if (typeof global.gc === 'function') {
    global.gc();
  }
}

async function runAsyncTests() {
  console.log('v2.2 - hashStream / hashStreamInt / hashStreamHex (Readable, Web ReadableStream, getReader, AsyncIterable, Iterable)');
  const chunks = [Buffer.from('hello '), 'world ', new Uint8Array([33, 63]), ' 🚀'];
  const joined = Buffer.concat(chunks.map((c) => (typeof c === 'string' ? Buffer.from(c) : Buffer.from(c))));

  for (const { name, Cls, width } of ALL_ALGOS) {
    const expected = Cls.hashHex(joined);
    const expectedInt = Cls.hashInt(joined);

    // Node Readable (Buffer chunks)
    const r1 = Readable.from(chunks.map((c) => (typeof c === 'string' ? Buffer.from(c) : Buffer.from(c))));
    assert.strictEqual((await Cls.hashStream(r1)).toString('hex'), expected, `${name} Readable buf`);

    // Node Readable with setEncoding('utf8')
    const rStr = Readable.from([joined]);
    rStr.setEncoding('utf8');
    assert.strictEqual(await Cls.hashStreamHex(rStr), expected, `${name} Readable utf8`);

    // Node PassThrough async push
    const pt = new PassThrough();
    const pPt = Cls.hashStreamInt(pt);
    pt.write(joined.subarray(0, 5));
    pt.end(joined.subarray(5));
    assert.strictEqual(await pPt, expectedInt, `${name} PassThrough`);

    // Empty Readable
    assert.strictEqual(await Cls.hashStreamHex(Readable.from([])), Cls.hashHex(Buffer.alloc(0)));

    // Sync Iterable (array & generator)
    assert.strictEqual(await Cls.hashStreamHex(chunks), expected, `${name} sync array`);
    function* gen() {
      for (const c of chunks) yield c;
    }
    assert.strictEqual(await Cls.hashStreamHex(gen()), expected, `${name} sync generator`);

    // AsyncIterable
    async function* asyncGen() {
      for (const c of chunks) {
        await Promise.resolve();
        yield c;
      }
    }
    assert.strictEqual(await Cls.hashStreamHex(asyncGen()), expected, `${name} async generator`);

    // Web ReadableStream (Node 18+ global or Node 16 stream/web)
    const WebRS = typeof ReadableStream === 'function' ? ReadableStream : require('stream/web').ReadableStream;
    const webStream = new WebRS({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      }
    });
    assert.strictEqual(await Cls.hashStreamHex(webStream), expected, `${name} Web ReadableStream`);

    // Explicit Node 16 getReader() fallback path (object with ONLY getReader, no Symbol.asyncIterator)
    let readerReleased = false;
    let idx = 0;
    const readerOnlyStream = {
      getReader() {
        return {
          async read() {
            if (idx < chunks.length) return { done: false, value: chunks[idx++] };
            return { done: true, value: undefined };
          },
          async cancel() {},
          releaseLock() { readerReleased = true; }
        };
      }
    };
    assert.strictEqual(await Cls.hashStreamHex(readerOnlyStream), expected, `${name} getReader() fallback`);
    assert.strictEqual(readerReleased, true, `${name} getReader() must releaseLock`);

    // Bound facade hashStream*
    const bound = Cls.withSeed(77);
    assert.strictEqual(await bound.hashStreamHex(chunks), bound.hashHex(joined));
    assert.strictEqual((await bound.hashStream(Readable.from([joined]))).toString('hex'), bound.hashHex(joined));
    assert.strictEqual(
      (await bound.hashStreamInt(asyncGen())).toString(16).padStart(width * 2, '0'),
      bound.hashHex(joined)
    );
  }

  // getReader() error & cancel/releaseLock contract
  {
    let cancelled = false;
    let released = false;
    const badReaderStream = {
      getReader() {
        return {
          async read() { return { done: false, value: 12345 }; },
          async cancel() { cancelled = true; },
          releaseLock() { released = true; }
        };
      }
    };
    await assert.rejects(() => XXHash3.hashStream(badReaderStream), TypeError);
    assert.strictEqual(cancelled, true, 'getReader() must cancel on bad chunk');
    assert.strictEqual(released, true, 'getReader() must releaseLock on error');
  }

  // Already-ended & already-errored Readable streams
  {
    const ended = Readable.from([]);
    for await (const _ of ended) {}
    assert.strictEqual(ended.readableEnded, true);
    assert.strictEqual(await XXHash3.hashStreamHex(ended), XXHash3.hashHex(Buffer.alloc(0)));

    const preErrored = new PassThrough();
    preErrored.on('error', () => {});
    preErrored.destroy(new Error('already-errored'));
    await new Promise((r) => setImmediate(r));
    if (preErrored.errored) {
      await assert.rejects(() => XXHash3.hashStream(preErrored), /already-errored/);
    }
  }

  // Stream error handling & rejections
  for (const rejected of [
    'not-a-stream',
    Buffer.from('not-a-stream'),
    new Uint8Array([1, 2, 3]),
    new ArrayBuffer(8),
    new SharedArrayBuffer(8),
    null,
    undefined,
    42
  ]) {
    await assert.rejects(() => XXHash3.hashStream(rejected), TypeError);
  }

  // Errored Readable stream
  const errStream = new Readable({
    read() {
      this.destroy(new Error('stream-boom'));
    }
  });
  await assert.rejects(() => XXHash3.hashStream(errStream), /stream-boom/);

  // Prematurely destroyed Readable without error (both in-flight and already-closed)
  const closedStream = new PassThrough();
  const pClosed = XXHash3.hashStream(closedStream);
  closedStream.destroy();
  await assert.rejects(() => pClosed, /closed prematurely/i);

  const alreadyDestroyed = new PassThrough();
  alreadyDestroyed.destroy();
  await new Promise((r) => alreadyDestroyed.once('close', r));
  await assert.rejects(() => XXHash3.hashStream(alreadyDestroyed), /closed prematurely/i);

  // Synchronously emitting stream on .on('data')
  const { EventEmitter } = require('events');
  const syncStream = new EventEmitter();
  syncStream.read = () => null;
  const origSyncOn = syncStream.on.bind(syncStream);
  syncStream.on = (ev, fn) => {
    origSyncOn(ev, fn);
    if (ev === 'data') {
      syncStream.emit('data', Buffer.from('sync-data'));
      syncStream.emit('end');
    }
    return syncStream;
  };
  assert.strictEqual(await XXHash3.hashStreamHex(syncStream), XXHash3.hashHex('sync-data'));

  // Invalid chunk inside stream: destroys stream and avoids unhandled late 'error'
  await assert.rejects(() => XXHash3.hashStream([12345]), TypeError);
  const badObjStream = Readable.from([{ not: 'hashable' }], { objectMode: true });
  await assert.rejects(() => XXHash3.hashStream(badObjStream), TypeError);

  let streamDestroyed = false;
  let pushedOnce = false;
  const lateErrStream = new Readable({
    objectMode: true,
    read() {
      if (!pushedOnce) {
        pushedOnce = true;
        this.push(12345);
      }
    },
    destroy(err, cb) {
      streamDestroyed = true;
      cb(err);
    }
  });
  await assert.rejects(() => XXHash3.hashStream(lateErrStream), TypeError);
  assert.strictEqual(streamDestroyed, true);
  await new Promise((r) => setImmediate(r));

  console.log('v2.2 - 16-worker worker_threads concurrency & exact-digest verification');
  const addonPath = require.resolve(addonSpecifier);
  const expectedPerWorker = Array.from({ length: 16 }, (_, id) => {
    const buf = Buffer.alloc(4096, id + 1);
    const sec = Buffer.alloc(192, id + 10);
    return {
      a: XXHash32.hashInt(buf),
      b: XXHash64.hashHex(`worker-${id}-199`),
      c: XXHash3.withSeed(BigInt(id + 1)).hashHex(buf),
      d: XXHash128.withSecret(sec).hashHex(buf),
      e: new XXHash3(sec).update(buf.subarray(0, 1000)).update(buf.subarray(1000)).digestHex()
    };
  });
  const workerCode = `
    const assert = require('assert');
    const { parentPort, workerData } = require('worker_threads');
    const { XXHash32, XXHash64, XXHash3, XXHash128 } = require(workerData.addonPath);
    const buf = Buffer.alloc(4096, workerData.id + 1);
    const sec = Buffer.alloc(192, workerData.id + 10);
    const seeded = XXHash3.withSeed(BigInt(workerData.id + 1));
    const withSec = XXHash128.withSecret(sec);
    let last;
    for (let i = 0; i < 200; i++) {
      const a = XXHash32.hashInt(buf);
      const b = XXHash64.hashHex('worker-' + workerData.id + '-' + i);
      const c = seeded.hashHex(buf);
      const d = withSec.hashHex(buf);
      const h = new XXHash3(sec).update(buf.subarray(0, 1000)).update(buf.subarray(1000));
      const e = h.clone().digestHex();
      last = { a, b, c, d, e };
    }
    assert.deepStrictEqual(last, workerData.expected);
    parentPort.postMessage({ ok: true, id: workerData.id });
  `;

  const results = await Promise.all(
    Array.from({ length: 16 }, (_, id) =>
      new Promise((resolve, reject) => {
        const w = new Worker(workerCode, {
          eval: true,
          workerData: { id, addonPath, expected: expectedPerWorker[id] }
        });
        w.on('message', resolve);
        w.on('error', reject);
        w.on('exit', (code) => {
          if (code !== 0) reject(new Error(`Worker ${id} exited with code ${code}`));
        });
      })
    )
  );
  assert.strictEqual(results.length, 16);
  assert.ok(results.every((r) => r.ok));
}

runAsyncTests()
  .then(() => {
    console.log('\nAll tests passed.');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
