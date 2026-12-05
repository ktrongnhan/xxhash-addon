#include "napi/napi_common.h"

#include <stdlib.h>

static const char *const kInputTypeErr =
    "Input must be a Buffer, TypedArray, DataView, ArrayBuffer, SharedArrayBuffer, or string";
static const char *const kSecretTypeErr =
    "Secret must be a Buffer, TypedArray, DataView, ArrayBuffer, or SharedArrayBuffer";
static const char *const kInvalidHasherErr = "Invalid Hasher state";

/* =========================================================================
 * N-API return helpers per algorithm width
 * ========================================================================= */
XXH_FORCE_INLINE napi_value napi_ret_u32(napi_env env, XXH32_hash_t h) {
  napi_value out = NULL;
  napi_create_uint32(env, h, &out);
  return out;
}

XXH_FORCE_INLINE napi_value napi_ret_u64(napi_env env, XXH64_hash_t h) {
  napi_value out = NULL;
  napi_create_bigint_uint64(env, h, &out);
  return out;
}

XXH_FORCE_INLINE napi_value napi_ret_u128(napi_env env, XXH128_hash_t h) {
  uint64_t words[2];
  napi_value out = NULL;
  words[0] = h.low64;
  words[1] = h.high64;
  napi_create_bigint_words(env, 0, 2, words, &out);
  return out;
}

XXH_FORCE_INLINE napi_value napi_ret_hex32(napi_env env, XXH32_hash_t h) {
  char hex[8];
  napi_value out = NULL;
  addon_write_hex32(hex, h);
  napi_create_string_latin1(env, hex, 8u, &out);
  return out;
}

XXH_FORCE_INLINE napi_value napi_ret_hex64(napi_env env, XXH64_hash_t h) {
  char hex[16];
  napi_value out = NULL;
  addon_write_hex64(hex, h);
  napi_create_string_latin1(env, hex, 16u, &out);
  return out;
}

XXH_FORCE_INLINE napi_value napi_ret_hex128(napi_env env, XXH128_hash_t h) {
  char hex[32];
  napi_value out = NULL;
  addon_write_hex128(hex, h);
  napi_create_string_latin1(env, hex, 32u, &out);
  return out;
}

/* =========================================================================
 * Specialized one-shot hash adapters (zero runtime mode branching)
 * ========================================================================= */
XXH_FORCE_INLINE XXH32_hash_t calc_xxh32_def(const uint8_t *p, size_t n, const BoundContext *c) {
  (void)c;
  return XXH32(p, n, 0u);
}
XXH_FORCE_INLINE XXH32_hash_t calc_xxh32_seed(const uint8_t *p, size_t n, const BoundContext *c) {
  return XXH32(p, n, c->seed32);
}
XXH_FORCE_INLINE XXH64_hash_t calc_xxh64_def(const uint8_t *p, size_t n, const BoundContext *c) {
  (void)c;
  return XXH64(p, n, 0ULL);
}
XXH_FORCE_INLINE XXH64_hash_t calc_xxh64_seed(const uint8_t *p, size_t n, const BoundContext *c) {
  return XXH64(p, n, c->seed64);
}
XXH_FORCE_INLINE XXH64_hash_t calc_xxh3_def(const uint8_t *p, size_t n, const BoundContext *c) {
  (void)c;
  return addon_xxh3_64_default(p, n);
}
XXH_FORCE_INLINE XXH64_hash_t calc_xxh3_seed(const uint8_t *p, size_t n, const BoundContext *c) {
  return addon_xxh3_64_seed(p, n, c);
}
XXH_FORCE_INLINE XXH64_hash_t calc_xxh3_secret(const uint8_t *p, size_t n, const BoundContext *c) {
  return addon_xxh3_64_secret(p, n, c);
}
XXH_FORCE_INLINE XXH64_hash_t calc_xxh3_secseed(const uint8_t *p, size_t n, const BoundContext *c) {
  return addon_xxh3_64_secret_and_seed(p, n, c);
}
XXH_FORCE_INLINE XXH128_hash_t calc_xxh128_def(const uint8_t *p, size_t n, const BoundContext *c) {
  (void)c;
  return addon_xxh3_128_default(p, n);
}
XXH_FORCE_INLINE XXH128_hash_t calc_xxh128_seed(const uint8_t *p, size_t n, const BoundContext *c) {
  return addon_xxh3_128_seed(p, n, c);
}
XXH_FORCE_INLINE XXH128_hash_t calc_xxh128_secret(const uint8_t *p, size_t n, const BoundContext *c) {
  return addon_xxh3_128_secret(p, n, c);
}
XXH_FORCE_INLINE XXH128_hash_t calc_xxh128_secseed(const uint8_t *p, size_t n, const BoundContext *c) {
  return addon_xxh3_128_secret_and_seed(p, n, c);
}

/* =========================================================================
 * Parameterized generator for all one-shot callbacks (binary path has ZERO
 * stack arrays -> zero ___stack_chk_guard stack canaries!)
 * ========================================================================= */
#define DEFINE_ONESHOT_FAMILY(TAG, HTYPE, BYTE_LEN, CALC_FN, RET_FN, HEX_FN, CANON_FN, IS_BOUND) \
  static napi_value cb_##TAG##_hash_bin(napi_env env, napi_callback_info info) {                 \
    size_t argc = 1;                                                                             \
    napi_value arg0 = NULL;                                                                      \
    void *data = NULL;                                                                           \
    const uint8_t *ptr = NULL;                                                                   \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    napi_get_cb_info(env, info, &argc, &arg0, NULL, (IS_BOUND) ? &data : NULL);                  \
    if (ADDON_UNLIKELY(argc < 1u)) {                                                             \
      napi_throw_type_error(env, NULL, kInputTypeErr);                                           \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_binary(env, arg0, &ptr, &len, kInputTypeErr))) {            \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    return RET_FN(env, CALC_FN(ptr, len, ctx));                                                  \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_str_short(napi_env env, napi_callback_info info) {           \
    size_t argc = 1;                                                                             \
    napi_value argv[1];                                                                          \
    void *data = NULL;                                                                           \
    char stack_buf[96];                                                                          \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 1u ||                                                                         \
            napi_get_value_string_utf8(env, argv[0], stack_buf, sizeof(stack_buf), &len) !=      \
                napi_ok)) {                                                                      \
      napi_throw_type_error(env, NULL, kInputTypeErr);                                           \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    return RET_FN(env, CALC_FN((const uint8_t *)stack_buf, len, ctx));                           \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_scratch(napi_env env, napi_callback_info info) {             \
    size_t argc = 1;                                                                             \
    napi_value arg0 = NULL;                                                                      \
    void *data = NULL;                                                                           \
    uint32_t len = 0;                                                                            \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    napi_get_cb_info(env, info, &argc, &arg0, NULL, &data);                                      \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 1u || napi_get_value_uint32(env, arg0, &len) != napi_ok ||                    \
            st->str_scratch_ptr == NULL || (size_t)len > st->str_scratch_cap)) {                 \
      napi_throw_range_error(env, NULL, "Internal string scratch out of bounds");                \
      return NULL;                                                                               \
    }                                                                                            \
    return RET_FN(env, CALC_FN(st->str_scratch_ptr, (size_t)len, ctx));                          \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_str_long(napi_env env, napi_callback_info info) {            \
    size_t argc = 1;                                                                             \
    napi_value argv[1];                                                                          \
    void *data = NULL;                                                                           \
    uint8_t *heap = NULL;                                                                        \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    HTYPE h;                                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(argc < 1u || !napi_extract_long_string(env, argv[0], &heap, &len))) {     \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    h = CALC_FN(heap != NULL ? heap : (const uint8_t *)"", len, ctx);                            \
    free(heap);                                                                                  \
    return RET_FN(env, h);                                                                       \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_hex_bin(napi_env env, napi_callback_info info) {             \
    size_t argc = 1;                                                                             \
    napi_value argv[1];                                                                          \
    void *data = NULL;                                                                           \
    const uint8_t *ptr = NULL;                                                                   \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(argc < 1u)) {                                                             \
      napi_throw_type_error(env, NULL, kInputTypeErr);                                           \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_binary(env, argv[0], &ptr, &len, kInputTypeErr))) {         \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    return HEX_FN(env, CALC_FN(ptr, len, ctx));                                                  \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_hex_str_short(napi_env env, napi_callback_info info) {       \
    size_t argc = 1;                                                                             \
    napi_value argv[1];                                                                          \
    void *data = NULL;                                                                           \
    char stack_buf[96];                                                                          \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 1u ||                                                                         \
            napi_get_value_string_utf8(env, argv[0], stack_buf, sizeof(stack_buf), &len) !=      \
                napi_ok)) {                                                                      \
      napi_throw_type_error(env, NULL, kInputTypeErr);                                           \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    return HEX_FN(env, CALC_FN((const uint8_t *)stack_buf, len, ctx));                           \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_hex_scratch(napi_env env, napi_callback_info info) {         \
    size_t argc = 1;                                                                             \
    napi_value argv[1];                                                                          \
    void *data = NULL;                                                                           \
    uint32_t len = 0;                                                                            \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 1u || napi_get_value_uint32(env, argv[0], &len) != napi_ok ||                 \
            st->str_scratch_ptr == NULL || (size_t)len > st->str_scratch_cap)) {                 \
      napi_throw_range_error(env, NULL, "Internal string scratch out of bounds");                \
      return NULL;                                                                               \
    }                                                                                            \
    return HEX_FN(env, CALC_FN(st->str_scratch_ptr, (size_t)len, ctx));                          \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_hex_str_long(napi_env env, napi_callback_info info) {        \
    size_t argc = 1;                                                                             \
    napi_value argv[1];                                                                          \
    void *data = NULL;                                                                           \
    uint8_t *heap = NULL;                                                                        \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    HTYPE h;                                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(argc < 1u || !napi_extract_long_string(env, argv[0], &heap, &len))) {     \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    h = CALC_FN(heap != NULL ? heap : (const uint8_t *)"", len, ctx);                            \
    free(heap);                                                                                  \
    return HEX_FN(env, h);                                                                       \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_into_bin(napi_env env, napi_callback_info info) {            \
    size_t argc = 3;                                                                             \
    napi_value argv[3];                                                                          \
    void *data = NULL;                                                                           \
    uint8_t *out_ptr = NULL;                                                                     \
    const uint8_t *ptr = NULL;                                                                   \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(argc < 3u)) {                                                             \
      napi_throw_type_error(env, NULL, "hashInto requires input, out, and offset");              \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_writable_u8(env, argv[1], argv[2], (BYTE_LEN), &out_ptr))) {\
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_binary(env, argv[0], &ptr, &len, kInputTypeErr))) {         \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    CANON_FN(out_ptr, CALC_FN(ptr, len, ctx));                                                   \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_into_str_short(napi_env env, napi_callback_info info) {      \
    size_t argc = 3;                                                                             \
    napi_value argv[3];                                                                          \
    void *data = NULL;                                                                           \
    uint8_t *out_ptr = NULL;                                                                     \
    char stack_buf[96];                                                                          \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(argc < 3u)) {                                                             \
      napi_throw_type_error(env, NULL, "hashInto requires input, out, and offset");              \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_writable_u8(env, argv[1], argv[2], (BYTE_LEN), &out_ptr))) {\
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            napi_get_value_string_utf8(env, argv[0], stack_buf, sizeof(stack_buf), &len) !=      \
            napi_ok)) {                                                                          \
      napi_throw_type_error(env, NULL, kInputTypeErr);                                           \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    CANON_FN(out_ptr, CALC_FN((const uint8_t *)stack_buf, len, ctx));                            \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_into_scratch(napi_env env, napi_callback_info info) {        \
    size_t argc = 3;                                                                             \
    napi_value argv[3];                                                                          \
    void *data = NULL;                                                                           \
    uint8_t *out_ptr = NULL;                                                                     \
    uint32_t len = 0;                                                                            \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(argc < 3u)) {                                                             \
      napi_throw_type_error(env, NULL, "hashInto requires input, out, and offset");              \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_writable_u8(env, argv[1], argv[2], (BYTE_LEN), &out_ptr))) {\
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            napi_get_value_uint32(env, argv[0], &len) != napi_ok ||                              \
            st->str_scratch_ptr == NULL || (size_t)len > st->str_scratch_cap)) {                 \
      napi_throw_range_error(env, NULL, "Internal string scratch out of bounds");                \
      return NULL;                                                                               \
    }                                                                                            \
    CANON_FN(out_ptr, CALC_FN(st->str_scratch_ptr, (size_t)len, ctx));                           \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_into_str_long(napi_env env, napi_callback_info info) {       \
    size_t argc = 3;                                                                             \
    napi_value argv[3];                                                                          \
    void *data = NULL;                                                                           \
    uint8_t *out_ptr = NULL;                                                                     \
    uint8_t *heap = NULL;                                                                        \
    size_t len = 0;                                                                              \
    const BoundContext *ctx;                                                                     \
    HTYPE h;                                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (ADDON_UNLIKELY(argc < 3u)) {                                                             \
      napi_throw_type_error(env, NULL, "hashInto requires input, out, and offset");              \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_writable_u8(env, argv[1], argv[2], (BYTE_LEN), &out_ptr))) {\
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_long_string(env, argv[0], &heap, &len))) {                  \
      return NULL;                                                                               \
    }                                                                                            \
    ctx = (IS_BOUND) ? (const BoundContext *)data : NULL;                                        \
    h = CALC_FN(heap != NULL ? heap : (const uint8_t *)"", len, ctx);                            \
    free(heap);                                                                                  \
    CANON_FN(out_ptr, h);                                                                        \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_pool_bin(napi_env env, napi_callback_info info) {            \
    size_t argc = 2;                                                                             \
    napi_value argv[2];                                                                          \
    void *data = NULL;                                                                           \
    uint32_t off = 0;                                                                            \
    const uint8_t *ptr = NULL;                                                                   \
    size_t len = 0;                                                                              \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 2u || napi_get_value_uint32(env, argv[1], &off) != napi_ok ||                 \
            st->bytes_pool_ptr == NULL || (size_t)off + (BYTE_LEN) > st->bytes_pool_cap)) {      \
      napi_throw_range_error(env, NULL, "Internal output pool out of bounds");                   \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_binary(env, argv[0], &ptr, &len, kInputTypeErr))) {         \
      return NULL;                                                                               \
    }                                                                                            \
    CANON_FN(st->bytes_pool_ptr + off, CALC_FN(ptr, len, ctx));                                  \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_pool_str_short(napi_env env, napi_callback_info info) {      \
    size_t argc = 2;                                                                             \
    napi_value argv[2];                                                                          \
    void *data = NULL;                                                                           \
    uint32_t off = 0;                                                                            \
    char stack_buf[96];                                                                          \
    size_t len = 0;                                                                              \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 2u || napi_get_value_uint32(env, argv[1], &off) != napi_ok ||                 \
            st->bytes_pool_ptr == NULL || (size_t)off + (BYTE_LEN) > st->bytes_pool_cap)) {      \
      napi_throw_range_error(env, NULL, "Internal output pool out of bounds");                   \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            napi_get_value_string_utf8(env, argv[0], stack_buf, sizeof(stack_buf), &len) !=      \
            napi_ok)) {                                                                          \
      napi_throw_type_error(env, NULL, kInputTypeErr);                                           \
      return NULL;                                                                               \
    }                                                                                            \
    CANON_FN(st->bytes_pool_ptr + off, CALC_FN((const uint8_t *)stack_buf, len, ctx));           \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_pool_scratch(napi_env env, napi_callback_info info) {        \
    size_t argc = 2;                                                                             \
    napi_value argv[2];                                                                          \
    void *data = NULL;                                                                           \
    uint32_t len = 0;                                                                            \
    uint32_t off = 0;                                                                            \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 2u || napi_get_value_uint32(env, argv[0], &len) != napi_ok ||                 \
            napi_get_value_uint32(env, argv[1], &off) != napi_ok ||                              \
            st->str_scratch_ptr == NULL || (size_t)len > st->str_scratch_cap ||                  \
            st->bytes_pool_ptr == NULL || (size_t)off + (BYTE_LEN) > st->bytes_pool_cap)) {      \
      napi_throw_range_error(env, NULL, "Internal pool/scratch out of bounds");                  \
      return NULL;                                                                               \
    }                                                                                            \
    CANON_FN(st->bytes_pool_ptr + off, CALC_FN(st->str_scratch_ptr, (size_t)len, ctx));          \
    return NULL;                                                                                 \
  }                                                                                              \
                                                                                                 \
  static napi_value cb_##TAG##_hash_pool_str_long(napi_env env, napi_callback_info info) {       \
    size_t argc = 2;                                                                             \
    napi_value argv[2];                                                                          \
    void *data = NULL;                                                                           \
    uint32_t off = 0;                                                                            \
    uint8_t *heap = NULL;                                                                        \
    size_t len = 0;                                                                              \
    const BoundContext *ctx = NULL;                                                              \
    NapiEnvState *st;                                                                            \
    HTYPE h;                                                                                     \
    napi_get_cb_info(env, info, &argc, argv, NULL, &data);                                       \
    if (IS_BOUND) {                                                                              \
      ctx = (const BoundContext *)data;                                                          \
      st = (NapiEnvState *)ctx->env_state;                                                       \
    } else {                                                                                     \
      st = (NapiEnvState *)data;                                                                 \
    }                                                                                            \
    if (ADDON_UNLIKELY(                                                                          \
            argc < 2u || napi_get_value_uint32(env, argv[1], &off) != napi_ok ||                 \
            st->bytes_pool_ptr == NULL || (size_t)off + (BYTE_LEN) > st->bytes_pool_cap)) {      \
      napi_throw_range_error(env, NULL, "Internal output pool out of bounds");                   \
      return NULL;                                                                               \
    }                                                                                            \
    if (ADDON_UNLIKELY(!napi_extract_long_string(env, argv[0], &heap, &len))) {                  \
      return NULL;                                                                               \
    }                                                                                            \
    h = CALC_FN(heap != NULL ? heap : (const uint8_t *)"", len, ctx);                            \
    free(heap);                                                                                  \
    CANON_FN(st->bytes_pool_ptr + off, h);                                                       \
    return NULL;                                                                                 \
  }

DEFINE_ONESHOT_FAMILY(xxh32_def, XXH32_hash_t, 4u, calc_xxh32_def, napi_ret_u32, napi_ret_hex32, addon_write_canonical32, 0)
DEFINE_ONESHOT_FAMILY(xxh32_seed, XXH32_hash_t, 4u, calc_xxh32_seed, napi_ret_u32, napi_ret_hex32, addon_write_canonical32, 1)

DEFINE_ONESHOT_FAMILY(xxh64_def, XXH64_hash_t, 8u, calc_xxh64_def, napi_ret_u64, napi_ret_hex64, addon_write_canonical64, 0)
DEFINE_ONESHOT_FAMILY(xxh64_seed, XXH64_hash_t, 8u, calc_xxh64_seed, napi_ret_u64, napi_ret_hex64, addon_write_canonical64, 1)

DEFINE_ONESHOT_FAMILY(xxh3_def, XXH64_hash_t, 8u, calc_xxh3_def, napi_ret_u64, napi_ret_hex64, addon_write_canonical64, 0)
DEFINE_ONESHOT_FAMILY(xxh3_seed, XXH64_hash_t, 8u, calc_xxh3_seed, napi_ret_u64, napi_ret_hex64, addon_write_canonical64, 1)
DEFINE_ONESHOT_FAMILY(xxh3_secret, XXH64_hash_t, 8u, calc_xxh3_secret, napi_ret_u64, napi_ret_hex64, addon_write_canonical64, 1)
DEFINE_ONESHOT_FAMILY(xxh3_secseed, XXH64_hash_t, 8u, calc_xxh3_secseed, napi_ret_u64, napi_ret_hex64, addon_write_canonical64, 1)

DEFINE_ONESHOT_FAMILY(xxh128_def, XXH128_hash_t, 16u, calc_xxh128_def, napi_ret_u128, napi_ret_hex128, addon_write_canonical128, 0)
DEFINE_ONESHOT_FAMILY(xxh128_seed, XXH128_hash_t, 16u, calc_xxh128_seed, napi_ret_u128, napi_ret_hex128, addon_write_canonical128, 1)
DEFINE_ONESHOT_FAMILY(xxh128_secret, XXH128_hash_t, 16u, calc_xxh128_secret, napi_ret_u128, napi_ret_hex128, addon_write_canonical128, 1)
DEFINE_ONESHOT_FAMILY(xxh128_secseed, XXH128_hash_t, 16u, calc_xxh128_secseed, napi_ret_u128, napi_ret_hex128, addon_write_canonical128, 1)

/* =========================================================================
 * Hasher callbacks (single monomorphic HasherImpl wrapped via napi_wrap)
 * Uses napi_create_object + napi_wrap (env->reflist) instead of
 * napi_create_external so Node.js deterministically releases the wrapper
 * reference on environment teardown with zero LeakSanitizer leaks.
 * ========================================================================= */
static void napi_hasher_finalizer(napi_env env, void *data, void *hint) {
  (void)env;
  napi_env_destroy_hasher((NapiEnvState *)hint, (HasherImpl *)data);
}

static void napi_bound_ctx_finalizer(napi_env env, void *data, void *hint) {
  (void)env;
  napi_env_release_ctx((NapiEnvState *)hint, (BoundContext *)data);
}

XXH_FORCE_INLINE int unwrap_hasher(napi_env env, napi_value val, HasherImpl **out) {
  void *raw = NULL;
  HasherImpl *h;
  if (ADDON_UNLIKELY(napi_unwrap(env, val, &raw) != napi_ok || raw == NULL)) {
    napi_throw_type_error(env, NULL, kInvalidHasherErr);
    return 0;
  }
  h = (HasherImpl *)raw;
  if (ADDON_UNLIKELY(h->freed)) {
    napi_throw_type_error(env, NULL, kInvalidHasherErr);
    return 0;
  }
  *out = h;
  return 1;
}

static napi_value wrap_hasher(napi_env env, NapiEnvState *st, HasherImpl *h) {
  napi_value obj = NULL;
  napi_env_track_hasher(st, h);
  if (napi_create_object(env, &obj) != napi_ok ||
      napi_wrap(env, obj, h, napi_hasher_finalizer, st, NULL) != napi_ok) {
    napi_env_destroy_hasher(st, h);
    return NULL;
  }
  return obj;
}

static napi_value cb_create_hasher_default(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = NULL;
  int32_t algo_i = 0;
  NapiEnvState *st;
  HasherImpl *h;
  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (ADDON_UNLIKELY(argc < 1u || napi_get_value_int32(env, argv[0], &algo_i) != napi_ok)) {
    napi_throw_type_error(env, NULL, "createHasher requires algorithm id");
    return NULL;
  }
  if (ADDON_UNLIKELY(algo_i < ADDON_ALGO_XXH32 || algo_i > ADDON_ALGO_XXH128)) {
    napi_throw_range_error(env, NULL, "Invalid algorithm identifier");
    return NULL;
  }
  h = (HasherImpl *)addon_alloc_aligned64(sizeof(HasherImpl));
  if (ADDON_UNLIKELY(h == NULL)) {
    napi_throw_error(env, NULL, "Out of memory allocating Hasher");
    return NULL;
  }
  h->algo = (uint8_t)algo_i;
  h->mode = ADDON_MODE_DEFAULT;
  h->freed = 0;
  h->ctx = NULL;
  h->weak_handle = NULL;
  h->env_prev = NULL;
  h->env_next = NULL;
  addon_hasher_reset(h);
  return wrap_hasher(env, st, h);
}

static napi_value cb_create_hasher_bound(napi_env env, napi_callback_info info) {
  void *data = NULL;
  BoundContext *ctx;
  NapiEnvState *st;
  HasherImpl *h;
  napi_get_cb_info(env, info, NULL, NULL, NULL, &data);
  ctx = (BoundContext *)data;
  st = (NapiEnvState *)ctx->env_state;
  h = (HasherImpl *)addon_alloc_aligned64(sizeof(HasherImpl));
  if (ADDON_UNLIKELY(h == NULL)) {
    napi_throw_error(env, NULL, "Out of memory allocating Hasher");
    return NULL;
  }
  h->algo = ctx->algo;
  h->mode = ctx->mode;
  h->freed = 0;
  h->ctx = ctx;
  ctx->refcount++;
  h->weak_handle = NULL;
  h->env_prev = NULL;
  h->env_next = NULL;
  addon_hasher_reset(h);
  return wrap_hasher(env, st, h);
}

static napi_value cb_hasher_update_bin(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  HasherImpl *h = NULL;
  const uint8_t *ptr = NULL;
  size_t len = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 2u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  if (ADDON_UNLIKELY(!napi_extract_binary(env, argv[1], &ptr, &len, kInputTypeErr))) {
    return NULL;
  }
  addon_hasher_update(h, ptr, len);
  return NULL;
}

static napi_value cb_hasher_update_str_short(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  HasherImpl *h = NULL;
  char stack_buf[96];
  size_t len = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 2u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  if (ADDON_UNLIKELY(
          napi_get_value_string_utf8(env, argv[1], stack_buf, sizeof(stack_buf), &len) !=
          napi_ok)) {
    napi_throw_type_error(env, NULL, kInputTypeErr);
    return NULL;
  }
  addon_hasher_update(h, stack_buf, len);
  return NULL;
}

static napi_value cb_hasher_update_scratch(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  void *data = NULL;
  NapiEnvState *st;
  HasherImpl *h = NULL;
  uint32_t len = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (ADDON_UNLIKELY(argc < 2u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  if (ADDON_UNLIKELY(
          napi_get_value_uint32(env, argv[1], &len) != napi_ok ||
          st->str_scratch_ptr == NULL || (size_t)len > st->str_scratch_cap)) {
    napi_throw_range_error(env, NULL, "Internal string scratch out of bounds");
    return NULL;
  }
  addon_hasher_update(h, st->str_scratch_ptr, (size_t)len);
  return NULL;
}

static napi_value cb_hasher_update_str_long(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  HasherImpl *h = NULL;
  uint8_t *heap = NULL;
  size_t len = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 2u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  if (ADDON_UNLIKELY(!napi_extract_long_string(env, argv[1], &heap, &len))) return NULL;
  addon_hasher_update(h, heap != NULL ? heap : (const uint8_t *)"", len);
  free(heap);
  return NULL;
}

static napi_value cb_hasher_digest32(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  HasherImpl *h = NULL;
  napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 1u || !unwrap_hasher(env, arg0, &h))) return NULL;
  return napi_ret_u32(env, XXH32_digest(&h->state.s32));
}

static napi_value cb_hasher_digest64(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  HasherImpl *h = NULL;
  XXH64_hash_t d;
  napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 1u || !unwrap_hasher(env, arg0, &h))) return NULL;
  d = (h->algo == ADDON_ALGO_XXH3) ? XXH3_64bits_digest(&h->state.s3)
                                   : XXH64_digest(&h->state.s64);
  return napi_ret_u64(env, d);
}

static napi_value cb_hasher_digest128(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  HasherImpl *h = NULL;
  napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 1u || !unwrap_hasher(env, arg0, &h))) return NULL;
  return napi_ret_u128(env, XXH3_128bits_digest(&h->state.s3));
}

static napi_value cb_hasher_digest_hex(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  HasherImpl *h = NULL;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 1u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  switch (h->algo) {
    case ADDON_ALGO_XXH32:
      return napi_ret_hex32(env, XXH32_digest(&h->state.s32));
    case ADDON_ALGO_XXH64:
      return napi_ret_hex64(env, XXH64_digest(&h->state.s64));
    case ADDON_ALGO_XXH3:
      return napi_ret_hex64(env, XXH3_64bits_digest(&h->state.s3));
    case ADDON_ALGO_XXH128:
      return napi_ret_hex128(env, XXH3_128bits_digest(&h->state.s3));
  }
  return NULL;
}

XXH_FORCE_INLINE void write_hasher_canonical(HasherImpl *h, uint8_t *dst) {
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

static napi_value cb_hasher_digest_into(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  HasherImpl *h = NULL;
  uint8_t *out_ptr = NULL;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 3u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  if (ADDON_UNLIKELY(
          !napi_extract_writable_u8(
              env, argv[1], argv[2], addon_algo_byte_length(h->algo), &out_ptr))) {
    return NULL;
  }
  write_hasher_canonical(h, out_ptr);
  return NULL;
}

static napi_value cb_hasher_digest_pool(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  void *data = NULL;
  NapiEnvState *st;
  HasherImpl *h = NULL;
  uint32_t off = 0;
  size_t req;
  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (ADDON_UNLIKELY(argc < 2u || !unwrap_hasher(env, argv[0], &h))) return NULL;
  req = addon_algo_byte_length(h->algo);
  if (ADDON_UNLIKELY(
          napi_get_value_uint32(env, argv[1], &off) != napi_ok ||
          st->bytes_pool_ptr == NULL || (size_t)off + req > st->bytes_pool_cap)) {
    napi_throw_range_error(env, NULL, "Internal output pool out of bounds");
    return NULL;
  }
  write_hasher_canonical(h, st->bytes_pool_ptr + off);
  return NULL;
}

static napi_value cb_hasher_reset(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  HasherImpl *h = NULL;
  napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL);
  if (ADDON_UNLIKELY(argc < 1u || !unwrap_hasher(env, arg0, &h))) return NULL;
  addon_hasher_reset(h);
  return NULL;
}

static napi_value cb_hasher_clone(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = NULL;
  NapiEnvState *st;
  HasherImpl *src = NULL;
  HasherImpl *dst;
  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (ADDON_UNLIKELY(argc < 1u || !unwrap_hasher(env, argv[0], &src))) return NULL;
  dst = (HasherImpl *)addon_alloc_aligned64(sizeof(HasherImpl));
  if (ADDON_UNLIKELY(dst == NULL)) {
    napi_throw_error(env, NULL, "Out of memory cloning Hasher");
    return NULL;
  }
  dst->weak_handle = NULL;
  dst->env_prev = NULL;
  dst->env_next = NULL;
  addon_hasher_copy_state(dst, src);
  if (dst->ctx != NULL) {
    dst->ctx->refcount++;
  }
  return wrap_hasher(env, st, dst);
}

/* =========================================================================
 * Bundle builders & binding factories
 * ========================================================================= */
static int set_fn(
    napi_env env,
    napi_value obj,
    const char *name,
    napi_callback cb,
    void *data,
    BoundContext *retain_ctx,
    NapiEnvState *st) {
  napi_value fn = NULL;
  if (napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, data, &fn) != napi_ok) {
    return 0;
  }
  if (retain_ctx != NULL) {
    /* Attach finalizer to EACH bound function so destructuring `const { hash } = ...`
     * keeps BoundContext alive even after the parent object is GC'd! */
    retain_ctx->refcount++;
    if (napi_add_finalizer(env, fn, retain_ctx, napi_bound_ctx_finalizer, st, NULL) != napi_ok) {
      retain_ctx->refcount--;
      return 0;
    }
  }
  return napi_set_named_property(env, obj, name, fn) == napi_ok;
}

typedef struct BundleCallbacks {
  napi_callback hash_bin;
  napi_callback hash_str_short;
  napi_callback hash_scratch;
  napi_callback hash_str_long;
  napi_callback hash_hex_bin;
  napi_callback hash_hex_str_short;
  napi_callback hash_hex_scratch;
  napi_callback hash_hex_str_long;
  napi_callback hash_into_bin;
  napi_callback hash_into_str_short;
  napi_callback hash_into_scratch;
  napi_callback hash_into_str_long;
  napi_callback hash_pool_bin;
  napi_callback hash_pool_str_short;
  napi_callback hash_pool_scratch;
  napi_callback hash_pool_str_long;
  napi_callback create_hasher;
} BundleCallbacks;

#define BUNDLE_TABLE(TAG, CREATE_CB)        \
  {                                         \
    cb_##TAG##_hash_bin,                    \
    cb_##TAG##_hash_str_short,              \
    cb_##TAG##_hash_scratch,                \
    cb_##TAG##_hash_str_long,               \
    cb_##TAG##_hash_hex_bin,                \
    cb_##TAG##_hash_hex_str_short,          \
    cb_##TAG##_hash_hex_scratch,            \
    cb_##TAG##_hash_hex_str_long,           \
    cb_##TAG##_hash_into_bin,               \
    cb_##TAG##_hash_into_str_short,         \
    cb_##TAG##_hash_into_scratch,           \
    cb_##TAG##_hash_into_str_long,          \
    cb_##TAG##_hash_pool_bin,               \
    cb_##TAG##_hash_pool_str_short,         \
    cb_##TAG##_hash_pool_scratch,           \
    cb_##TAG##_hash_pool_str_long,          \
    CREATE_CB                               \
  }

static const BundleCallbacks kBundleXXH32Def = BUNDLE_TABLE(xxh32_def, cb_create_hasher_default);
static const BundleCallbacks kBundleXXH32Seed = BUNDLE_TABLE(xxh32_seed, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH64Def = BUNDLE_TABLE(xxh64_def, cb_create_hasher_default);
static const BundleCallbacks kBundleXXH64Seed = BUNDLE_TABLE(xxh64_seed, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH3Def = BUNDLE_TABLE(xxh3_def, cb_create_hasher_default);
static const BundleCallbacks kBundleXXH3Seed = BUNDLE_TABLE(xxh3_seed, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH3Secret = BUNDLE_TABLE(xxh3_secret, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH3SecSeed = BUNDLE_TABLE(xxh3_secseed, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH128Def = BUNDLE_TABLE(xxh128_def, cb_create_hasher_default);
static const BundleCallbacks kBundleXXH128Seed = BUNDLE_TABLE(xxh128_seed, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH128Secret = BUNDLE_TABLE(xxh128_secret, cb_create_hasher_bound);
static const BundleCallbacks kBundleXXH128SecSeed = BUNDLE_TABLE(xxh128_secseed, cb_create_hasher_bound);

static napi_value build_bundle(
    napi_env env,
    const BundleCallbacks *cbs,
    void *data,
    BoundContext *retain_ctx,
    NapiEnvState *st) {
  napi_value obj = NULL;
  if (napi_create_object(env, &obj) != napi_ok) return NULL;
  if (!set_fn(env, obj, "hashBin", cbs->hash_bin, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashStrShort", cbs->hash_str_short, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashScratch", cbs->hash_scratch, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashStrLong", cbs->hash_str_long, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashHexBin", cbs->hash_hex_bin, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashHexStrShort", cbs->hash_hex_str_short, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashHexScratch", cbs->hash_hex_scratch, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashHexStrLong", cbs->hash_hex_str_long, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashIntoBin", cbs->hash_into_bin, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashIntoStrShort", cbs->hash_into_str_short, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashIntoScratch", cbs->hash_into_scratch, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashIntoStrLong", cbs->hash_into_str_long, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashToPoolBin", cbs->hash_pool_bin, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashToPoolStrShort", cbs->hash_pool_str_short, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashToPoolScratch", cbs->hash_pool_scratch, data, retain_ctx, st) ||
      !set_fn(env, obj, "hashToPoolStrLong", cbs->hash_pool_str_long, data, retain_ctx, st) ||
      !set_fn(env, obj, "createHasher", cbs->create_hasher, data, retain_ctx, st)) {
    return NULL;
  }
  if (retain_ctx != NULL) {
    /* Drop initial creation refcount (1); functions now own all remaining refs */
    napi_env_release_ctx(st, retain_ctx);
  }
  return obj;
}

static napi_value cb_bind_seed(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  void *data = NULL;
  NapiEnvState *st;
  int32_t algo_i = 0;
  uint32_t seed32 = 0;
  uint64_t seed64 = 0;
  BoundContext *ctx;
  const BundleCallbacks *cbs;

  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (argc < 2u || napi_get_value_int32(env, argv[0], &algo_i) != napi_ok) {
    napi_throw_type_error(env, NULL, "bindSeed requires (algo, seed)");
    return NULL;
  }
  switch (algo_i) {
    case ADDON_ALGO_XXH32:
      if (!napi_extract_seed32(env, argv[1], &seed32)) return NULL;
      cbs = &kBundleXXH32Seed;
      break;
    case ADDON_ALGO_XXH64:
      if (!napi_extract_seed64(env, argv[1], &seed64)) return NULL;
      cbs = &kBundleXXH64Seed;
      break;
    case ADDON_ALGO_XXH3:
      if (!napi_extract_seed64(env, argv[1], &seed64)) return NULL;
      cbs = &kBundleXXH3Seed;
      break;
    case ADDON_ALGO_XXH128:
      if (!napi_extract_seed64(env, argv[1], &seed64)) return NULL;
      cbs = &kBundleXXH128Seed;
      break;
    default:
      napi_throw_range_error(env, NULL, "Invalid algorithm identifier");
      return NULL;
  }

  ctx = addon_bound_context_create(
      (uint8_t)algo_i, ADDON_MODE_SEED, seed32, seed64, NULL, 0u);
  if (ADDON_UNLIKELY(ctx == NULL)) {
    napi_throw_error(env, NULL, "Out of memory allocating bound seed context");
    return NULL;
  }
  napi_env_track_ctx(st, ctx);
  return build_bundle(env, cbs, ctx, ctx, st);
}

static napi_value cb_bind_secret(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  void *data = NULL;
  NapiEnvState *st;
  int32_t algo_i = 0;
  const uint8_t *secret = NULL;
  size_t secret_len = 0;
  BoundContext *ctx;
  const BundleCallbacks *cbs;

  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (argc < 2u || napi_get_value_int32(env, argv[0], &algo_i) != napi_ok) {
    napi_throw_type_error(env, NULL, "bindSecret requires (algo, secret)");
    return NULL;
  }
  if (algo_i == ADDON_ALGO_XXH3) {
    cbs = &kBundleXXH3Secret;
  } else if (algo_i == ADDON_ALGO_XXH128) {
    cbs = &kBundleXXH128Secret;
  } else {
    napi_throw_range_error(env, NULL, "withSecret is only supported for XXH3 and XXH128");
    return NULL;
  }
  if (!napi_extract_binary(env, argv[1], &secret, &secret_len, kSecretTypeErr)) {
    return NULL;
  }
  if (secret_len < XXH3_SECRET_SIZE_MIN) {
    napi_throw_range_error(env, NULL, "Secret must be at least 136 bytes");
    return NULL;
  }

  ctx = addon_bound_context_create(
      (uint8_t)algo_i, ADDON_MODE_SECRET, 0u, 0ULL, secret, secret_len);
  if (ADDON_UNLIKELY(ctx == NULL)) {
    napi_throw_error(env, NULL, "Out of memory allocating bound secret context");
    return NULL;
  }
  napi_env_track_ctx(st, ctx);
  return build_bundle(env, cbs, ctx, ctx, st);
}

static napi_value cb_bind_secret_and_seed(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  void *data = NULL;
  NapiEnvState *st;
  int32_t algo_i = 0;
  const uint8_t *secret = NULL;
  size_t secret_len = 0;
  uint64_t seed64 = 0;
  BoundContext *ctx;
  const BundleCallbacks *cbs;

  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (argc < 3u || napi_get_value_int32(env, argv[0], &algo_i) != napi_ok) {
    napi_throw_type_error(env, NULL, "bindSecretAndSeed requires (algo, secret, seed)");
    return NULL;
  }
  if (algo_i == ADDON_ALGO_XXH3) {
    cbs = &kBundleXXH3SecSeed;
  } else if (algo_i == ADDON_ALGO_XXH128) {
    cbs = &kBundleXXH128SecSeed;
  } else {
    napi_throw_range_error(
        env, NULL, "withSecretAndSeed is only supported for XXH3 and XXH128");
    return NULL;
  }
  if (!napi_extract_binary(env, argv[1], &secret, &secret_len, kSecretTypeErr)) {
    return NULL;
  }
  if (secret_len < XXH3_SECRET_SIZE_MIN) {
    napi_throw_range_error(env, NULL, "Secret must be at least 136 bytes");
    return NULL;
  }
  if (!napi_extract_seed64(env, argv[2], &seed64)) {
    return NULL;
  }

  ctx = addon_bound_context_create(
      (uint8_t)algo_i, ADDON_MODE_SECRET_AND_SEED, 0u, seed64, secret, secret_len);
  if (ADDON_UNLIKELY(ctx == NULL)) {
    napi_throw_error(env, NULL, "Out of memory allocating bound secret+seed context");
    return NULL;
  }
  napi_env_track_ctx(st, ctx);
  return build_bundle(env, cbs, ctx, ctx, st);
}

/* =========================================================================
 * Pinned pool & string scratch registration
 * ========================================================================= */
static napi_value cb_set_bytes_pool(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = NULL;
  NapiEnvState *st;
  void *raw = NULL;
  size_t len = 0;

  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (argc < 1u || napi_get_buffer_info(env, argv[0], &raw, &len) != napi_ok) {
    napi_throw_type_error(env, NULL, "Bytes pool must be a Uint8Array or Buffer");
    return NULL;
  }
  if (st->bytes_pool_ref != NULL) {
    napi_delete_reference(env, st->bytes_pool_ref);
    st->bytes_pool_ref = NULL;
  }
  st->bytes_pool_ptr = (uint8_t *)raw;
  st->bytes_pool_cap = len;
  napi_create_reference(env, argv[0], 1, &st->bytes_pool_ref);
  return NULL;
}

static napi_value cb_set_str_scratch(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = NULL;
  NapiEnvState *st;
  void *raw = NULL;
  size_t len = 0;

  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  st = (NapiEnvState *)data;
  if (argc < 1u || napi_get_buffer_info(env, argv[0], &raw, &len) != napi_ok) {
    napi_throw_type_error(env, NULL, "String scratch must be a Uint8Array or Buffer");
    return NULL;
  }
  if (st->str_scratch_ref != NULL) {
    napi_delete_reference(env, st->str_scratch_ref);
    st->str_scratch_ref = NULL;
  }
  st->str_scratch_ptr = (uint8_t *)raw;
  st->str_scratch_cap = len;
  napi_create_reference(env, argv[0], 1, &st->str_scratch_ref);
  return NULL;
}

/* Cache SharedArrayBuffer.prototype.byteLength getter + Uint8Array ctor for Node 20/22 SAB */
static void cache_sab_helpers(napi_env env, NapiEnvState *st) {
  napi_value global = NULL;
  napi_value u8_ctor = NULL;
  napi_value sab_ctor = NULL;
  napi_value sab_proto = NULL;
  napi_value obj_ctor = NULL;
  napi_value get_own_desc = NULL;
  napi_value key = NULL;
  napi_value desc = NULL;
  napi_value getter = NULL;
  napi_value args[2];
  napi_valuetype t = napi_undefined;

  if (napi_get_global(env, &global) != napi_ok) return;
  if (napi_get_named_property(env, global, "Uint8Array", &u8_ctor) == napi_ok &&
      napi_typeof(env, u8_ctor, &t) == napi_ok && t == napi_function) {
    napi_create_reference(env, u8_ctor, 1, &st->uint8_array_ctor);
  }
  if (napi_get_named_property(env, global, "SharedArrayBuffer", &sab_ctor) != napi_ok ||
      napi_typeof(env, sab_ctor, &t) != napi_ok || t != napi_function) {
    return;
  }
  if (napi_get_named_property(env, sab_ctor, "prototype", &sab_proto) != napi_ok ||
      napi_get_named_property(env, global, "Object", &obj_ctor) != napi_ok ||
      napi_get_named_property(
          env, obj_ctor, "getOwnPropertyDescriptor", &get_own_desc) != napi_ok ||
      napi_create_string_utf8(env, "byteLength", NAPI_AUTO_LENGTH, &key) != napi_ok) {
    return;
  }
  args[0] = sab_proto;
  args[1] = key;
  if (napi_call_function(env, obj_ctor, get_own_desc, 2, args, &desc) == napi_ok &&
      napi_typeof(env, desc, &t) == napi_ok && t == napi_object &&
      napi_get_named_property(env, desc, "get", &getter) == napi_ok &&
      napi_typeof(env, getter, &t) == napi_ok && t == napi_function) {
    napi_create_reference(env, getter, 1, &st->sab_byte_length_getter);
  }
}

static napi_value init_module(napi_env env, napi_value exports) {
  NapiEnvState *st;
  napi_value engine_str = NULL;
  napi_value hasher_obj = NULL;
  napi_value bundle;

  addon_init_x86_dispatch();

  st = (NapiEnvState *)calloc(1u, sizeof(NapiEnvState));
  if (st == NULL) {
    napi_throw_error(env, NULL, "Out of memory initializing xxhash-addon");
    return NULL;
  }
  if (napi_set_instance_data(env, st, napi_env_cleanup, NULL) != napi_ok) {
    free(st);
    return NULL;
  }
  cache_sab_helpers(env, st);

  napi_create_string_utf8(env, "napi", NAPI_AUTO_LENGTH, &engine_str);
  napi_set_named_property(env, exports, "engine", engine_str);
  set_fn(env, exports, "setBytesPool", cb_set_bytes_pool, st, NULL, st);
  set_fn(env, exports, "setStrScratch", cb_set_str_scratch, st, NULL, st);

  bundle = build_bundle(env, &kBundleXXH32Def, st, NULL, st);
  if (bundle == NULL) return NULL;
  napi_set_named_property(env, exports, "xxh32", bundle);

  bundle = build_bundle(env, &kBundleXXH64Def, st, NULL, st);
  if (bundle == NULL) return NULL;
  napi_set_named_property(env, exports, "xxh64", bundle);

  bundle = build_bundle(env, &kBundleXXH3Def, st, NULL, st);
  if (bundle == NULL) return NULL;
  napi_set_named_property(env, exports, "xxh3", bundle);

  bundle = build_bundle(env, &kBundleXXH128Def, st, NULL, st);
  if (bundle == NULL) return NULL;
  napi_set_named_property(env, exports, "xxh128", bundle);

  set_fn(env, exports, "bindSeed", cb_bind_seed, st, NULL, st);
  set_fn(env, exports, "bindSecret", cb_bind_secret, st, NULL, st);
  set_fn(env, exports, "bindSecretAndSeed", cb_bind_secret_and_seed, st, NULL, st);

  if (napi_create_object(env, &hasher_obj) != napi_ok) return NULL;
  set_fn(env, hasher_obj, "updateBin", cb_hasher_update_bin, st, NULL, st);
  set_fn(env, hasher_obj, "updateStrShort", cb_hasher_update_str_short, st, NULL, st);
  set_fn(env, hasher_obj, "updateScratch", cb_hasher_update_scratch, st, NULL, st);
  set_fn(env, hasher_obj, "updateStrLong", cb_hasher_update_str_long, st, NULL, st);
  set_fn(env, hasher_obj, "digest32", cb_hasher_digest32, st, NULL, st);
  set_fn(env, hasher_obj, "digest64", cb_hasher_digest64, st, NULL, st);
  set_fn(env, hasher_obj, "digest128", cb_hasher_digest128, st, NULL, st);
  set_fn(env, hasher_obj, "digestHex", cb_hasher_digest_hex, st, NULL, st);
  set_fn(env, hasher_obj, "digestInto", cb_hasher_digest_into, st, NULL, st);
  set_fn(env, hasher_obj, "digestToPool", cb_hasher_digest_pool, st, NULL, st);
  set_fn(env, hasher_obj, "reset", cb_hasher_reset, st, NULL, st);
  set_fn(env, hasher_obj, "clone", cb_hasher_clone, st, NULL, st);
  napi_set_named_property(env, exports, "hasher", hasher_obj);

  return exports;
}

NAPI_MODULE_INIT() {
  return init_module(env, exports);
}
