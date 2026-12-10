#ifndef ADDON_INPUT_H_
#define ADDON_INPUT_H_

#include "xxh_core.h"

/*
 * Fast-path binary input extraction:
 *   1. Single-call napi_get_buffer_info (Buffer / TypedArray / DataView on Node)
 *   2. Slow-path fallback for TypedArray, DataView, ArrayBuffer
 * (SharedArrayBuffer is normalized to a Uint8Array in JS before entering native code.)
 * Guarantees *out_ptr != NULL even when *out_len == 0.
 */
bool addon_extract_binary_slow(napi_env env, napi_value val,
                               const uint8_t **out_ptr, size_t *out_len);

static inline bool addon_extract_binary(napi_env env, napi_value val,
                                        const uint8_t **out_ptr, size_t *out_len) {
  bool is_buf = false;
  if (ADDON_LIKELY(napi_is_buffer(env, val, &is_buf) == napi_ok && is_buf)) {
    void *raw = NULL;
    size_t len = 0;
    if (ADDON_LIKELY(napi_get_buffer_info(env, val, &raw, &len) == napi_ok)) {
      if (len == 0u) {
        *out_ptr = (const uint8_t *)"";
        *out_len = 0u;
        return true;
      }
      if (ADDON_LIKELY(raw != NULL)) {
        *out_ptr = (const uint8_t *)raw;
        *out_len = len;
        return true;
      }
      napi_throw_type_error(env, NULL, "Input buffer has null backing store");
      return false;
    }
  }
  return addon_extract_binary_slow(env, val, out_ptr, out_len);
}

/* Extracts a secret (binary input with length >= XXH3_SECRET_SIZE_MIN). */
bool addon_extract_secret(napi_env env, napi_value val,
                          const uint8_t **out_ptr, size_t *out_len);

/* Extracts internal fixed-offset-0 output Buffer of at least `width` bytes. */
static inline bool addon_extract_out_buf(napi_env env, napi_value out_val,
                                         size_t width, uint8_t **out_ptr) {
  bool is_buf = false;
  void *raw = NULL;
  size_t byte_len = 0;
  if (ADDON_LIKELY(napi_is_buffer(env, out_val, &is_buf) == napi_ok && is_buf &&
                   napi_get_buffer_info(env, out_val, &raw, &byte_len) == napi_ok &&
                   raw != NULL && byte_len >= width)) {
    *out_ptr = (uint8_t *)raw;
    return true;
  }
  napi_throw_type_error(env, NULL, "Internal output buffer is invalid or too small");
  return false;
}

/* Extracts a long JS string directly into a newly malloc'd UTF-8 buffer (caller frees). */
bool addon_extract_long_string(napi_env env, napi_value str_val,
                               uint8_t **out_heap, size_t *out_len);

/* Validates and returns pointer to prefix `[0, byte_len)` of a JS scratch Buffer. */
static inline bool addon_extract_slice(napi_env env, napi_value buf_val,
                                       napi_value len_val,
                                       const uint8_t **out_ptr, size_t *out_len) {
  bool is_buf = false;
  void *raw = NULL;
  size_t cap = 0;
  uint32_t byte_len = 0;

  if (ADDON_UNLIKELY(napi_is_buffer(env, buf_val, &is_buf) != napi_ok || !is_buf ||
                     napi_get_buffer_info(env, buf_val, &raw, &cap) != napi_ok ||
                     napi_get_value_uint32(env, len_val, &byte_len) != napi_ok)) {
    napi_throw_type_error(env, NULL, "Invalid scratch buffer or byte length");
    return false;
  }
  if (ADDON_UNLIKELY((size_t)byte_len > cap)) {
    napi_throw_range_error(env, NULL, "Scratch byte length out of bounds");
    return false;
  }
  if (byte_len == 0u) {
    *out_ptr = (const uint8_t *)"";
    *out_len = 0u;
    return true;
  }
  if (ADDON_UNLIKELY(raw == NULL)) {
    napi_throw_type_error(env, NULL, "Scratch buffer has null backing store");
    return false;
  }
  *out_ptr = (const uint8_t *)raw;
  *out_len = (size_t)byte_len;
  return true;
}

/* Extracts a validated private ArrayBuffer backing a streaming state struct. */
static inline bool addon_extract_state_ab(napi_env env, napi_value val,
                                          size_t min_size, void **out_ptr) {
  bool is_ab = false;
  void *raw = NULL;
  size_t len = 0;
  if (ADDON_UNLIKELY(napi_is_arraybuffer(env, val, &is_ab) != napi_ok || !is_ab ||
                     napi_get_arraybuffer_info(env, val, &raw, &len) != napi_ok ||
                     raw == NULL || len < min_size)) {
    napi_throw_type_error(env, NULL, "Invalid internal hasher state");
    return false;
  }
  *out_ptr = raw;
  return true;
}

/* Extracts validated u32 / u64 seeds from JS number / bigint. */
static inline bool addon_extract_u32_seed(napi_env env, napi_value val, uint32_t *out_seed) {
  napi_status st = napi_get_value_uint32(env, val, out_seed);
  if (ADDON_UNLIKELY(st != napi_ok)) {
    napi_throw_type_error(env, NULL, "Seed must be a 32-bit unsigned integer");
    return false;
  }
  return true;
}

static inline bool addon_extract_u64_seed(napi_env env, napi_value val, uint64_t *out_seed) {
  bool lossless = false;
  napi_status st = napi_get_value_bigint_uint64(env, val, out_seed, &lossless);
  if (ADDON_UNLIKELY(st != napi_ok)) {
    napi_throw_type_error(env, NULL, "Seed must be a 64-bit unsigned BigInt");
    return false;
  }
  return true;
}

/* Export registration from src/algo_ops.c */
bool addon_register_algo_ops(napi_env env, napi_value exports);

#endif /* ADDON_INPUT_H_ */
