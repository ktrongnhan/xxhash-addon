#ifndef ADDON_INPUT_H_
#define ADDON_INPUT_H_

#include "xxh_core.h"

typedef struct {
  napi_ref str_scratch_ref;
  const uint8_t *str_scratch_ptr;
  size_t str_scratch_cap;
  napi_ref sab_ctor_ref;
  napi_ref u8_ctor_ref;
  bool sab_checked;
} NapiEnvState;

NapiEnvState *addon_env_state_init(napi_env env);
NapiEnvState *addon_env_state_get(napi_env env);

/* Sets the module-private scratch Buffer used for medium UTF-8 strings. */
napi_value addon_set_str_scratch(napi_env env, napi_callback_info info);

/*
 * Fast-path binary input extraction:
 *   1. Single-call napi_get_buffer_info (Buffer / TypedArray / DataView on Node)
 *   2. Slow-path fallback for TypedArray, DataView, ArrayBuffer, SharedArrayBuffer
 * Guarantees *out_ptr != NULL even when *out_len == 0.
 */
bool addon_extract_binary_slow(napi_env env, napi_value val,
                               const uint8_t **out_ptr, size_t *out_len);

static inline bool addon_extract_binary(napi_env env, napi_value val,
                                        const uint8_t **out_ptr, size_t *out_len) {
  void *raw = NULL;
  size_t len = 0;
  napi_status st = napi_get_buffer_info(env, val, &raw, &len);
  if (ADDON_LIKELY(st == napi_ok)) {
    *out_ptr = (len == 0u || raw == NULL) ? (const uint8_t *)"" : (const uint8_t *)raw;
    *out_len = len;
    return true;
  }
  return addon_extract_binary_slow(env, val, out_ptr, out_len);
}

/* Extracts a secret (binary input with length >= XXH3_SECRET_SIZE_MIN). */
bool addon_extract_secret(napi_env env, napi_value val,
                          const uint8_t **out_ptr, size_t *out_len);

/* Extracts writable Uint8Array / Buffer slice of at least `width` bytes at `offset`. */
bool addon_extract_writable_u8(napi_env env, napi_value out_val,
                               napi_value offset_val, bool has_offset,
                               size_t width, uint8_t **out_ptr);

/* Extracts a long JS string directly into a newly malloc'd UTF-8 buffer (caller frees). */
bool addon_extract_long_string(napi_env env, napi_value str_val,
                               uint8_t **out_heap, size_t *out_len);

/* Validates and returns pointer to module-private scratch prefix of length `byte_len`. */
bool addon_extract_scratch(napi_env env, napi_value len_val,
                           const uint8_t **out_ptr, size_t *out_len);

/* Extracts a validated private ArrayBuffer backing a streaming state struct. */
static inline bool addon_extract_state_ab(napi_env env, napi_value val,
                                          size_t min_size, void **out_ptr) {
  void *raw = NULL;
  size_t len = 0;
  napi_status st = napi_get_arraybuffer_info(env, val, &raw, &len);
  if (ADDON_UNLIKELY(st != napi_ok || raw == NULL || len < min_size)) {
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
