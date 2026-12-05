#include "v8/fast_api_compat.h"

#include <cstdint>

namespace xxhash_v8 {

namespace {

static constexpr const char* kInputTypeErr =
    "Input must be a Buffer, TypedArray, DataView, ArrayBuffer, SharedArrayBuffer, or string";
static constexpr const char* kInvalidHasherErr = "Invalid Hasher state";

XXH_FORCE_INLINE HasherImpl* UnwrapHasherFast(v8::Local<v8::Value> ext_val) {
  return static_cast<HasherImpl*>(v8::External::Cast(*ext_val)->Value());
}

static bool UnwrapHasherChecked(
    v8::Isolate* isolate, v8::Local<v8::Value> ext_val, HasherImpl** out) {
  if (ADDON_UNLIKELY(!ext_val->IsExternal())) {
    ThrowTypeError(isolate, kInvalidHasherErr);
    return false;
  }
  auto* h = static_cast<HasherImpl*>(v8::External::Cast(*ext_val)->Value());
  if (ADDON_UNLIKELY(h == nullptr || h->freed)) {
    ThrowTypeError(isolate, kInvalidHasherErr);
    return false;
  }
  *out = h;
  return true;
}

XXH_FORCE_INLINE void WriteHasherCanonical(HasherImpl* h, uint8_t* dst) {
  switch (h->algo) {
    case ADDON_ALGO_XXH32:
      addon_write_canonical32(dst, XXH32_digest(&h->state.s32));
      return;
    case ADDON_ALGO_XXH64:
      addon_write_canonical64(dst, XXH64_digest(&h->state.s64));
      return;
    case ADDON_ALGO_XXH3:
      addon_write_canonical64(dst, XXH3_64bits_digest(&h->state.s3));
      return;
    case ADDON_ALGO_XXH128:
      addon_write_canonical128(dst, XXH3_128bits_digest(&h->state.s3));
      return;
  }
}

/* ── updateBin ───────────────────────────────────────────────────────────── */
static void SlowUpdateBin(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  if (ADDON_UNLIKELY(info.Length() < 2)) {
    ThrowTypeError(isolate, kInputTypeErr);
    return;
  }
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(!UnwrapHasherChecked(isolate, info[0], &h))) return;
  const uint8_t* data = nullptr;
  size_t len = 0;
  if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
          isolate, info[1], env->view_scratch, &data, &len, kInputTypeErr))) {
    return;
  }
  addon_hasher_update(h, data, len);
}

#if ADDON_V8_FAST_V13
static void FastUpdateBin(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    v8::Local<v8::Value> input,
    v8::FastApiCallbackOptions& options) {
  auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
  HasherImpl* h = UnwrapHasherFast(ext_val);
  const uint8_t* data = nullptr;
  size_t len = 0;
  if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
          env->isolate, input, env->view_scratch, &data, &len, kInputTypeErr))) {
    return;
  }
  addon_hasher_update(h, data, len);
}
#else
static void FastUpdateBin(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    const v8::FastApiTypedArray<uint8_t>& input,
    v8::FastApiCallbackOptions& options) {
  const size_t len = input.length();
  uint8_t* ptr = nullptr;
  if (ADDON_UNLIKELY(len == 0u || !input.getStorageIfAligned(&ptr))) {
    options.fallback = true;
    return;
  }
  addon_hasher_update(UnwrapHasherFast(ext_val), ptr, len);
}
#endif

/* ── updateStr ───────────────────────────────────────────────────────────── */
static void SlowUpdateStr(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  if (ADDON_UNLIKELY(info.Length() < 2 || !info[1]->IsString())) {
    ThrowTypeError(isolate, kInputTypeErr);
    return;
  }
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(!UnwrapHasherChecked(isolate, info[0], &h))) return;
  WithSlowV8StringUtf8(
      isolate, env, info[1].As<v8::String>(), [h](const uint8_t* ptr, size_t len) {
        addon_hasher_update(h, ptr, len);
      });
}

static void FastUpdateStr(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    const v8::FastOneByteString& input,
    v8::FastApiCallbackOptions& options) {
  auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
  HasherImpl* h = UnwrapHasherFast(ext_val);
  const auto* ptr = reinterpret_cast<const uint8_t*>(input.data);
  const size_t len = input.length;
  if (ADDON_LIKELY(addon_is_ascii(ptr, len))) {
    addon_hasher_update(h, ptr, len);
  } else {
    WithFastLatin1Utf8(env, ptr, len, [h](const uint8_t* utf8, size_t ulen) {
      addon_hasher_update(h, utf8, ulen);
    });
  }
}

/* ── digest32 / digest64 / digest128 ─────────────────────────────────────── */
static void SlowDigest32(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(info.Length() < 1 || !UnwrapHasherChecked(isolate, info[0], &h))) {
    return;
  }
  info.GetReturnValue().Set(static_cast<uint32_t>(XXH32_digest(&h->state.s32)));
}

static uint32_t FastDigest32(
    v8::Local<v8::Value> /*receiver*/, v8::Local<v8::Value> ext_val) {
  return XXH32_digest(&UnwrapHasherFast(ext_val)->state.s32);
}

static void SlowDigest64(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(info.Length() < 1 || !UnwrapHasherChecked(isolate, info[0], &h))) {
    return;
  }
  uint64_t digest = (h->algo == ADDON_ALGO_XXH3) ? XXH3_64bits_digest(&h->state.s3)
                                                 : XXH64_digest(&h->state.s64);
#if ADDON_V8_U64_VIA_OUT
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  env->xxh128_out[0] = digest;
#else
  info.GetReturnValue().Set(v8::BigInt::NewFromUnsigned(isolate, digest));
#endif
}

#if ADDON_V8_U64_VIA_OUT
static void FastDigest64(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    v8::FastApiCallbackOptions& options) {
  auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
  HasherImpl* h = UnwrapHasherFast(ext_val);
  env->xxh128_out[0] = (h->algo == ADDON_ALGO_XXH3) ? XXH3_64bits_digest(&h->state.s3)
                                                    : XXH64_digest(&h->state.s64);
}
#else
static uint64_t FastDigest64(
    v8::Local<v8::Value> /*receiver*/, v8::Local<v8::Value> ext_val) {
  HasherImpl* h = UnwrapHasherFast(ext_val);
  return (h->algo == ADDON_ALGO_XXH3) ? XXH3_64bits_digest(&h->state.s3)
                                      : XXH64_digest(&h->state.s64);
}
#endif

static void SlowDigest128(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(info.Length() < 1 || !UnwrapHasherChecked(isolate, info[0], &h))) {
    return;
  }
  XXH128_hash_t digest = XXH3_128bits_digest(&h->state.s3);
  env->xxh128_out[0] = digest.low64;
  env->xxh128_out[1] = digest.high64;
}

static void FastDigest128(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    v8::FastApiCallbackOptions& options) {
  auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
  XXH128_hash_t digest = XXH3_128bits_digest(&UnwrapHasherFast(ext_val)->state.s3);
  env->xxh128_out[0] = digest.low64;
  env->xxh128_out[1] = digest.high64;
}

/* ── digestHex ───────────────────────────────────────────────────────────── */
static void SlowDigestHex(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(info.Length() < 1 || !UnwrapHasherChecked(isolate, info[0], &h))) {
    return;
  }
  char hex[32];
  int hex_len = 0;
  switch (h->algo) {
    case ADDON_ALGO_XXH32:
      addon_write_hex32(hex, XXH32_digest(&h->state.s32));
      hex_len = 8;
      break;
    case ADDON_ALGO_XXH64:
      addon_write_hex64(hex, XXH64_digest(&h->state.s64));
      hex_len = 16;
      break;
    case ADDON_ALGO_XXH3:
      addon_write_hex64(hex, XXH3_64bits_digest(&h->state.s3));
      hex_len = 16;
      break;
    case ADDON_ALGO_XXH128:
      addon_write_hex128(hex, XXH3_128bits_digest(&h->state.s3));
      hex_len = 32;
      break;
  }
  info.GetReturnValue().Set(
      v8::String::NewFromOneByte(
          isolate,
          reinterpret_cast<const uint8_t*>(hex),
          v8::NewStringType::kNormal,
          hex_len)
          .ToLocalChecked());
}

/* ── digestInto ──────────────────────────────────────────────────────────── */
static void SlowDigestInto(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  if (ADDON_UNLIKELY(info.Length() < 3)) {
    ThrowTypeError(isolate, "digestInto requires (state, out, offset)");
    return;
  }
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(!UnwrapHasherChecked(isolate, info[0], &h))) return;
  const double offset_d = info[2]->IsNumber() ? info[2].As<v8::Number>()->Value() : -1.0;
  uint8_t* out_ptr = nullptr;
  if (ADDON_UNLIKELY(!ExtractWritableUint8Array(
          isolate,
          info[1],
          offset_d,
          addon_algo_byte_length(h->algo),
          env->view_scratch,
          &out_ptr))) {
    return;
  }
  WriteHasherCanonical(h, out_ptr);
}

#if ADDON_V8_FAST_V13
static void FastDigestInto(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    v8::Local<v8::Value> out,
    double offset_d,
    v8::FastApiCallbackOptions& options) {
  auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
  HasherImpl* h = UnwrapHasherFast(ext_val);
  uint8_t* out_ptr = nullptr;
  if (ADDON_UNLIKELY(!ExtractWritableUint8Array(
          env->isolate,
          out,
          offset_d,
          addon_algo_byte_length(h->algo),
          env->view_scratch,
          &out_ptr))) {
    return;
  }
  WriteHasherCanonical(h, out_ptr);
}
#else
static void FastDigestInto(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    const v8::FastApiTypedArray<uint8_t>& out,
    double offset_d,
    v8::FastApiCallbackOptions& options) {
  HasherImpl* h = UnwrapHasherFast(ext_val);
  const size_t req = addon_algo_byte_length(h->algo);
  const size_t out_len = out.length();
  uint8_t* out_base = nullptr;
  if (ADDON_UNLIKELY(
          out_len == 0u ||
          !out.getStorageIfAligned(&out_base) ||
          !(offset_d >= 0.0 && offset_d <= static_cast<double>(out_len)) ||
          out_len - static_cast<size_t>(offset_d) < req)) {
    options.fallback = true;
    return;
  }
  WriteHasherCanonical(h, out_base + static_cast<size_t>(offset_d));
}
#endif

/* ── digestToPool ────────────────────────────────────────────────────────── */
static void SlowDigestToPool(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  if (ADDON_UNLIKELY(info.Length() < 2)) {
    ThrowTypeError(isolate, "digestToPool requires (state, poolOffset)");
    return;
  }
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(!UnwrapHasherChecked(isolate, info[0], &h))) return;
  const uint32_t off = info[1]->Uint32Value(isolate->GetCurrentContext()).FromMaybe(0u);
  const size_t req = addon_algo_byte_length(h->algo);
  if (ADDON_UNLIKELY(
          env->bytes_pool_ptr == nullptr ||
          static_cast<size_t>(off) + req > env->bytes_pool_cap)) {
    ThrowRangeError(isolate, "Internal output pool out of bounds");
    return;
  }
  WriteHasherCanonical(h, env->bytes_pool_ptr + off);
}

static void FastDigestToPool(
    v8::Local<v8::Value> /*receiver*/,
    v8::Local<v8::Value> ext_val,
    uint32_t pool_offset,
    v8::FastApiCallbackOptions& options) {
  auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
  HasherImpl* h = UnwrapHasherFast(ext_val);
  const size_t req = addon_algo_byte_length(h->algo);
  if (ADDON_UNLIKELY(
          env->bytes_pool_ptr == nullptr ||
          static_cast<size_t>(pool_offset) + req > env->bytes_pool_cap)) {
#if ADDON_V8_FAST_V13
    ThrowRangeError(env->isolate, "Internal output pool out of bounds");
#else
    options.fallback = true;
#endif
    return;
  }
  WriteHasherCanonical(h, env->bytes_pool_ptr + pool_offset);
}

/* ── reset & clone ───────────────────────────────────────────────────────── */
static void SlowReset(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  HasherImpl* h = nullptr;
  if (ADDON_UNLIKELY(info.Length() < 1 || !UnwrapHasherChecked(isolate, info[0], &h))) {
    return;
  }
  addon_hasher_reset(h);
}

static void FastReset(
    v8::Local<v8::Value> /*receiver*/, v8::Local<v8::Value> ext_val) {
  addon_hasher_reset(UnwrapHasherFast(ext_val));
}

static void SlowClone(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  HasherImpl* src = nullptr;
  if (ADDON_UNLIKELY(info.Length() < 1 || !UnwrapHasherChecked(isolate, info[0], &src))) {
    return;
  }
  auto* dst = static_cast<HasherImpl*>(addon_alloc_aligned64(sizeof(HasherImpl)));
  if (ADDON_UNLIKELY(dst == nullptr)) {
    ThrowRangeError(isolate, "Out of memory cloning Hasher");
    return;
  }
  dst->weak_handle = nullptr;
  dst->env_prev = nullptr;
  dst->env_next = nullptr;
  addon_hasher_copy_state(dst, src);
  if (dst->ctx != nullptr) {
    dst->ctx->refcount++;
  }
  env->TrackHasher(dst);
  info.GetReturnValue().Set(env->WrapHasher(dst));
}

}  // namespace

void CreateHasherDefault(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());
  if (ADDON_UNLIKELY(info.Length() < 1 || !info[0]->IsInt32())) {
    ThrowTypeError(isolate, "createHasher requires algorithm id");
    return;
  }
  int algo_i = info[0].As<v8::Int32>()->Value();
  if (ADDON_UNLIKELY(algo_i < ADDON_ALGO_XXH32 || algo_i > ADDON_ALGO_XXH128)) {
    ThrowRangeError(isolate, "Invalid algorithm identifier");
    return;
  }
  auto* h = static_cast<HasherImpl*>(addon_alloc_aligned64(sizeof(HasherImpl)));
  if (ADDON_UNLIKELY(h == nullptr)) {
    ThrowRangeError(isolate, "Out of memory allocating Hasher");
    return;
  }
  h->algo = static_cast<uint8_t>(algo_i);
  h->mode = ADDON_MODE_DEFAULT;
  h->freed = 0;
  h->ctx = nullptr;
  h->weak_handle = nullptr;
  h->env_prev = nullptr;
  h->env_next = nullptr;
  addon_hasher_reset(h);
  env->TrackHasher(h);
  info.GetReturnValue().Set(env->WrapHasher(h));
}

void CreateHasherBound(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* ctx = static_cast<BoundContext*>(v8::External::Cast(*info.Data())->Value());
  auto* env = static_cast<EnvState*>(ctx->env_state);
  auto* h = static_cast<HasherImpl*>(addon_alloc_aligned64(sizeof(HasherImpl)));
  if (ADDON_UNLIKELY(h == nullptr)) {
    ThrowRangeError(isolate, "Out of memory allocating Hasher");
    return;
  }
  h->algo = ctx->algo;
  h->mode = ctx->mode;
  h->freed = 0;
  h->ctx = ctx;
  ctx->refcount++;
  h->weak_handle = nullptr;
  h->env_prev = nullptr;
  h->env_next = nullptr;
  addon_hasher_reset(h);
  env->TrackHasher(h);
  info.GetReturnValue().Set(env->WrapHasher(h));
}

v8::Local<v8::Object> CreateHasherOps(
    v8::Isolate* isolate,
    v8::Local<v8::Context> context,
    EnvState* /*env*/,
    v8::Local<v8::External> env_ext) {
  static const v8::CFunction kFastUpdateBin = v8::CFunction::Make(FastUpdateBin);
  static const v8::CFunction kFastUpdateStr = v8::CFunction::Make(FastUpdateStr);
  static const v8::CFunction kFastDigest32 = v8::CFunction::Make(FastDigest32);
#if ADDON_V8_U64_VIA_OUT
  static const v8::CFunction kFastDigest64 = v8::CFunction::Make(FastDigest64);
#else
  static const v8::CFunction kFastDigest64 = v8::CFunction::Make(
      FastDigest64, v8::CFunctionInfo::Int64Representation::kBigInt);
#endif
  static const v8::CFunction kFastDigest128 = v8::CFunction::Make(FastDigest128);
  static const v8::CFunction kFastDigestInto = v8::CFunction::Make(FastDigestInto);
  static const v8::CFunction kFastDigestToPool = v8::CFunction::Make(FastDigestToPool);
  static const v8::CFunction kFastReset = v8::CFunction::Make(FastReset);

  v8::Local<v8::Object> obj = v8::Object::New(isolate);
  auto set = [&](const char* key, v8::Local<v8::Value> val) {
    obj->Set(context, MakeUtf8String(isolate, key), val).Check();
  };

  set("updateBin",
      MakeFastFunction(isolate, context, SlowUpdateBin, &kFastUpdateBin, env_ext, 2));
  set("updateStr",
      MakeFastFunction(isolate, context, SlowUpdateStr, &kFastUpdateStr, env_ext, 2));
  set("digest32",
      MakeFastFunction(isolate, context, SlowDigest32, &kFastDigest32, env_ext, 1));
  set("digest64",
      MakeFastFunction(isolate, context, SlowDigest64, &kFastDigest64, env_ext, 1));
  set("digest128",
      MakeFastFunction(isolate, context, SlowDigest128, &kFastDigest128, env_ext, 1));
  set("digestHex",
      MakeFastFunction(isolate, context, SlowDigestHex, nullptr, env_ext, 1));
  set("digestInto",
      MakeFastFunction(isolate, context, SlowDigestInto, &kFastDigestInto, env_ext, 3));
  set("digestToPool",
      MakeFastFunction(isolate, context, SlowDigestToPool, &kFastDigestToPool, env_ext, 2));
  set("reset",
      MakeFastFunction(isolate, context, SlowReset, &kFastReset, env_ext, 1));
  set("clone",
      MakeFastFunction(isolate, context, SlowClone, nullptr, env_ext, 1));

  return obj;
}

}  // namespace xxhash_v8
