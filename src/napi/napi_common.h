#ifndef XXHASH_ADDON_NAPI_COMMON_H
#define XXHASH_ADDON_NAPI_COMMON_H

#include <node_api.h>
#include <stddef.h>
#include <stdint.h>

#include "common/xxh_common.h"

typedef struct NapiEnvState {
  uint8_t *bytes_pool_ptr;
  size_t bytes_pool_cap;
  napi_ref bytes_pool_ref;

  uint8_t *str_scratch_ptr;
  size_t str_scratch_cap;
  napi_ref str_scratch_ref;

  napi_ref sab_byte_length_getter;
  napi_ref uint8_array_ctor;

  BoundContext *ctx_head;
  HasherImpl *hasher_head;
  int cleaning_up;
} NapiEnvState;

/* Env tracking helpers (implemented in napi_input.c) */
void napi_env_track_ctx(NapiEnvState *st, BoundContext *ctx);
void napi_env_release_ctx(NapiEnvState *st, BoundContext *ctx);
void napi_env_track_hasher(NapiEnvState *st, HasherImpl *h);
void napi_env_destroy_hasher(NapiEnvState *st, HasherImpl *h);
void napi_env_cleanup(napi_env env, void *data, void *hint);

/* Binary / output / seed extraction (implemented in napi_input.c) */
int napi_extract_binary_slow(
    napi_env env,
    napi_value val,
    const uint8_t **out_data,
    size_t *out_len,
    const char *err_msg);

int napi_check_view_not_detached(napi_env env, napi_value val);

XXH_FORCE_INLINE int napi_extract_binary(
    napi_env env,
    napi_value val,
    const uint8_t **out_data,
    size_t *out_len,
    const char *err_msg) {
  void *raw = NULL;
  size_t blen = 0;
  if (ADDON_LIKELY(napi_get_buffer_info(env, val, &raw, &blen) == napi_ok)) {
    if (ADDON_LIKELY(blen > 0u)) {
      *out_data = (const uint8_t *)raw;
      *out_len = blen;
      return 1;
    }
    if (ADDON_UNLIKELY(!napi_check_view_not_detached(env, val))) {
      return 0;
    }
    *out_data = (const uint8_t *)"";
    *out_len = 0u;
    return 1;
  }
  return napi_extract_binary_slow(env, val, out_data, out_len, err_msg);
}

int napi_extract_writable_u8(
    napi_env env,
    napi_value out_val,
    napi_value offset_val,
    size_t required_bytes,
    uint8_t **out_ptr);

int napi_extract_seed32(napi_env env, napi_value val, uint32_t *out_seed);
int napi_extract_seed64(napi_env env, napi_value val, uint64_t *out_seed);

/* Allocates a temporary heap buffer for long UTF-8 strings; caller frees *out_heap */
int napi_extract_long_string(
    napi_env env, napi_value val, uint8_t **out_heap, size_t *out_len);

#endif /* XXHASH_ADDON_NAPI_COMMON_H */
