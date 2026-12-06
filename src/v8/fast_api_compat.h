#ifndef XXHASH_ADDON_V8_FAST_API_COMPAT_H
#define XXHASH_ADDON_V8_FAST_API_COMPAT_H

#include <v8-fast-api-calls.h>
#include <v8-version.h>
#include <v8.h>

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <type_traits>

#include "v8/env_state.h"

namespace xxhash_v8 {

/* V8 13+ (Node 24+) removed FastApiTypedArray and FastApiCallbackOptions::fallback,
 * replacing them with direct v8::Local<v8::Value> args and direct exception throwing,
 * and added Int64Representation::kBigInt for 64-bit Fast API returns.
 * On V8 11/12 (Node 20/22), 64-bit Fast API returns are unsupported (V8 11) or
 * truncate to IEEE Number (V8 12), so we return void and store u64 into env->xxh128_out[0]. */
#if V8_MAJOR_VERSION >= 13
#define ADDON_V8_FAST_V13 1
#define ADDON_V8_U64_VIA_OUT 0
#else
#define ADDON_V8_FAST_V13 0
#define ADDON_V8_U64_VIA_OUT 1
#endif

/* SFINAE helpers for smooth V8 11 / 12 / 13 compatibility */
template <typename T, typename = void>
struct HasDataV2 : std::false_type {};
template <typename T>
struct HasDataV2<T, std::void_t<decltype(std::declval<const T&>().DataV2())>>
    : std::true_type {};

template <typename T, typename = void>
struct HasGetContents : std::false_type {};
template <typename T>
struct HasGetContents<
    T,
    std::void_t<decltype(std::declval<T*>()->GetContents(
        std::declval<v8::MemorySpan<uint8_t>>()))>> : std::true_type {};

template <typename Opts>
XXH_FORCE_INLINE void* FastOptionsExternalPtr(const Opts& options) {
  if constexpr (HasDataV2<Opts>::value) {
    return UnwrapExternalPtr(*options.DataV2());
  } else {
    return UnwrapExternalPtr(*options.data);
  }
}

XXH_FORCE_INLINE v8::Local<v8::String> MakeUtf8String(
    v8::Isolate* isolate, const char* str) {
  return v8::String::NewFromUtf8(isolate, str, v8::NewStringType::kNormal)
      .ToLocalChecked();
}

static ADDON_NOINLINE void ThrowTypeError(v8::Isolate* isolate, const char* msg) {
  v8::HandleScope scope(isolate);
  isolate->ThrowException(v8::Exception::TypeError(MakeUtf8String(isolate, msg)));
}

static ADDON_NOINLINE void ThrowRangeError(v8::Isolate* isolate, const char* msg) {
  v8::HandleScope scope(isolate);
  isolate->ThrowException(v8::Exception::RangeError(MakeUtf8String(isolate, msg)));
}

/* =========================================================================
 * Binary input extraction (read-only)
 * Supports Buffer, all TypedArrays (incl. Float16Array), DataView,
 * ArrayBuffer, SharedArrayBuffer. Throws TypeError on detached / invalid.
 * Zero HandleScope on the non-empty ArrayBufferView fast path!
 * ========================================================================= */
template <typename ViewT>
XXH_FORCE_INLINE bool ExtractViewReadOnlyImpl(
    v8::Isolate* isolate,
    ViewT* view,
    uint8_t* scratch64,
    const uint8_t** out_data,
    size_t* out_len) {
  if constexpr (HasGetContents<ViewT>::value) {
    v8::MemorySpan<uint8_t> span =
        view->GetContents(v8::MemorySpan<uint8_t>(scratch64, 64u));
    if (ADDON_UNLIKELY(span.size() == 0u)) {
      if (view->HasBuffer()) {
        v8::HandleScope scope(isolate);
        if (view->Buffer()->WasDetached()) {
          ThrowTypeError(isolate, "Cannot use a detached ArrayBuffer");
          return false;
        }
      }
      *out_data = nullptr;
      *out_len = 0u;
      return true;
    }
    *out_data = span.data();
    *out_len = span.size();
    return true;
  } else {
    size_t blen = view->ByteLength();
    if (!view->HasBuffer()) {
      if (blen <= 64u) {
        if (blen > 0u) view->CopyContents(scratch64, blen);
        *out_data = scratch64;
        *out_len = blen;
        return true;
      }
    }
    v8::HandleScope scope(isolate);
    v8::Local<v8::ArrayBuffer> ab = view->Buffer();
    if (ADDON_UNLIKELY(ab->WasDetached())) {
      ThrowTypeError(isolate, "Cannot use a detached ArrayBuffer");
      return false;
    }
    *out_data = static_cast<const uint8_t*>(ab->Data()) + view->ByteOffset();
    *out_len = blen;
    return true;
  }
}

XXH_FORCE_INLINE bool ExtractBinaryReadOnly(
    v8::Isolate* isolate,
    v8::Local<v8::Value> val,
    uint8_t* scratch64,
    const uint8_t** out_data,
    size_t* out_len,
    const char* err_msg) {
  if (ADDON_LIKELY(val->IsArrayBufferView())) {
    return ExtractViewReadOnlyImpl(
        isolate, v8::ArrayBufferView::Cast(*val), scratch64, out_data, out_len);
  }

  if (val->IsArrayBuffer()) {
    v8::ArrayBuffer* ab = v8::ArrayBuffer::Cast(*val);
    if (ADDON_UNLIKELY(ab->WasDetached())) {
      ThrowTypeError(isolate, "Cannot use a detached ArrayBuffer");
      return false;
    }
    *out_data = static_cast<const uint8_t*>(ab->Data());
    *out_len = ab->ByteLength();
    return true;
  }

  if (val->IsSharedArrayBuffer()) {
    v8::SharedArrayBuffer* sab = v8::SharedArrayBuffer::Cast(*val);
    *out_data = static_cast<const uint8_t*>(sab->Data());
    *out_len = sab->ByteLength();
    return true;
  }

  ThrowTypeError(isolate, err_msg);
  return false;
}

/* =========================================================================
 * Writable Uint8Array output extraction & validation for hashInto/digestInto.
 * Validates type, detached state, and bounds BEFORE hashing!
 * ========================================================================= */
template <typename U8T>
XXH_FORCE_INLINE bool ExtractWritableU8BaseImpl(
    v8::Isolate* isolate,
    U8T* u8,
    uint8_t* scratch64,
    uint8_t** out_base,
    size_t* out_len) {
  if constexpr (HasGetContents<U8T>::value) {
    v8::MemorySpan<uint8_t> span =
        u8->GetContents(v8::MemorySpan<uint8_t>(scratch64, 64u));
    size_t blen = span.size();
    if (ADDON_UNLIKELY(blen == 0u)) {
      if (u8->HasBuffer()) {
        v8::HandleScope scope(isolate);
        if (u8->Buffer()->WasDetached()) {
          ThrowTypeError(isolate, "Cannot write into a detached ArrayBuffer");
          return false;
        }
      }
      ThrowRangeError(isolate, "Output buffer is too small");
      return false;
    }
    if (ADDON_LIKELY(span.data() != scratch64)) {
      /* Guaranteed off-heap writable backing store, zero HandleScope needed! */
      *out_base = span.data();
      *out_len = blen;
      return true;
    }
    /* On-heap Uint8Array (<=64B): materialize backing store so writes persist! */
    v8::HandleScope scope(isolate);
    v8::Local<v8::ArrayBuffer> ab = u8->Buffer();
    if (ADDON_UNLIKELY(ab->WasDetached())) {
      ThrowTypeError(isolate, "Cannot write into a detached ArrayBuffer");
      return false;
    }
    *out_base = static_cast<uint8_t*>(ab->Data()) + u8->ByteOffset();
    *out_len = blen;
    return true;
  } else {
    v8::HandleScope scope(isolate);
    v8::Local<v8::ArrayBuffer> ab = u8->Buffer();
    if (ADDON_UNLIKELY(ab->WasDetached())) {
      ThrowTypeError(isolate, "Cannot write into a detached ArrayBuffer");
      return false;
    }
    *out_len = u8->ByteLength();
    *out_base = static_cast<uint8_t*>(ab->Data()) + u8->ByteOffset();
    return true;
  }
}

XXH_FORCE_INLINE bool ExtractWritableUint8Array(
    v8::Isolate* isolate,
    v8::Local<v8::Value> out_val,
    double offset_d,
    size_t required_bytes,
    uint8_t* scratch64,
    uint8_t** out_ptr) {
  if (ADDON_UNLIKELY(!out_val->IsUint8Array())) {
    ThrowTypeError(isolate, "out must be a Uint8Array or Buffer");
    return false;
  }
  uint8_t* base = nullptr;
  size_t blen = 0;
  if (ADDON_UNLIKELY(!ExtractWritableU8BaseImpl(
          isolate, v8::Uint8Array::Cast(*out_val), scratch64, &base, &blen))) {
    return false;
  }

  if (ADDON_UNLIKELY(!(offset_d >= 0.0 && offset_d <= static_cast<double>(blen)))) {
    ThrowRangeError(isolate, "Output buffer is too small for digest at given offset");
    return false;
  }
  size_t offset = static_cast<size_t>(offset_d);
  if (ADDON_UNLIKELY(blen - offset < required_bytes)) {
    ThrowRangeError(isolate, "Output buffer is too small for digest at given offset");
    return false;
  }

  *out_ptr = base + offset;
  return true;
}

/* =========================================================================
 * Slow-path V8 String -> UTF-8 helper (ConsString, SlicedString, UTF-16).
 * Uses stack buffer for small strings (isolated in noinline helper),
 * growable env->utf8_scratch for medium strings, and heap malloc for huge strings.
 * ========================================================================= */
XXH_FORCE_INLINE size_t V8StringUtf8Length(v8::Isolate* isolate, const v8::String* str) {
#if V8_MAJOR_VERSION >= 13
  return str->Utf8LengthV2(isolate);
#else
  return static_cast<size_t>(str->Utf8Length(isolate));
#endif
}

XXH_FORCE_INLINE size_t V8StringWriteUtf8(
    v8::Isolate* isolate, const v8::String* str, char* dst, size_t cap) {
#if V8_MAJOR_VERSION >= 13
  return str->WriteUtf8V2(
      isolate, dst, cap, v8::String::WriteFlags::kReplaceInvalidUtf8);
#else
  int written = str->WriteUtf8(
      isolate,
      dst,
      static_cast<int>(cap),
      nullptr,
      v8::String::NO_NULL_TERMINATION | v8::String::REPLACE_INVALID_UTF8);
  return written > 0 ? static_cast<size_t>(written) : 0u;
#endif
}

XXH_FORCE_INLINE void V8StringWriteOneByte(
    v8::Isolate* isolate, const v8::String* str, uint8_t* dst, int len) {
#if V8_MAJOR_VERSION >= 13
  str->WriteOneByteV2(isolate, 0u, static_cast<uint32_t>(len), dst);
#else
  str->WriteOneByte(isolate, dst, 0, len, v8::String::NO_NULL_TERMINATION);
#endif
}

XXH_FORCE_INLINE void V8StringWriteTwoByte(
    v8::Isolate* isolate, const v8::String* str, uint16_t* dst, int len) {
#if V8_MAJOR_VERSION >= 13
  str->WriteV2(isolate, 0u, static_cast<uint32_t>(len), dst);
#else
  str->Write(isolate, dst, 0, len, v8::String::NO_NULL_TERMINATION);
#endif
}

template <typename Fn>
static ADDON_NOINLINE auto WithSlowV8StringUtf8(
    v8::Isolate* isolate,
    EnvState* env,
    v8::Local<v8::String> str,
    Fn&& fn,
    bool* out_failed = nullptr) {
  if (out_failed != nullptr) *out_failed = false;
  const int utf16_len = str->Length();
  if (ADDON_UNLIKELY(utf16_len == 0)) {
    const uint8_t empty = 0;
    return fn(&empty, static_cast<size_t>(0u));
  }

  /* Fast 1-byte path (ASCII / Latin1 ConsString, SlicedString, cold flat strings, hashHex):
   * WriteOneByteV2 copies via memcpy (~20+ GB/s vs ~1 GB/s for WriteUtf8V2),
   * then NEON/SSE2 addon_is_ascii verifies pure ASCII with zero UTF-8 transcoding. */
  if (ADDON_LIKELY(str->IsOneByte())) {
    const size_t n = static_cast<size_t>(utf16_len);
    if (n <= 1024u) {
      uint8_t stack_buf[1024];
      V8StringWriteOneByte(isolate, *str, stack_buf, utf16_len);
      if (ADDON_LIKELY(addon_is_ascii(stack_buf, n))) {
        return fn(stack_buf, n);
      }
      uint8_t utf8_buf[2048];
      size_t ulen = addon_latin1_to_utf8(stack_buf, n, utf8_buf);
      return fn(utf8_buf, ulen);
    }
    if (n <= kUtf8ScratchMax) {
      uint8_t* scratch = env->EnsureUtf8Scratch(n);
      if (ADDON_LIKELY(scratch != nullptr)) {
        V8StringWriteOneByte(isolate, *str, scratch, utf16_len);
        if (ADDON_LIKELY(addon_is_ascii(scratch, n))) {
          return fn(scratch, n);
        }
        /* Non-ASCII Latin1 > 1024B: transcode into temporary heap buffer */
        uint8_t* utf8_heap = static_cast<uint8_t*>(std::malloc(n * 2u));
        if (ADDON_LIKELY(utf8_heap != nullptr)) {
          size_t ulen = addon_latin1_to_utf8(scratch, n, utf8_heap);
          if constexpr (std::is_void_v<decltype(fn(utf8_heap, ulen))>) {
            fn(utf8_heap, ulen);
            std::free(utf8_heap);
            return;
          } else {
            auto res = fn(utf8_heap, ulen);
            std::free(utf8_heap);
            return res;
          }
        }
      }
    }
    uint8_t* heap_buf = static_cast<uint8_t*>(std::malloc(n));
    if (ADDON_LIKELY(heap_buf != nullptr)) {
      V8StringWriteOneByte(isolate, *str, heap_buf, utf16_len);
      if (ADDON_LIKELY(addon_is_ascii(heap_buf, n))) {
        if constexpr (std::is_void_v<decltype(fn(heap_buf, n))>) {
          fn(heap_buf, n);
          std::free(heap_buf);
          return;
        } else {
          auto res = fn(heap_buf, n);
          std::free(heap_buf);
          return res;
        }
      }
      uint8_t* utf8_heap = static_cast<uint8_t*>(std::malloc(n * 2u));
      if (ADDON_LIKELY(utf8_heap != nullptr)) {
        size_t ulen = addon_latin1_to_utf8(heap_buf, n, utf8_heap);
        std::free(heap_buf);
        if constexpr (std::is_void_v<decltype(fn(utf8_heap, ulen))>) {
          fn(utf8_heap, ulen);
          std::free(utf8_heap);
          return;
        } else {
          auto res = fn(utf8_heap, ulen);
          std::free(utf8_heap);
          return res;
        }
      }
      std::free(heap_buf);
    }
  }

  /* Two-byte UTF-16 strings (or OOM fallback above):
   * Copy UTF-16 code units via WriteV2 (memcpy speed) and transcode with
   * SIMD addon_utf16_to_utf8, avoiding V8's slow scalar WriteUtf8V2 loop. */
  const size_t u16_len = static_cast<size_t>(utf16_len);
  if (u16_len <= 340u) {
    uint16_t u16_buf[340];
    uint8_t u8_buf[1024];
    V8StringWriteTwoByte(isolate, *str, u16_buf, utf16_len);
    size_t n = addon_utf16_to_utf8(u16_buf, u16_len, u8_buf);
    return fn(u8_buf, n);
  }

  const size_t u16_bytes_aligned = (u16_len * 2u + 15u) & ~static_cast<size_t>(15u);
  const size_t scratch_needed = u16_bytes_aligned + u16_len * 3u;
  if (scratch_needed <= kUtf8ScratchMax) {
    uint8_t* scratch = env->EnsureUtf8Scratch(scratch_needed);
    if (ADDON_LIKELY(scratch != nullptr)) {
      auto* u16_buf = reinterpret_cast<uint16_t*>(scratch);
      uint8_t* u8_buf = scratch + u16_bytes_aligned;
      V8StringWriteTwoByte(isolate, *str, u16_buf, utf16_len);
      size_t n = addon_utf16_to_utf8(u16_buf, u16_len, u8_buf);
      return fn(u8_buf, n);
    }
  }

  const size_t exact_len = V8StringUtf8Length(isolate, *str);
  if (exact_len <= kUtf8ScratchMax) {
    uint8_t* scratch = env->EnsureUtf8Scratch(exact_len);
    if (ADDON_LIKELY(scratch != nullptr)) {
      size_t n = V8StringWriteUtf8(
          isolate, *str, reinterpret_cast<char*>(scratch), exact_len);
      return fn(scratch, n);
    }
  }

  uint8_t* heap_buf = static_cast<uint8_t*>(std::malloc(exact_len));
  if (ADDON_UNLIKELY(heap_buf == nullptr)) {
    ThrowRangeError(isolate, "Out of memory encoding UTF-8 string");
    if (out_failed != nullptr) *out_failed = true;
    if constexpr (std::is_void_v<decltype(fn(heap_buf, exact_len))>) {
      return;
    } else {
      return decltype(fn(heap_buf, exact_len)){};
    }
  }
  size_t n = V8StringWriteUtf8(
      isolate, *str, reinterpret_cast<char*>(heap_buf), exact_len);
  if constexpr (std::is_void_v<decltype(fn(heap_buf, n))>) {
    fn(heap_buf, n);
    std::free(heap_buf);
  } else {
    auto res = fn(heap_buf, n);
    std::free(heap_buf);
    return res;
  }
}

/* Cold non-ASCII Latin1 encoder for FastOneByteString (ZERO V8 calls, ZERO GC!) */
template <typename Fn>
static ADDON_NOINLINE auto WithFastLatin1Utf8(
    EnvState* env,
    const uint8_t* src,
    size_t len,
    Fn&& fn) {
  const size_t max_bytes = len * 2u;
  if (max_bytes <= 256u) {
    uint8_t stack_buf[256];
    size_t n = addon_latin1_to_utf8(src, len, stack_buf);
    return fn(stack_buf, n);
  }
  if (max_bytes <= kUtf8ScratchMax) {
    uint8_t* scratch = env->EnsureUtf8Scratch(max_bytes);
    if (ADDON_LIKELY(scratch != nullptr)) {
      size_t n = addon_latin1_to_utf8(src, len, scratch);
      return fn(scratch, n);
    }
  }
  uint8_t* heap_buf = static_cast<uint8_t*>(std::malloc(max_bytes));
  if (ADDON_UNLIKELY(heap_buf == nullptr)) {
    if constexpr (std::is_void_v<decltype(fn(heap_buf, max_bytes))>) {
      return;
    } else {
      return decltype(fn(heap_buf, max_bytes)){};
    }
  }
  size_t n = addon_latin1_to_utf8(src, len, heap_buf);
  if constexpr (std::is_void_v<decltype(fn(heap_buf, n))>) {
    fn(heap_buf, n);
    std::free(heap_buf);
  } else {
    auto res = fn(heap_buf, n);
    std::free(heap_buf);
    return res;
  }
}

/* Helper to register a FunctionTemplate with an optional v8::CFunction */
static inline v8::Local<v8::Function> MakeFastFunction(
    v8::Isolate* isolate,
    v8::Local<v8::Context> context,
    v8::FunctionCallback slow_cb,
    const v8::CFunction* fast_cf,
    v8::Local<v8::Value> data_val,
    int length) {
  v8::Local<v8::FunctionTemplate> tmpl = v8::FunctionTemplate::New(
      isolate,
      slow_cb,
      data_val,
      v8::Local<v8::Signature>(),
      length,
      v8::ConstructorBehavior::kThrow,
      v8::SideEffectType::kHasSideEffect,
      fast_cf);
  return tmpl->GetFunction(context).ToLocalChecked();
}

}  // namespace xxhash_v8

#endif /* XXHASH_ADDON_V8_FAST_API_COMPAT_H */
