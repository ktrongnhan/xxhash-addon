#include "v8/fast_api_compat.h"

#include <cmath>
#include <cstdint>
#include <cstring>
#include <type_traits>

namespace xxhash_v8 {

namespace {

static constexpr const char* kInputTypeErr =
    "Input must be a Buffer, TypedArray, DataView, ArrayBuffer, SharedArrayBuffer, or string";

template <AddonAlgo A>
struct AlgoTraits;

template <>
struct AlgoTraits<ADDON_ALGO_XXH32> {
  using HashType = XXH32_hash_t;
  using FastRetType = uint32_t;
  static constexpr size_t kByteLen = 4u;
  static constexpr int kHexLen = 8;
  static constexpr bool kNeedsBigIntRet = false;
  static constexpr bool kWritesOut64 = false;
  static constexpr bool kIs128 = false;
};

template <>
struct AlgoTraits<ADDON_ALGO_XXH64> {
  using HashType = XXH64_hash_t;
#if ADDON_V8_U64_VIA_OUT
  using FastRetType = void;
  static constexpr bool kNeedsBigIntRet = false;
  static constexpr bool kWritesOut64 = true;
#else
  using FastRetType = uint64_t;
  static constexpr bool kNeedsBigIntRet = true;
  static constexpr bool kWritesOut64 = false;
#endif
  static constexpr size_t kByteLen = 8u;
  static constexpr int kHexLen = 16;
  static constexpr bool kIs128 = false;
};

template <>
struct AlgoTraits<ADDON_ALGO_XXH3> {
  using HashType = XXH64_hash_t;
#if ADDON_V8_U64_VIA_OUT
  using FastRetType = void;
  static constexpr bool kNeedsBigIntRet = false;
  static constexpr bool kWritesOut64 = true;
#else
  using FastRetType = uint64_t;
  static constexpr bool kNeedsBigIntRet = true;
  static constexpr bool kWritesOut64 = false;
#endif
  static constexpr size_t kByteLen = 8u;
  static constexpr int kHexLen = 16;
  static constexpr bool kIs128 = false;
};

template <>
struct AlgoTraits<ADDON_ALGO_XXH128> {
  using HashType = XXH128_hash_t;
  using FastRetType = void;
  static constexpr size_t kByteLen = 16u;
  static constexpr int kHexLen = 32;
  static constexpr bool kNeedsBigIntRet = false;
  static constexpr bool kWritesOut64 = false;
  static constexpr bool kIs128 = true;
};

template <AddonAlgo A, AddonMode M>
XXH_FORCE_INLINE typename AlgoTraits<A>::HashType ComputeHash(
    const uint8_t* data, size_t len, const BoundContext* ctx) {
  if constexpr (A == ADDON_ALGO_XXH32) {
    if constexpr (M == ADDON_MODE_DEFAULT) {
      return XXH32(data, len, 0u);
    } else {
      return XXH32(data, len, ctx->seed32);
    }
  } else if constexpr (A == ADDON_ALGO_XXH64) {
    if constexpr (M == ADDON_MODE_DEFAULT) {
      return XXH64(data, len, 0ULL);
    } else {
      return XXH64(data, len, ctx->seed64);
    }
  } else if constexpr (A == ADDON_ALGO_XXH3) {
    if constexpr (M == ADDON_MODE_DEFAULT) {
      return addon_xxh3_64_default(data, len);
    } else if constexpr (M == ADDON_MODE_SEED) {
      return addon_xxh3_64_seed(data, len, ctx);
    } else if constexpr (M == ADDON_MODE_SECRET) {
      return addon_xxh3_64_secret(data, len, ctx);
    } else {
      return addon_xxh3_64_secret_and_seed(data, len, ctx);
    }
  } else {
    if constexpr (M == ADDON_MODE_DEFAULT) {
      return addon_xxh3_128_default(data, len);
    } else if constexpr (M == ADDON_MODE_SEED) {
      return addon_xxh3_128_seed(data, len, ctx);
    } else if constexpr (M == ADDON_MODE_SECRET) {
      return addon_xxh3_128_secret(data, len, ctx);
    } else {
      return addon_xxh3_128_secret_and_seed(data, len, ctx);
    }
  }
}

template <AddonAlgo A>
XXH_FORCE_INLINE void WriteCanonical(
    uint8_t* dst, typename AlgoTraits<A>::HashType h) {
  if constexpr (A == ADDON_ALGO_XXH32) {
    addon_write_canonical32(dst, h);
  } else if constexpr (A == ADDON_ALGO_XXH64 || A == ADDON_ALGO_XXH3) {
    addon_write_canonical64(dst, h);
  } else {
    addon_write_canonical128(dst, h);
  }
}

template <AddonAlgo A>
XXH_FORCE_INLINE void WriteHex(
    char* dst, typename AlgoTraits<A>::HashType h) {
  if constexpr (A == ADDON_ALGO_XXH32) {
    addon_write_hex32(dst, h);
  } else if constexpr (A == ADDON_ALGO_XXH64 || A == ADDON_ALGO_XXH3) {
    addon_write_hex64(dst, h);
  } else {
    addon_write_hex128(dst, h);
  }
}

template <AddonMode M>
XXH_FORCE_INLINE void UnpackData(
    void* raw_ptr, EnvState** out_env, const BoundContext** out_ctx) {
  if constexpr (M == ADDON_MODE_DEFAULT) {
    *out_env = static_cast<EnvState*>(raw_ptr);
    *out_ctx = nullptr;
  } else {
    const auto* ctx = static_cast<const BoundContext*>(raw_ptr);
    *out_ctx = ctx;
    *out_env = static_cast<EnvState*>(ctx->env_state);
  }
}

template <AddonAlgo A>
XXH_FORCE_INLINE void SetSlowHashReturn(
    const v8::FunctionCallbackInfo<v8::Value>& info,
    EnvState* env,
    typename AlgoTraits<A>::HashType h) {
  if constexpr (A == ADDON_ALGO_XXH32) {
    info.GetReturnValue().Set(static_cast<uint32_t>(h));
  } else if constexpr (A == ADDON_ALGO_XXH64 || A == ADDON_ALGO_XXH3) {
    if constexpr (AlgoTraits<A>::kWritesOut64) {
      env->xxh128_out[0] = h;
    } else {
      info.GetReturnValue().Set(v8::BigInt::NewFromUnsigned(info.GetIsolate(), h));
    }
  } else {
    env->xxh128_out[0] = h.low64;
    env->xxh128_out[1] = h.high64;
  }
}

template <AddonAlgo A, AddonMode M>
struct OneshotOps {
  using Traits = AlgoTraits<A>;
  using HashType = typename Traits::HashType;
  using FastRet = typename Traits::FastRetType;

  /* ── hashBin ───────────────────────────────────────────────────────────── */
  static void SlowHashBin(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 1)) {
      ThrowTypeError(isolate, kInputTypeErr);
      return;
    }
    const uint8_t* data = nullptr;
    size_t len = 0;
    if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
            isolate, info[0], env->view_scratch, &data, &len, kInputTypeErr))) {
      return;
    }
    SetSlowHashReturn<A>(info, env, ComputeHash<A, M>(data, len, ctx));
  }

#if ADDON_V8_FAST_V13
  static FastRet FastHashBin(
      v8::Local<v8::Value> /*receiver*/,
      v8::Local<v8::Value> input,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    const uint8_t* data = nullptr;
    size_t len = 0;
    if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
            env->isolate, input, env->view_scratch, &data, &len, kInputTypeErr))) {
      if constexpr (!std::is_void_v<FastRet>) return 0;
      else return;
    }
    HashType h = ComputeHash<A, M>(data, len, ctx);
    if constexpr (Traits::kIs128) {
      env->xxh128_out[0] = h.low64;
      env->xxh128_out[1] = h.high64;
    } else {
      return h;
    }
  }

  /* Ultra-fast non-empty ArrayBufferView path for default xxh32/xxh64/xxh3:
   * Called exclusively by index.cjs after ArrayBuffer.isView(x) && x.byteLength > 0,
   * eliminating FastApiCallbackOptions, External::Value(), and IsArrayBufferView(). */
  static FastRet FastHashView(
      v8::Local<v8::Value> /*receiver*/,
      v8::Local<v8::Value> input) {
    if constexpr (M == ADDON_MODE_DEFAULT && !Traits::kIs128) {
      uint8_t scratch[64];
      v8::MemorySpan<uint8_t> span =
          v8::ArrayBufferView::Cast(*input)->GetContents(
              v8::MemorySpan<uint8_t>(scratch, 64u));
      return ComputeHash<A, ADDON_MODE_DEFAULT>(span.data(), span.size(), nullptr);
    } else {
      if constexpr (!std::is_void_v<FastRet>) return 0;
      else return;
    }
  }
#else
  static FastRet FastHashBin(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastApiTypedArray<uint8_t>& input,
      v8::FastApiCallbackOptions& options) {
    const size_t len = input.length();
    uint8_t* ptr = nullptr;
    if (ADDON_UNLIKELY(len == 0u || !input.getStorageIfAligned(&ptr))) {
      options.fallback = true;
      if constexpr (!std::is_void_v<FastRet>) return 0;
      else return;
    }
    if constexpr (M == ADDON_MODE_DEFAULT && !Traits::kIs128 && !Traits::kWritesOut64) {
      return ComputeHash<A, M>(ptr, len, nullptr);
    } else {
      EnvState* env = nullptr;
      const BoundContext* ctx = nullptr;
      UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);
      HashType h = ComputeHash<A, M>(ptr, len, ctx);
      if constexpr (Traits::kIs128) {
        env->xxh128_out[0] = h.low64;
        env->xxh128_out[1] = h.high64;
      } else if constexpr (Traits::kWritesOut64) {
        env->xxh128_out[0] = h;
      } else {
        return h;
      }
    }
  }
#endif

  /* ── hashStr ───────────────────────────────────────────────────────────── */
  static void SlowHashStr(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 1 || !info[0]->IsString())) {
      ThrowTypeError(isolate, kInputTypeErr);
      return;
    }
    v8::Local<v8::String> str = info[0].As<v8::String>();
    bool failed = false;
    HashType h = WithSlowV8StringUtf8(
        isolate,
        env,
        str,
        [ctx](const uint8_t* ptr, size_t len) {
          return ComputeHash<A, M>(ptr, len, ctx);
        },
        &failed);
    if (ADDON_UNLIKELY(failed)) return;
    SetSlowHashReturn<A>(info, env, h);
  }

  static FastRet FastHashStr(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastOneByteString& input,
      v8::FastApiCallbackOptions& options) {
    const auto* ptr = reinterpret_cast<const uint8_t*>(input.data);
    const size_t len = input.length;
    if constexpr (M == ADDON_MODE_DEFAULT && !Traits::kIs128 && !Traits::kWritesOut64) {
      if (ADDON_LIKELY(addon_is_ascii(ptr, len))) {
        return ComputeHash<A, M>(ptr, len, nullptr);
      }
      auto* env = static_cast<EnvState*>(FastOptionsExternalPtr(options));
      return WithFastLatin1Utf8(env, ptr, len, [](const uint8_t* utf8, size_t ulen) {
        return ComputeHash<A, M>(utf8, ulen, nullptr);
      });
    } else {
      EnvState* env = nullptr;
      const BoundContext* ctx = nullptr;
      UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

      HashType h;
      if (ADDON_LIKELY(addon_is_ascii(ptr, len))) {
        h = ComputeHash<A, M>(ptr, len, ctx);
      } else {
        h = WithFastLatin1Utf8(env, ptr, len, [ctx](const uint8_t* utf8, size_t ulen) {
          return ComputeHash<A, M>(utf8, ulen, ctx);
        });
      }
      if constexpr (Traits::kIs128) {
        env->xxh128_out[0] = h.low64;
        env->xxh128_out[1] = h.high64;
      } else if constexpr (Traits::kWritesOut64) {
        env->xxh128_out[0] = h;
      } else {
        return h;
      }
    }
  }

  /* ── hashHex (direct V8 String::NewFromOneByte) ────────────────────────── */
  static void SlowHashHex(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 1)) {
      ThrowTypeError(isolate, kInputTypeErr);
      return;
    }

    HashType h;
    v8::Local<v8::Value> arg = info[0];
    if (arg->IsString()) {
      bool failed = false;
      h = WithSlowV8StringUtf8(
          isolate,
          env,
          arg.As<v8::String>(),
          [ctx](const uint8_t* ptr, size_t len) {
            return ComputeHash<A, M>(ptr, len, ctx);
          },
          &failed);
      if (ADDON_UNLIKELY(failed)) return;
    } else {
      const uint8_t* data = nullptr;
      size_t len = 0;
      if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
              isolate, arg, env->view_scratch, &data, &len, kInputTypeErr))) {
        return;
      }
      h = ComputeHash<A, M>(data, len, ctx);
    }

    char hex[32];
    WriteHex<A>(hex, h);
    v8::Local<v8::String> out =
        v8::String::NewFromOneByte(
            isolate,
            reinterpret_cast<const uint8_t*>(hex),
            v8::NewStringType::kNormal,
            Traits::kHexLen)
            .ToLocalChecked();
    info.GetReturnValue().Set(out);
  }

  /* ── hashIntoBin ───────────────────────────────────────────────────────── */
  static void SlowHashIntoBin(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 3)) {
      ThrowTypeError(isolate, "hashInto requires input, out, and offset");
      return;
    }
    const double offset_d = info[2]->IsNumber() ? info[2].As<v8::Number>()->Value() : -1.0;
    uint8_t* out_ptr = nullptr;
    if (ADDON_UNLIKELY(!ExtractWritableUint8Array(
            isolate, info[1], offset_d, Traits::kByteLen, env->view_scratch, &out_ptr))) {
      return;
    }
    const uint8_t* data = nullptr;
    size_t len = 0;
    if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
            isolate, info[0], env->view_scratch, &data, &len, kInputTypeErr))) {
      return;
    }
    WriteCanonical<A>(out_ptr, ComputeHash<A, M>(data, len, ctx));
  }

#if ADDON_V8_FAST_V13
  static void FastHashIntoBin(
      v8::Local<v8::Value> /*receiver*/,
      v8::Local<v8::Value> input,
      v8::Local<v8::Value> out,
      double offset_d,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    uint8_t* out_ptr = nullptr;
    if (ADDON_UNLIKELY(!ExtractWritableUint8Array(
            env->isolate, out, offset_d, Traits::kByteLen, env->view_scratch, &out_ptr))) {
      return;
    }
    const uint8_t* data = nullptr;
    size_t len = 0;
    if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
            env->isolate, input, env->view_scratch, &data, &len, kInputTypeErr))) {
      return;
    }
    WriteCanonical<A>(out_ptr, ComputeHash<A, M>(data, len, ctx));
  }
#else
  static void FastHashIntoBin(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastApiTypedArray<uint8_t>& input,
      const v8::FastApiTypedArray<uint8_t>& out,
      double offset_d,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    const size_t out_len = out.length();
    const size_t in_len = input.length();
    uint8_t* out_base = nullptr;
    uint8_t* in_ptr = nullptr;
    if (ADDON_UNLIKELY(
            out_len == 0u || in_len == 0u ||
            !out.getStorageIfAligned(&out_base) ||
            !input.getStorageIfAligned(&in_ptr) ||
            !(offset_d >= 0.0 && offset_d <= static_cast<double>(out_len)) ||
            out_len - static_cast<size_t>(offset_d) < Traits::kByteLen)) {
      options.fallback = true;
      return;
    }
    HashType h = ComputeHash<A, M>(in_ptr, in_len, ctx);
    WriteCanonical<A>(out_base + static_cast<size_t>(offset_d), h);
  }
#endif

  /* ── hashIntoStr ───────────────────────────────────────────────────────── */
  static void SlowHashIntoStr(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 3 || !info[0]->IsString())) {
      ThrowTypeError(isolate, kInputTypeErr);
      return;
    }
    const double offset_d = info[2]->IsNumber() ? info[2].As<v8::Number>()->Value() : -1.0;
    uint8_t* out_ptr = nullptr;
    if (ADDON_UNLIKELY(!ExtractWritableUint8Array(
            isolate, info[1], offset_d, Traits::kByteLen, env->view_scratch, &out_ptr))) {
      return;
    }
    bool failed = false;
    HashType h = WithSlowV8StringUtf8(
        isolate,
        env,
        info[0].As<v8::String>(),
        [ctx](const uint8_t* ptr, size_t len) {
          return ComputeHash<A, M>(ptr, len, ctx);
        },
        &failed);
    if (ADDON_UNLIKELY(failed)) return;
    WriteCanonical<A>(out_ptr, h);
  }

#if ADDON_V8_FAST_V13
  static void FastHashIntoStr(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastOneByteString& input,
      v8::Local<v8::Value> out,
      double offset_d,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    uint8_t* out_ptr = nullptr;
    if (ADDON_UNLIKELY(!ExtractWritableUint8Array(
            env->isolate, out, offset_d, Traits::kByteLen, env->view_scratch, &out_ptr))) {
      return;
    }
    const auto* ptr = reinterpret_cast<const uint8_t*>(input.data);
    const size_t len = input.length;
    HashType h;
    if (ADDON_LIKELY(addon_is_ascii(ptr, len))) {
      h = ComputeHash<A, M>(ptr, len, ctx);
    } else {
      h = WithFastLatin1Utf8(env, ptr, len, [ctx](const uint8_t* utf8, size_t ulen) {
        return ComputeHash<A, M>(utf8, ulen, ctx);
      });
    }
    WriteCanonical<A>(out_ptr, h);
  }
#else
  static void FastHashIntoStr(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastOneByteString& input,
      const v8::FastApiTypedArray<uint8_t>& out,
      double offset_d,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    const size_t out_len = out.length();
    uint8_t* out_base = nullptr;
    if (ADDON_UNLIKELY(
            out_len == 0u ||
            !out.getStorageIfAligned(&out_base) ||
            !(offset_d >= 0.0 && offset_d <= static_cast<double>(out_len)) ||
            out_len - static_cast<size_t>(offset_d) < Traits::kByteLen)) {
      options.fallback = true;
      return;
    }
    const auto* ptr = reinterpret_cast<const uint8_t*>(input.data);
    const size_t len = input.length;
    HashType h;
    if (ADDON_LIKELY(addon_is_ascii(ptr, len))) {
      h = ComputeHash<A, M>(ptr, len, ctx);
    } else {
      h = WithFastLatin1Utf8(env, ptr, len, [ctx](const uint8_t* utf8, size_t ulen) {
        return ComputeHash<A, M>(utf8, ulen, ctx);
      });
    }
    WriteCanonical<A>(out_base + static_cast<size_t>(offset_d), h);
  }
#endif

  /* ── hashToPoolBin (backing hashBytes) ─────────────────────────────────── */
  static void SlowHashToPoolBin(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 2)) {
      ThrowTypeError(isolate, kInputTypeErr);
      return;
    }
    const uint32_t off = info[1]->Uint32Value(isolate->GetCurrentContext()).FromMaybe(0u);
    if (ADDON_UNLIKELY(
            env->bytes_pool_ptr == nullptr ||
            static_cast<size_t>(off) + Traits::kByteLen > env->bytes_pool_cap)) {
      ThrowRangeError(isolate, "Internal output pool out of bounds");
      return;
    }
    const uint8_t* data = nullptr;
    size_t len = 0;
    if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
            isolate, info[0], env->view_scratch, &data, &len, kInputTypeErr))) {
      return;
    }
    WriteCanonical<A>(env->bytes_pool_ptr + off, ComputeHash<A, M>(data, len, ctx));
  }

#if ADDON_V8_FAST_V13
  static void FastHashToPoolBin(
      v8::Local<v8::Value> /*receiver*/,
      v8::Local<v8::Value> input,
      uint32_t pool_offset,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    if (ADDON_UNLIKELY(
            env->bytes_pool_ptr == nullptr ||
            static_cast<size_t>(pool_offset) + Traits::kByteLen > env->bytes_pool_cap)) {
      ThrowRangeError(env->isolate, "Internal output pool out of bounds");
      return;
    }
    const uint8_t* data = nullptr;
    size_t len = 0;
    if (ADDON_UNLIKELY(!ExtractBinaryReadOnly(
            env->isolate, input, env->view_scratch, &data, &len, kInputTypeErr))) {
      return;
    }
    WriteCanonical<A>(env->bytes_pool_ptr + pool_offset, ComputeHash<A, M>(data, len, ctx));
  }
#else
  static void FastHashToPoolBin(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastApiTypedArray<uint8_t>& input,
      uint32_t pool_offset,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    const size_t len = input.length();
    uint8_t* ptr = nullptr;
    if (ADDON_UNLIKELY(
            len == 0u ||
            !input.getStorageIfAligned(&ptr) ||
            env->bytes_pool_ptr == nullptr ||
            static_cast<size_t>(pool_offset) + Traits::kByteLen > env->bytes_pool_cap)) {
      options.fallback = true;
      return;
    }
    WriteCanonical<A>(env->bytes_pool_ptr + pool_offset, ComputeHash<A, M>(ptr, len, ctx));
  }
#endif

  /* ── hashToPoolStr (backing hashBytes for strings) ─────────────────────── */
  static void SlowHashToPoolStr(const v8::FunctionCallbackInfo<v8::Value>& info) {
    v8::Isolate* isolate = info.GetIsolate();
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(v8::External::Cast(*info.Data())->Value(), &env, &ctx);

    if (ADDON_UNLIKELY(info.Length() < 2 || !info[0]->IsString())) {
      ThrowTypeError(isolate, kInputTypeErr);
      return;
    }
    const uint32_t off = info[1]->Uint32Value(isolate->GetCurrentContext()).FromMaybe(0u);
    if (ADDON_UNLIKELY(
            env->bytes_pool_ptr == nullptr ||
            static_cast<size_t>(off) + Traits::kByteLen > env->bytes_pool_cap)) {
      ThrowRangeError(isolate, "Internal output pool out of bounds");
      return;
    }
    bool failed = false;
    HashType h = WithSlowV8StringUtf8(
        isolate,
        env,
        info[0].As<v8::String>(),
        [ctx](const uint8_t* ptr, size_t len) {
          return ComputeHash<A, M>(ptr, len, ctx);
        },
        &failed);
    if (ADDON_UNLIKELY(failed)) return;
    WriteCanonical<A>(env->bytes_pool_ptr + off, h);
  }

  static void FastHashToPoolStr(
      v8::Local<v8::Value> /*receiver*/,
      const v8::FastOneByteString& input,
      uint32_t pool_offset,
      v8::FastApiCallbackOptions& options) {
    EnvState* env = nullptr;
    const BoundContext* ctx = nullptr;
    UnpackData<M>(FastOptionsExternalPtr(options), &env, &ctx);

    if (ADDON_UNLIKELY(
            env->bytes_pool_ptr == nullptr ||
            static_cast<size_t>(pool_offset) + Traits::kByteLen > env->bytes_pool_cap)) {
#if ADDON_V8_FAST_V13
      ThrowRangeError(env->isolate, "Internal output pool out of bounds");
#else
      options.fallback = true;
#endif
      return;
    }
    const auto* ptr = reinterpret_cast<const uint8_t*>(input.data);
    const size_t len = input.length;
    HashType h;
    if (ADDON_LIKELY(addon_is_ascii(ptr, len))) {
      h = ComputeHash<A, M>(ptr, len, ctx);
    } else {
      h = WithFastLatin1Utf8(env, ptr, len, [ctx](const uint8_t* utf8, size_t ulen) {
        return ComputeHash<A, M>(utf8, ulen, ctx);
      });
    }
    WriteCanonical<A>(env->bytes_pool_ptr + pool_offset, h);
  }

  /* ── Build JS bundle object for (A, M) ─────────────────────────────────── */
  static v8::Local<v8::Object> BuildBundle(
      v8::Isolate* isolate,
      v8::Local<v8::Context> context,
      v8::Local<v8::Value> data_val) {
#if ADDON_V8_FAST_V13
    static const v8::CFunction kFastBin = []() {
      if constexpr (Traits::kNeedsBigIntRet) {
        return v8::CFunction::Make(
            FastHashBin, v8::CFunctionInfo::Int64Representation::kBigInt);
      } else {
        return v8::CFunction::Make(FastHashBin);
      }
    }();
    static const v8::CFunction kFastStr = []() {
      if constexpr (Traits::kNeedsBigIntRet) {
        return v8::CFunction::Make(
            FastHashStr, v8::CFunctionInfo::Int64Representation::kBigInt);
      } else {
        return v8::CFunction::Make(FastHashStr);
      }
    }();
#else
    static const v8::CFunction kFastBin = v8::CFunction::Make(FastHashBin);
    static const v8::CFunction kFastStr = v8::CFunction::Make(FastHashStr);
#endif
    static const v8::CFunction kFastIntoBin = v8::CFunction::Make(FastHashIntoBin);
    static const v8::CFunction kFastIntoStr = v8::CFunction::Make(FastHashIntoStr);
    static const v8::CFunction kFastPoolBin = v8::CFunction::Make(FastHashToPoolBin);
    static const v8::CFunction kFastPoolStr = v8::CFunction::Make(FastHashToPoolStr);

    v8::Local<v8::Object> obj = v8::Object::New(isolate);
    auto set = [&](const char* key, v8::Local<v8::Value> val) {
      obj->Set(context, MakeUtf8String(isolate, key), val).Check();
    };

    set("hashBin", MakeFastFunction(isolate, context, SlowHashBin, &kFastBin, data_val, 1));
#if ADDON_V8_FAST_V13
    if constexpr (M == ADDON_MODE_DEFAULT && !Traits::kIs128) {
      static const v8::CFunction kFastView = []() {
        if constexpr (Traits::kNeedsBigIntRet) {
          return v8::CFunction::Make(
              FastHashView, v8::CFunctionInfo::Int64Representation::kBigInt);
        } else {
          return v8::CFunction::Make(FastHashView);
        }
      }();
      set("hashView",
          MakeFastFunction(isolate, context, SlowHashBin, &kFastView, data_val, 1));
    }
#endif
    set("hashStr", MakeFastFunction(isolate, context, SlowHashStr, &kFastStr, data_val, 1));
    set("hashHex", MakeFastFunction(isolate, context, SlowHashHex, nullptr, data_val, 1));
    set("hashIntoBin",
        MakeFastFunction(isolate, context, SlowHashIntoBin, &kFastIntoBin, data_val, 3));
    set("hashIntoStr",
        MakeFastFunction(isolate, context, SlowHashIntoStr, &kFastIntoStr, data_val, 3));
    set("hashToPoolBin",
        MakeFastFunction(isolate, context, SlowHashToPoolBin, &kFastPoolBin, data_val, 2));
    set("hashToPoolStr",
        MakeFastFunction(isolate, context, SlowHashToPoolStr, &kFastPoolStr, data_val, 2));

    if constexpr (M == ADDON_MODE_DEFAULT) {
      set("createHasher",
          MakeFastFunction(isolate, context, CreateHasherDefault, nullptr, data_val, 1));
    } else {
      set("createHasher",
          MakeFastFunction(isolate, context, CreateHasherBound, nullptr, data_val, 0));
    }

    return obj;
  }
};

static bool ExtractSeed64Arg(
    v8::Isolate* isolate, v8::Local<v8::Value> val, uint64_t* out_seed) {
  if (val->IsBigInt()) {
    bool lossless = false;
    uint64_t v = val.As<v8::BigInt>()->Uint64Value(&lossless);
    if (!lossless) {
      ThrowRangeError(isolate, "Seed must be a 64-bit unsigned integer (0..2^64-1)");
      return false;
    }
    *out_seed = v;
    return true;
  }
  if (val->IsNumber()) {
    double d = val.As<v8::Number>()->Value();
    if (!std::isfinite(d) || d < 0.0 || d > 9007199254740991.0 || std::floor(d) != d) {
      ThrowRangeError(isolate, "Seed number must be a non-negative safe integer");
      return false;
    }
    *out_seed = static_cast<uint64_t>(d);
    return true;
  }
  ThrowTypeError(isolate, "Seed must be a non-negative safe integer or BigInt");
  return false;
}

static bool ExtractSeed32Arg(
    v8::Isolate* isolate, v8::Local<v8::Value> val, uint32_t* out_seed) {
  if (!val->IsNumber()) {
    ThrowTypeError(isolate, "XXH32 seed must be a 32-bit unsigned integer");
    return false;
  }
  double d = val.As<v8::Number>()->Value();
  if (!std::isfinite(d) || d < 0.0 || d > 4294967295.0 || std::floor(d) != d) {
    ThrowRangeError(isolate, "XXH32 seed must be an integer in [0, 0xFFFFFFFF]");
    return false;
  }
  *out_seed = static_cast<uint32_t>(d);
  return true;
}

}  // namespace

v8::Local<v8::Object> CreateAlgoBundle(
    v8::Isolate* isolate,
    v8::Local<v8::Context> context,
    EnvState* /*env*/,
    AddonAlgo algo,
    AddonMode mode,
    v8::Local<v8::Value> data_val) {
  switch (algo) {
    case ADDON_ALGO_XXH32:
      if (mode == ADDON_MODE_DEFAULT) {
        return OneshotOps<ADDON_ALGO_XXH32, ADDON_MODE_DEFAULT>::BuildBundle(
            isolate, context, data_val);
      }
      return OneshotOps<ADDON_ALGO_XXH32, ADDON_MODE_SEED>::BuildBundle(
          isolate, context, data_val);
    case ADDON_ALGO_XXH64:
      if (mode == ADDON_MODE_DEFAULT) {
        return OneshotOps<ADDON_ALGO_XXH64, ADDON_MODE_DEFAULT>::BuildBundle(
            isolate, context, data_val);
      }
      return OneshotOps<ADDON_ALGO_XXH64, ADDON_MODE_SEED>::BuildBundle(
          isolate, context, data_val);
    case ADDON_ALGO_XXH3:
      switch (mode) {
        case ADDON_MODE_DEFAULT:
          return OneshotOps<ADDON_ALGO_XXH3, ADDON_MODE_DEFAULT>::BuildBundle(
              isolate, context, data_val);
        case ADDON_MODE_SEED:
          return OneshotOps<ADDON_ALGO_XXH3, ADDON_MODE_SEED>::BuildBundle(
              isolate, context, data_val);
        case ADDON_MODE_SECRET:
          return OneshotOps<ADDON_ALGO_XXH3, ADDON_MODE_SECRET>::BuildBundle(
              isolate, context, data_val);
        case ADDON_MODE_SECRET_AND_SEED:
          return OneshotOps<ADDON_ALGO_XXH3, ADDON_MODE_SECRET_AND_SEED>::BuildBundle(
              isolate, context, data_val);
      }
      break;
    case ADDON_ALGO_XXH128:
      switch (mode) {
        case ADDON_MODE_DEFAULT:
          return OneshotOps<ADDON_ALGO_XXH128, ADDON_MODE_DEFAULT>::BuildBundle(
              isolate, context, data_val);
        case ADDON_MODE_SEED:
          return OneshotOps<ADDON_ALGO_XXH128, ADDON_MODE_SEED>::BuildBundle(
              isolate, context, data_val);
        case ADDON_MODE_SECRET:
          return OneshotOps<ADDON_ALGO_XXH128, ADDON_MODE_SECRET>::BuildBundle(
              isolate, context, data_val);
        case ADDON_MODE_SECRET_AND_SEED:
          return OneshotOps<ADDON_ALGO_XXH128, ADDON_MODE_SECRET_AND_SEED>::BuildBundle(
              isolate, context, data_val);
      }
      break;
  }
  return v8::Object::New(isolate);
}

void BindSeed(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  v8::Local<v8::Context> context = isolate->GetCurrentContext();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());

  if (info.Length() < 2 || !info[0]->IsInt32()) {
    ThrowTypeError(isolate, "bindSeed requires (algo, seed)");
    return;
  }
  int algo_i = info[0].As<v8::Int32>()->Value();
  if (algo_i < ADDON_ALGO_XXH32 || algo_i > ADDON_ALGO_XXH128) {
    ThrowRangeError(isolate, "Invalid algorithm identifier");
    return;
  }
  auto algo = static_cast<AddonAlgo>(algo_i);
  uint32_t seed32 = 0;
  uint64_t seed64 = 0;
  if (algo == ADDON_ALGO_XXH32) {
    if (!ExtractSeed32Arg(isolate, info[1], &seed32)) return;
  } else {
    if (!ExtractSeed64Arg(isolate, info[1], &seed64)) return;
  }

  BoundContext* ctx = addon_bound_context_create(
      static_cast<uint8_t>(algo), ADDON_MODE_SEED, seed32, seed64, nullptr, 0);
  if (ADDON_UNLIKELY(ctx == nullptr)) {
    ThrowRangeError(isolate, "Out of memory allocating bound seed context");
    return;
  }
  env->TrackBoundContext(ctx);
  v8::Local<v8::External> ctx_ext = env->WrapBoundContext(ctx);
  info.GetReturnValue().Set(
      CreateAlgoBundle(isolate, context, env, algo, ADDON_MODE_SEED, ctx_ext));
}

void BindSecret(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  v8::Local<v8::Context> context = isolate->GetCurrentContext();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());

  if (info.Length() < 2 || !info[0]->IsInt32()) {
    ThrowTypeError(isolate, "bindSecret requires (algo, secret)");
    return;
  }
  int algo_i = info[0].As<v8::Int32>()->Value();
  if (algo_i != ADDON_ALGO_XXH3 && algo_i != ADDON_ALGO_XXH128) {
    ThrowRangeError(isolate, "withSecret is only supported for XXH3 and XXH128");
    return;
  }
  const uint8_t* secret_ptr = nullptr;
  size_t secret_len = 0;
  if (!ExtractBinaryReadOnly(
          isolate,
          info[1],
          env->view_scratch,
          &secret_ptr,
          &secret_len,
          "Secret must be a Buffer, TypedArray, DataView, ArrayBuffer, or SharedArrayBuffer")) {
    return;
  }
  if (secret_len < XXH3_SECRET_SIZE_MIN) {
    ThrowRangeError(isolate, "Secret must be at least 136 bytes");
    return;
  }

  auto algo = static_cast<AddonAlgo>(algo_i);
  BoundContext* ctx = addon_bound_context_create(
      static_cast<uint8_t>(algo), ADDON_MODE_SECRET, 0, 0, secret_ptr, secret_len);
  if (ADDON_UNLIKELY(ctx == nullptr)) {
    ThrowRangeError(isolate, "Out of memory allocating bound secret context");
    return;
  }
  env->TrackBoundContext(ctx);
  v8::Local<v8::External> ctx_ext = env->WrapBoundContext(ctx);
  info.GetReturnValue().Set(
      CreateAlgoBundle(isolate, context, env, algo, ADDON_MODE_SECRET, ctx_ext));
}

void BindSecretAndSeed(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  v8::Local<v8::Context> context = isolate->GetCurrentContext();
  auto* env = static_cast<EnvState*>(v8::External::Cast(*info.Data())->Value());

  if (info.Length() < 3 || !info[0]->IsInt32()) {
    ThrowTypeError(isolate, "bindSecretAndSeed requires (algo, secret, seed)");
    return;
  }
  int algo_i = info[0].As<v8::Int32>()->Value();
  if (algo_i != ADDON_ALGO_XXH3 && algo_i != ADDON_ALGO_XXH128) {
    ThrowRangeError(isolate, "withSecretAndSeed is only supported for XXH3 and XXH128");
    return;
  }
  const uint8_t* secret_ptr = nullptr;
  size_t secret_len = 0;
  if (!ExtractBinaryReadOnly(
          isolate,
          info[1],
          env->view_scratch,
          &secret_ptr,
          &secret_len,
          "Secret must be a Buffer, TypedArray, DataView, ArrayBuffer, or SharedArrayBuffer")) {
    return;
  }
  if (secret_len < XXH3_SECRET_SIZE_MIN) {
    ThrowRangeError(isolate, "Secret must be at least 136 bytes");
    return;
  }
  uint64_t seed64 = 0;
  if (!ExtractSeed64Arg(isolate, info[2], &seed64)) return;

  auto algo = static_cast<AddonAlgo>(algo_i);
  BoundContext* ctx = addon_bound_context_create(
      static_cast<uint8_t>(algo),
      ADDON_MODE_SECRET_AND_SEED,
      0,
      seed64,
      secret_ptr,
      secret_len);
  if (ADDON_UNLIKELY(ctx == nullptr)) {
    ThrowRangeError(isolate, "Out of memory allocating bound secret+seed context");
    return;
  }
  env->TrackBoundContext(ctx);
  v8::Local<v8::External> ctx_ext = env->WrapBoundContext(ctx);
  info.GetReturnValue().Set(
      CreateAlgoBundle(isolate, context, env, algo, ADDON_MODE_SECRET_AND_SEED, ctx_ext));
}

}  // namespace xxhash_v8
