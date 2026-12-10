#include "input.h"

/* ── Big-endian canonical writers (zero stack struct / zero canary) ── */

static inline void store_be32(uint8_t *dst, uint32_t v) {
  dst[0] = (uint8_t)(v >> 24);
  dst[1] = (uint8_t)(v >> 16);
  dst[2] = (uint8_t)(v >> 8);
  dst[3] = (uint8_t)(v);
}

static inline void store_be64(uint8_t *dst, uint64_t v) {
  dst[0] = (uint8_t)(v >> 56);
  dst[1] = (uint8_t)(v >> 48);
  dst[2] = (uint8_t)(v >> 40);
  dst[3] = (uint8_t)(v >> 32);
  dst[4] = (uint8_t)(v >> 24);
  dst[5] = (uint8_t)(v >> 16);
  dst[6] = (uint8_t)(v >> 8);
  dst[7] = (uint8_t)(v);
}

static inline void store_be128(uint8_t *dst, XXH128_hash_t v) {
  store_be64(dst, v.high64);
  store_be64(dst + 8u, v.low64);
}

/* ── Output formatters ── */

static inline napi_value ret_u32_int(napi_env env, uint32_t sum) {
  napi_value res = NULL;
  (void)napi_create_uint32(env, sum, &res);
  return res;
}

static inline napi_value ret_u64_int(napi_env env, uint64_t sum) {
  napi_value res = NULL;
  (void)napi_create_bigint_uint64(env, sum, &res);
  return res;
}

static inline napi_value ret_u128_int(napi_env env, XXH128_hash_t sum) {
  napi_value res = NULL;
  uint64_t words[2];
  words[0] = sum.low64;
  words[1] = sum.high64;
  (void)napi_create_bigint_words(env, 0, 2u, words, &res);
  return res;
}

static ADDON_NOINLINE napi_value ret_u32_hex(napi_env env, uint32_t sum) {
  uint8_t be[4];
  char hex[8];
  napi_value res = NULL;
  store_be32(be, sum);
  addon_encode_hex(be, 4u, hex);
  (void)napi_create_string_latin1(env, hex, 8u, &res);
  return res;
}

static ADDON_NOINLINE napi_value ret_u64_hex(napi_env env, uint64_t sum) {
  uint8_t be[8];
  char hex[16];
  napi_value res = NULL;
  store_be64(be, sum);
  addon_encode_hex(be, 8u, hex);
  (void)napi_create_string_latin1(env, hex, 16u, &res);
  return res;
}

static ADDON_NOINLINE napi_value ret_u128_hex(napi_env env, XXH128_hash_t sum) {
  uint8_t be[16];
  char hex[32];
  napi_value res = NULL;
  store_be128(be, sum);
  addon_encode_hex(be, 16u, hex);
  (void)napi_create_string_latin1(env, hex, 32u, &res);
  return res;
}

/* ── Register-staged XXH32 / XXH64 streaming updates ── */

static ADDON_NOINLINE void addon_xxh32_update_staged(XXH32_state_t *st,
                                                     const void *data, size_t len) {
  XXH32_state_t local = *st;
  (void)XXH32_update(&local, data, len);
  *st = local;
}

static inline void addon_xxh32_update(XXH32_state_t *st, const void *data, size_t len) {
  if (len == 0u) {
    return;
  }
  if (len < sizeof(st->buffer) - st->bufferedSize) {
    st->total_len_32 += (XXH32_hash_t)len;
    st->large_len |= (XXH32_hash_t)(st->total_len_32 >= 16u);
    memcpy(st->buffer + st->bufferedSize, data, len);
    st->bufferedSize += (XXH32_hash_t)len;
    return;
  }
  addon_xxh32_update_staged(st, data, len);
}

static ADDON_NOINLINE void addon_xxh64_update_staged(XXH64_state_t *st,
                                                     const void *data, size_t len) {
  XXH64_state_t local = *st;
  (void)XXH64_update(&local, data, len);
  *st = local;
}

static inline void addon_xxh64_update(XXH64_state_t *st, const void *data, size_t len) {
  if (len == 0u) {
    return;
  }
  if (len < sizeof(st->buffer) - st->bufferedSize) {
    st->total_len += len;
    memcpy(st->buffer + st->bufferedSize, data, len);
    st->bufferedSize += (XXH32_hash_t)len;
    return;
  }
  addon_xxh64_update_staged(st, data, len);
}

/* ── Defensive XXH3 external secret rebinding ── */

static inline bool xxh3_rebind_secret(napi_env env, XXH3_state_t *st, napi_value secret_val) {
  const uint8_t *sec_ptr = NULL;
  size_t sec_len = 0;
  if (!addon_extract_secret(env, secret_val, &sec_ptr, &sec_len)) {
    return false;
  }
  st->extSecret = sec_ptr;
  st->secretLimit = sec_len - XXH_STRIPE_LEN;
  st->nbStripesPerBlock = st->secretLimit / XXH_SECRET_CONSUME_RATE;
  return true;
}

/* ── Utility: derive 192-byte custom secret from 64-bit seed ── */

static napi_value derive_secret_from_seed(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  uint64_t seed = 0;
  void *buf_data = NULL;
  napi_value res = NULL;

  if (napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok || argc < 1u) {
    napi_throw_type_error(env, NULL, "Expected seed BigInt");
    return NULL;
  }
  if (!addon_extract_u64_seed(env, arg0, &seed)) {
    return NULL;
  }
  if (napi_create_buffer(env, XXH3_SECRET_DEFAULT_SIZE, &buf_data, &res) != napi_ok) {
    napi_throw_error(env, NULL, "Failed to allocate derived secret buffer");
    return NULL;
  }
  XXH3_generateSecret_fromSeed(buf_data, seed);
  return res;
}

/* ══════════════════════════════════════════════════════════════════════
 * Macros for zero-canary binary one-shots + 3-tier string callbacks
 * ══════════════════════════════════════════════════════════════════════ */

/* Default (seed=0) one-shot family */
#define DEFINE_DEFAULT_ONESHOTS(PREFIX, HASH_T, WIDTH, HASH_EXPR, RET_INT, RET_HEX, STORE_BE) \
  static napi_value PREFIX##_hash_int(napi_env env, napi_callback_info info) {                \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u)) {                                                          \
      napi_throw_type_error(env, NULL, "Expected 1 input argument");                          \
      return NULL;                                                                            \
    }                                                                                         \
    if (ADDON_UNLIKELY(!addon_extract_binary(env, arg0, &data, &len))) {                      \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, HASH_EXPR(data, len));                                                \
  }                                                                                           \
  static napi_value PREFIX##_hash_hex(napi_env env, napi_callback_info info) {                \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u)) {                                                          \
      napi_throw_type_error(env, NULL, "Expected 1 input argument");                          \
      return NULL;                                                                            \
    }                                                                                         \
    if (ADDON_UNLIKELY(!addon_extract_binary(env, arg0, &data, &len))) {                      \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, HASH_EXPR(data, len));                                                \
  }                                                                                           \
  static napi_value PREFIX##_hash_into(napi_env env, napi_callback_info info) {               \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u)) {                                                          \
      napi_throw_type_error(env, NULL, "Expected input and output Uint8Array");               \
      return NULL;                                                                            \
    }                                                                                         \
    if (ADDON_UNLIKELY(!addon_extract_binary(env, args[0], &data, &len))) {                   \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(data, len);                                                               \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[1],                               \
                                                  argc >= 3u ? args[2] : NULL,                \
                                                  argc >= 3u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[1];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_int_str_short(napi_env env, napi_callback_info info) {      \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u ||                                                           \
                       napi_get_value_string_utf8(env, arg0, stack_buf, sizeof(stack_buf),    \
                                                  &len) != napi_ok)) {                        \
      napi_throw_type_error(env, NULL, "Expected a string");                                  \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, HASH_EXPR(stack_buf, len));                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_hex_str_short(napi_env env, napi_callback_info info) {      \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u ||                                                           \
                       napi_get_value_string_utf8(env, arg0, stack_buf, sizeof(stack_buf),    \
                                                  &len) != napi_ok)) {                        \
      napi_throw_type_error(env, NULL, "Expected a string");                                  \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, HASH_EXPR(stack_buf, len));                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_into_str_short(napi_env env, napi_callback_info info) {     \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok)) {                        \
      napi_throw_type_error(env, NULL, "Expected string and output Uint8Array");              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(stack_buf, len);                                                          \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[1],                               \
                                                  argc >= 3u ? args[2] : NULL,                \
                                                  argc >= 3u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[1];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_int_scratch(napi_env env, napi_callback_info info) {        \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u || !addon_extract_scratch(env, arg0, &data, &len))) {        \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, HASH_EXPR(data, len));                                                \
  }                                                                                           \
  static napi_value PREFIX##_hash_hex_scratch(napi_env env, napi_callback_info info) {        \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u || !addon_extract_scratch(env, arg0, &data, &len))) {        \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, HASH_EXPR(data, len));                                                \
  }                                                                                           \
  static napi_value PREFIX##_hash_into_scratch(napi_env env, napi_callback_info info) {       \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_scratch(env, args[0], &data, &len))) {     \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(data, len);                                                               \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[1],                               \
                                                  argc >= 3u ? args[2] : NULL,                \
                                                  argc >= 3u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[1];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_int_str_long(napi_env env, napi_callback_info info) {       \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    HASH_T sum;                                                                               \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u || !addon_extract_long_string(env, arg0, &heap, &len))) {    \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len);               \
    free(heap);                                                                               \
    return RET_INT(env, sum);                                                                 \
  }                                                                                           \
  static napi_value PREFIX##_hash_hex_str_long(napi_env env, napi_callback_info info) {       \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    HASH_T sum;                                                                               \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u || !addon_extract_long_string(env, arg0, &heap, &len))) {    \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len);               \
    free(heap);                                                                               \
    return RET_HEX(env, sum);                                                                 \
  }                                                                                           \
  static napi_value PREFIX##_hash_into_str_long(napi_env env, napi_callback_info info) {      \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_long_string(env, args[0], &heap, &len))) { \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len);               \
    free(heap);                                                                               \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[1],                               \
                                                  argc >= 3u ? args[2] : NULL,                \
                                                  argc >= 3u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[1];                                                                           \
  }

/* Seeded one-shot family */
#define DEFINE_SEED_ONESHOTS(PREFIX, HASH_T, SEED_T, EXTRACT_SEED, WIDTH, HASH_EXPR, RET_INT, RET_HEX, STORE_BE) \
  static napi_value PREFIX##_hash_seed_int(napi_env env, napi_callback_info info) {           \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, HASH_EXPR(data, len, seed));                                          \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_hex(napi_env env, napi_callback_info info) {           \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, HASH_EXPR(data, len, seed));                                          \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_into(napi_env env, napi_callback_info info) {          \
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(data, len, seed);                                                         \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_int_str_short(napi_env env, napi_callback_info info) { \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok ||                         \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, HASH_EXPR(stack_buf, len, seed));                                     \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_hex_str_short(napi_env env, napi_callback_info info) { \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok ||                         \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, HASH_EXPR(stack_buf, len, seed));                                     \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_into_str_short(napi_env env, napi_callback_info info) {\
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok ||                         \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(stack_buf, len, seed);                                                    \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_int_scratch(napi_env env, napi_callback_info info) {   \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_scratch(env, args[0], &data, &len) ||      \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, HASH_EXPR(data, len, seed));                                          \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_hex_scratch(napi_env env, napi_callback_info info) {   \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_scratch(env, args[0], &data, &len) ||      \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, HASH_EXPR(data, len, seed));                                          \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_into_scratch(napi_env env, napi_callback_info info) {  \
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_scratch(env, args[0], &data, &len) ||      \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(data, len, seed);                                                         \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_int_str_long(napi_env env, napi_callback_info info) {  \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    HASH_T sum;                                                                               \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !EXTRACT_SEED(env, args[1], &seed) ||                     \
                       !addon_extract_long_string(env, args[0], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len, seed);         \
    free(heap);                                                                               \
    return RET_INT(env, sum);                                                                 \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_hex_str_long(napi_env env, napi_callback_info info) {  \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    HASH_T sum;                                                                               \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !EXTRACT_SEED(env, args[1], &seed) ||                     \
                       !addon_extract_long_string(env, args[0], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len, seed);         \
    free(heap);                                                                               \
    return RET_HEX(env, sum);                                                                 \
  }                                                                                           \
  static napi_value PREFIX##_hash_seed_into_str_long(napi_env env, napi_callback_info info) { \
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    SEED_T seed = 0;                                                                          \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !EXTRACT_SEED(env, args[1], &seed) ||                     \
                       !addon_extract_long_string(env, args[0], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = HASH_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len, seed);         \
    free(heap);                                                                               \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }

/* Secret and SecretAndSeed one-shot family (XXH3 / XXH128) */
#define DEFINE_SECRET_ONESHOTS(PREFIX, HASH_T, WIDTH, SEC_EXPR, SECSEED_EXPR, RET_INT, RET_HEX, STORE_BE) \
  static napi_value PREFIX##_hash_secret_int(napi_env env, napi_callback_info info) {         \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, SEC_EXPR(data, len, sec, sec_len));                                   \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_hex(napi_env env, napi_callback_info info) {         \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, SEC_EXPR(data, len, sec, sec_len));                                   \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_into(napi_env env, napi_callback_info info) {        \
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SEC_EXPR(data, len, sec, sec_len);                                                  \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_int_str_short(napi_env env, napi_callback_info info) {\
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0, sec_len = 0;                                                              \
    const uint8_t *sec = NULL;                                                                \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok ||                         \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, SEC_EXPR(stack_buf, len, sec, sec_len));                              \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_hex_str_short(napi_env env, napi_callback_info info) {\
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0, sec_len = 0;                                                              \
    const uint8_t *sec = NULL;                                                                \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok ||                         \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, SEC_EXPR(stack_buf, len, sec, sec_len));                              \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_into_str_short(napi_env env, napi_callback_info info) {\
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    char stack_buf[96];                                                                       \
    size_t len = 0, sec_len = 0;                                                              \
    const uint8_t *sec = NULL;                                                                \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u ||                                                           \
                       napi_get_value_string_utf8(env, args[0], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok ||                         \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SEC_EXPR(stack_buf, len, sec, sec_len);                                             \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_int_scratch(napi_env env, napi_callback_info info) { \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_scratch(env, args[0], &data, &len) ||      \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, SEC_EXPR(data, len, sec, sec_len));                                   \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_hex_scratch(napi_env env, napi_callback_info info) { \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_scratch(env, args[0], &data, &len) ||      \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, SEC_EXPR(data, len, sec, sec_len));                                   \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_into_scratch(napi_env env, napi_callback_info info) {\
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_scratch(env, args[0], &data, &len) ||      \
                       !addon_extract_secret(env, args[1], &sec, &sec_len))) {                \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SEC_EXPR(data, len, sec, sec_len);                                                  \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_int_str_long(napi_env env, napi_callback_info info) {\
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    const uint8_t *sec = NULL;                                                                \
    size_t len = 0, sec_len = 0;                                                              \
    HASH_T sum;                                                                               \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_secret(env, args[1], &sec, &sec_len) ||    \
                       !addon_extract_long_string(env, args[0], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SEC_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len, sec, sec_len);  \
    free(heap);                                                                               \
    return RET_INT(env, sum);                                                                 \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_hex_str_long(napi_env env, napi_callback_info info) {\
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    const uint8_t *sec = NULL;                                                                \
    size_t len = 0, sec_len = 0;                                                              \
    HASH_T sum;                                                                               \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_secret(env, args[1], &sec, &sec_len) ||    \
                       !addon_extract_long_string(env, args[0], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SEC_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len, sec, sec_len);  \
    free(heap);                                                                               \
    return RET_HEX(env, sum);                                                                 \
  }                                                                                           \
  static napi_value PREFIX##_hash_secret_into_str_long(napi_env env, napi_callback_info info) {\
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    uint8_t *heap = NULL;                                                                     \
    const uint8_t *sec = NULL;                                                                \
    size_t len = 0, sec_len = 0;                                                              \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_secret(env, args[1], &sec, &sec_len) ||    \
                       !addon_extract_long_string(env, args[0], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SEC_EXPR(heap != NULL ? (const void *)heap : (const void *)"", len, sec, sec_len);  \
    free(heap);                                                                               \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[2],                               \
                                                  argc >= 4u ? args[3] : NULL,                \
                                                  argc >= 4u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[2];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_hash_secseed_int(napi_env env, napi_callback_info info) {        \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    uint64_t seed = 0;                                                                        \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !addon_extract_secret(env, args[1], &sec, &sec_len) ||                 \
                       !addon_extract_u64_seed(env, args[2], &seed))) {                       \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, SECSEED_EXPR(data, len, sec, sec_len, seed));                         \
  }                                                                                           \
  static napi_value PREFIX##_hash_secseed_hex(napi_env env, napi_callback_info info) {        \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    uint64_t seed = 0;                                                                        \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 3u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !addon_extract_secret(env, args[1], &sec, &sec_len) ||                 \
                       !addon_extract_u64_seed(env, args[2], &seed))) {                       \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, SECSEED_EXPR(data, len, sec, sec_len, seed));                         \
  }                                                                                           \
  static napi_value PREFIX##_hash_secseed_into(napi_env env, napi_callback_info info) {       \
    size_t argc = 5;                                                                          \
    napi_value args[5];                                                                       \
    const uint8_t *data = NULL, *sec = NULL;                                                  \
    size_t len = 0, sec_len = 0;                                                              \
    uint64_t seed = 0;                                                                        \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 4u || !addon_extract_binary(env, args[0], &data, &len) ||       \
                       !addon_extract_secret(env, args[1], &sec, &sec_len) ||                 \
                       !addon_extract_u64_seed(env, args[2], &seed))) {                       \
      return NULL;                                                                            \
    }                                                                                         \
    sum = SECSEED_EXPR(data, len, sec, sec_len, seed);                                        \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[3],                               \
                                                  argc >= 5u ? args[4] : NULL,                \
                                                  argc >= 5u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[3];                                                                           \
  }

/* Instantiate one-shots for all 4 algorithms */
#define XXH32_DEF(d, l) addon_xxh32_hash((d), (l), 0u)
#define XXH64_DEF(d, l) addon_xxh64_hash((d), (l), 0u)

DEFINE_DEFAULT_ONESHOTS(xxh32, uint32_t, 4u, XXH32_DEF, ret_u32_int, ret_u32_hex, store_be32)
DEFINE_SEED_ONESHOTS(xxh32, uint32_t, uint32_t, addon_extract_u32_seed, 4u,
                     addon_xxh32_hash, ret_u32_int, ret_u32_hex, store_be32)

DEFINE_DEFAULT_ONESHOTS(xxh64, uint64_t, 8u, XXH64_DEF, ret_u64_int, ret_u64_hex, store_be64)
DEFINE_SEED_ONESHOTS(xxh64, uint64_t, uint64_t, addon_extract_u64_seed, 8u,
                     addon_xxh64_hash, ret_u64_int, ret_u64_hex, store_be64)

DEFINE_DEFAULT_ONESHOTS(xxh3, uint64_t, 8u, addon_xxh3_64_default, ret_u64_int, ret_u64_hex, store_be64)
DEFINE_SEED_ONESHOTS(xxh3, uint64_t, uint64_t, addon_extract_u64_seed, 8u,
                     addon_xxh3_64_seed, ret_u64_int, ret_u64_hex, store_be64)
DEFINE_SECRET_ONESHOTS(xxh3, uint64_t, 8u, addon_xxh3_64_secret, addon_xxh3_64_secret_and_seed,
                       ret_u64_int, ret_u64_hex, store_be64)

DEFINE_DEFAULT_ONESHOTS(xxh128, XXH128_hash_t, 16u, addon_xxh3_128_default, ret_u128_int, ret_u128_hex, store_be128)
DEFINE_SEED_ONESHOTS(xxh128, XXH128_hash_t, uint64_t, addon_extract_u64_seed, 16u,
                     addon_xxh3_128_seed, ret_u128_int, ret_u128_hex, store_be128)
DEFINE_SECRET_ONESHOTS(xxh128, XXH128_hash_t, 16u, addon_xxh3_128_secret, addon_xxh3_128_secret_and_seed,
                       ret_u128_int, ret_u128_hex, store_be128)

/* ══════════════════════════════════════════════════════════════════════
 * Streaming operations: XXH32 & XXH64 (zero napi_unwrap, private ArrayBuffer)
 * ══════════════════════════════════════════════════════════════════════ */

#define DEFINE_CLASSIC_STREAM(PREFIX, STATE_T, AB_SZ, SEED_T, EXTRACT_SEED,                   \
                              RESET_FN, UPDATE_FN, DIGEST_FN, HASH_T, WIDTH,                  \
                              RET_INT, RET_HEX, STORE_BE)                                     \
  static napi_value PREFIX##_state_reset(napi_env env, napi_callback_info info) {             \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    SEED_T seed = 0;                                                                          \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &raw) ||   \
                       !EXTRACT_SEED(env, args[1], &seed))) {                                 \
      return NULL;                                                                            \
    }                                                                                         \
    (void)RESET_FN((STATE_T *)raw, seed);                                                     \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update(napi_env env, napi_callback_info info) {            \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &raw) ||   \
                       !addon_extract_binary(env, args[1], &data, &len))) {                   \
      return NULL;                                                                            \
    }                                                                                         \
    UPDATE_FN((STATE_T *)raw, data, len);                                                     \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update_str_short(napi_env env, napi_callback_info info) {  \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &raw) ||   \
                       napi_get_value_string_utf8(env, args[1], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok)) {                        \
      return NULL;                                                                            \
    }                                                                                         \
    UPDATE_FN((STATE_T *)raw, stack_buf, len);                                                \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update_scratch(napi_env env, napi_callback_info info) {    \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &raw) ||   \
                       !addon_extract_scratch(env, args[1], &data, &len))) {                  \
      return NULL;                                                                            \
    }                                                                                         \
    UPDATE_FN((STATE_T *)raw, data, len);                                                     \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update_str_long(napi_env env, napi_callback_info info) {   \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &raw) ||   \
                       !addon_extract_long_string(env, args[1], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    if (len > 0u) {                                                                           \
      UPDATE_FN((STATE_T *)raw, heap, len);                                                   \
    }                                                                                         \
    free(heap);                                                                               \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_digest_int(napi_env env, napi_callback_info info) {        \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    void *raw = NULL;                                                                         \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u || !addon_extract_state_ab(env, arg0, (AB_SZ), &raw))) {     \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_INT(env, DIGEST_FN((const STATE_T *)raw));                                     \
  }                                                                                           \
  static napi_value PREFIX##_state_digest_hex(napi_env env, napi_callback_info info) {        \
    size_t argc = 1;                                                                          \
    napi_value arg0 = NULL;                                                                   \
    void *raw = NULL;                                                                         \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||    \
                       argc < 1u || !addon_extract_state_ab(env, arg0, (AB_SZ), &raw))) {     \
      return NULL;                                                                            \
    }                                                                                         \
    return RET_HEX(env, DIGEST_FN((const STATE_T *)raw));                                     \
  }                                                                                           \
  static napi_value PREFIX##_state_digest_into(napi_env env, napi_callback_info info) {       \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    void *raw = NULL;                                                                         \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &raw))) {  \
      return NULL;                                                                            \
    }                                                                                         \
    sum = DIGEST_FN((const STATE_T *)raw);                                                    \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[1],                               \
                                                  argc >= 3u ? args[2] : NULL,                \
                                                  argc >= 3u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[1];                                                                           \
  }                                                                                           \
  static napi_value PREFIX##_state_clone(napi_env env, napi_callback_info info) {             \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *src = NULL, *dst = NULL;                                                            \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u || !addon_extract_state_ab(env, args[0], (AB_SZ), &src) ||   \
                       !addon_extract_state_ab(env, args[1], (AB_SZ), &dst))) {               \
      return NULL;                                                                            \
    }                                                                                         \
    memcpy(dst, src, sizeof(STATE_T));                                                        \
    return NULL;                                                                              \
  }

DEFINE_CLASSIC_STREAM(xxh32, XXH32_state_t, ADDON_XXH32_STATE_AB_SZ, uint32_t,
                      addon_extract_u32_seed, XXH32_reset, addon_xxh32_update,
                      XXH32_digest, uint32_t, 4u, ret_u32_int, ret_u32_hex, store_be32)

DEFINE_CLASSIC_STREAM(xxh64, XXH64_state_t, ADDON_XXH64_STATE_AB_SZ, uint64_t,
                      addon_extract_u64_seed, XXH64_reset, addon_xxh64_update,
                      XXH64_digest, uint64_t, 8u, ret_u64_int, ret_u64_hex, store_be64)

/* ══════════════════════════════════════════════════════════════════════
 * Streaming operations: XXH3 & XXH128 (64-byte aligned inside private ArrayBuffer)
 * ══════════════════════════════════════════════════════════════════════ */

static napi_value xxh3_state_reset(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  void *raw = NULL;
  if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok ||
                     argc < 1u ||
                     !addon_extract_state_ab(env, arg0, ADDON_XXH3_STATE_AB_SZ, &raw))) {
    return NULL;
  }
  (void)XXH3_64bits_reset(addon_align_xxh3_state(raw));
  return NULL;
}

static napi_value xxh3_state_reset_seed(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  void *raw = NULL;
  uint64_t seed = 0;
  if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
                     argc < 2u ||
                     !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) ||
                     !addon_extract_u64_seed(env, args[1], &seed))) {
    return NULL;
  }
  (void)XXH3_64bits_reset_withSeed(addon_align_xxh3_state(raw), seed);
  return NULL;
}

static napi_value xxh3_state_reset_secret(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  void *raw = NULL;
  const uint8_t *sec = NULL;
  size_t sec_len = 0;
  if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
                     argc < 2u ||
                     !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) ||
                     !addon_extract_secret(env, args[1], &sec, &sec_len))) {
    return NULL;
  }
  (void)XXH3_64bits_reset_withSecret(addon_align_xxh3_state(raw), sec, sec_len);
  return NULL;
}

static napi_value xxh3_state_reset_secseed(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  void *raw = NULL;
  const uint8_t *sec = NULL;
  size_t sec_len = 0;
  uint64_t seed = 0;
  if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
                     argc < 3u ||
                     !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) ||
                     !addon_extract_secret(env, args[1], &sec, &sec_len) ||
                     !addon_extract_u64_seed(env, args[2], &seed))) {
    return NULL;
  }
  (void)XXH3_64bits_reset_withSecretandSeed(addon_align_xxh3_state(raw), sec, sec_len, seed);
  return NULL;
}

static napi_value xxh3_state_clone(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  void *src_raw = NULL, *dst_raw = NULL;
  XXH3_state_t *dst;
  if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
                     argc < 2u ||
                     !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &src_raw) ||
                     !addon_extract_state_ab(env, args[1], ADDON_XXH3_STATE_AB_SZ, &dst_raw))) {
    return NULL;
  }
  dst = addon_align_xxh3_state(dst_raw);
  memcpy(dst, addon_align_xxh3_state(src_raw), sizeof(XXH3_state_t));
  if (argc >= 3u) {
    if (ADDON_UNLIKELY(!xxh3_rebind_secret(env, dst, args[2]))) {
      return NULL;
    }
  }
  return NULL;
}

#define DEFINE_XXH3_STREAM(PREFIX, UPDATE_FN, DIGEST_FN, HASH_T, WIDTH, RET_INT, RET_HEX, STORE_BE) \
  static napi_value PREFIX##_state_update(napi_env env, napi_callback_info info) {            \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) || \
                       !addon_extract_binary(env, args[1], &data, &len))) {                   \
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 3u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[2])) {                                            \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    UPDATE_FN(st, data, len);                                                                 \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update_str_short(napi_env env, napi_callback_info info) {  \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    char stack_buf[96];                                                                       \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) || \
                       napi_get_value_string_utf8(env, args[1], stack_buf, sizeof(stack_buf), \
                                                  &len) != napi_ok)) {                        \
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 3u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[2])) {                                            \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    UPDATE_FN(st, stack_buf, len);                                                            \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update_scratch(napi_env env, napi_callback_info info) {    \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    const uint8_t *data = NULL;                                                               \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) || \
                       !addon_extract_scratch(env, args[1], &data, &len))) {                  \
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 3u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[2])) {                                            \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    UPDATE_FN(st, data, len);                                                                 \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_update_str_long(napi_env env, napi_callback_info info) {   \
    size_t argc = 3;                                                                          \
    napi_value args[3];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    uint8_t *heap = NULL;                                                                     \
    size_t len = 0;                                                                           \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw) || \
                       !addon_extract_long_string(env, args[1], &heap, &len))) {              \
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 3u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[2])) {                                            \
        free(heap);                                                                           \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    if (len > 0u) {                                                                           \
      UPDATE_FN(st, heap, len);                                                               \
    }                                                                                         \
    free(heap);                                                                               \
    return NULL;                                                                              \
  }                                                                                           \
  static napi_value PREFIX##_state_digest_int(napi_env env, napi_callback_info info) {        \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 1u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw))) {\
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 2u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[1])) {                                            \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    return RET_INT(env, DIGEST_FN(st));                                                       \
  }                                                                                           \
  static napi_value PREFIX##_state_digest_hex(napi_env env, napi_callback_info info) {        \
    size_t argc = 2;                                                                          \
    napi_value args[2];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 1u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw))) {\
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 2u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[1])) {                                            \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    return RET_HEX(env, DIGEST_FN(st));                                                       \
  }                                                                                           \
  static napi_value PREFIX##_state_digest_into(napi_env env, napi_callback_info info) {       \
    size_t argc = 4;                                                                          \
    napi_value args[4];                                                                       \
    void *raw = NULL;                                                                         \
    XXH3_state_t *st;                                                                         \
    HASH_T sum;                                                                               \
    uint8_t *out_ptr = NULL;                                                                  \
    if (ADDON_UNLIKELY(napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||     \
                       argc < 2u ||                                                           \
                       !addon_extract_state_ab(env, args[0], ADDON_XXH3_STATE_AB_SZ, &raw))) {\
      return NULL;                                                                            \
    }                                                                                         \
    st = addon_align_xxh3_state(raw);                                                         \
    if (ADDON_UNLIKELY(argc >= 4u)) {                                                         \
      if (!xxh3_rebind_secret(env, st, args[3])) {                                            \
        return NULL;                                                                          \
      }                                                                                       \
    }                                                                                         \
    sum = DIGEST_FN(st);                                                                      \
    if (ADDON_UNLIKELY(!addon_extract_writable_u8(env, args[1],                               \
                                                  argc >= 3u ? args[2] : NULL,                \
                                                  argc >= 3u, (WIDTH), &out_ptr))) {          \
      return NULL;                                                                            \
    }                                                                                         \
    STORE_BE(out_ptr, sum);                                                                   \
    return args[1];                                                                           \
  }

DEFINE_XXH3_STREAM(xxh3, addon_xxh3_64_update, XXH3_64bits_digest, uint64_t, 8u,
                   ret_u64_int, ret_u64_hex, store_be64)

DEFINE_XXH3_STREAM(xxh128, addon_xxh3_128_update, XXH3_128bits_digest, XXH128_hash_t, 16u,
                   ret_u128_int, ret_u128_hex, store_be128)

/* ── Export table registration ── */

#define FN_DESC(NAME, CB) { (NAME), NULL, (CB), NULL, NULL, NULL, napi_default, NULL }

bool addon_register_algo_ops(napi_env env, napi_value exports) {
  static const napi_property_descriptor descs[] = {
      /* Utilities */
      FN_DESC("setStrScratch", addon_set_str_scratch),
      FN_DESC("deriveSecretFromSeed", derive_secret_from_seed),

      /* XXH32 */
      FN_DESC("xxh32HashInt", xxh32_hash_int),
      FN_DESC("xxh32HashHex", xxh32_hash_hex),
      FN_DESC("xxh32HashInto", xxh32_hash_into),
      FN_DESC("xxh32HashIntStrShort", xxh32_hash_int_str_short),
      FN_DESC("xxh32HashHexStrShort", xxh32_hash_hex_str_short),
      FN_DESC("xxh32HashIntoStrShort", xxh32_hash_into_str_short),
      FN_DESC("xxh32HashIntScratch", xxh32_hash_int_scratch),
      FN_DESC("xxh32HashHexScratch", xxh32_hash_hex_scratch),
      FN_DESC("xxh32HashIntoScratch", xxh32_hash_into_scratch),
      FN_DESC("xxh32HashIntStrLong", xxh32_hash_int_str_long),
      FN_DESC("xxh32HashHexStrLong", xxh32_hash_hex_str_long),
      FN_DESC("xxh32HashIntoStrLong", xxh32_hash_into_str_long),
      FN_DESC("xxh32HashSeedInt", xxh32_hash_seed_int),
      FN_DESC("xxh32HashSeedHex", xxh32_hash_seed_hex),
      FN_DESC("xxh32HashSeedInto", xxh32_hash_seed_into),
      FN_DESC("xxh32HashSeedIntStrShort", xxh32_hash_seed_int_str_short),
      FN_DESC("xxh32HashSeedHexStrShort", xxh32_hash_seed_hex_str_short),
      FN_DESC("xxh32HashSeedIntoStrShort", xxh32_hash_seed_into_str_short),
      FN_DESC("xxh32HashSeedIntScratch", xxh32_hash_seed_int_scratch),
      FN_DESC("xxh32HashSeedHexScratch", xxh32_hash_seed_hex_scratch),
      FN_DESC("xxh32HashSeedIntoScratch", xxh32_hash_seed_into_scratch),
      FN_DESC("xxh32HashSeedIntStrLong", xxh32_hash_seed_int_str_long),
      FN_DESC("xxh32HashSeedHexStrLong", xxh32_hash_seed_hex_str_long),
      FN_DESC("xxh32HashSeedIntoStrLong", xxh32_hash_seed_into_str_long),
      FN_DESC("xxh32StateReset", xxh32_state_reset),
      FN_DESC("xxh32StateUpdate", xxh32_state_update),
      FN_DESC("xxh32StateUpdateStrShort", xxh32_state_update_str_short),
      FN_DESC("xxh32StateUpdateScratch", xxh32_state_update_scratch),
      FN_DESC("xxh32StateUpdateStrLong", xxh32_state_update_str_long),
      FN_DESC("xxh32StateDigestInt", xxh32_state_digest_int),
      FN_DESC("xxh32StateDigestHex", xxh32_state_digest_hex),
      FN_DESC("xxh32StateDigestInto", xxh32_state_digest_into),
      FN_DESC("xxh32StateClone", xxh32_state_clone),

      /* XXH64 */
      FN_DESC("xxh64HashInt", xxh64_hash_int),
      FN_DESC("xxh64HashHex", xxh64_hash_hex),
      FN_DESC("xxh64HashInto", xxh64_hash_into),
      FN_DESC("xxh64HashIntStrShort", xxh64_hash_int_str_short),
      FN_DESC("xxh64HashHexStrShort", xxh64_hash_hex_str_short),
      FN_DESC("xxh64HashIntoStrShort", xxh64_hash_into_str_short),
      FN_DESC("xxh64HashIntScratch", xxh64_hash_int_scratch),
      FN_DESC("xxh64HashHexScratch", xxh64_hash_hex_scratch),
      FN_DESC("xxh64HashIntoScratch", xxh64_hash_into_scratch),
      FN_DESC("xxh64HashIntStrLong", xxh64_hash_int_str_long),
      FN_DESC("xxh64HashHexStrLong", xxh64_hash_hex_str_long),
      FN_DESC("xxh64HashIntoStrLong", xxh64_hash_into_str_long),
      FN_DESC("xxh64HashSeedInt", xxh64_hash_seed_int),
      FN_DESC("xxh64HashSeedHex", xxh64_hash_seed_hex),
      FN_DESC("xxh64HashSeedInto", xxh64_hash_seed_into),
      FN_DESC("xxh64HashSeedIntStrShort", xxh64_hash_seed_int_str_short),
      FN_DESC("xxh64HashSeedHexStrShort", xxh64_hash_seed_hex_str_short),
      FN_DESC("xxh64HashSeedIntoStrShort", xxh64_hash_seed_into_str_short),
      FN_DESC("xxh64HashSeedIntScratch", xxh64_hash_seed_int_scratch),
      FN_DESC("xxh64HashSeedHexScratch", xxh64_hash_seed_hex_scratch),
      FN_DESC("xxh64HashSeedIntoScratch", xxh64_hash_seed_into_scratch),
      FN_DESC("xxh64HashSeedIntStrLong", xxh64_hash_seed_int_str_long),
      FN_DESC("xxh64HashSeedHexStrLong", xxh64_hash_seed_hex_str_long),
      FN_DESC("xxh64HashSeedIntoStrLong", xxh64_hash_seed_into_str_long),
      FN_DESC("xxh64StateReset", xxh64_state_reset),
      FN_DESC("xxh64StateUpdate", xxh64_state_update),
      FN_DESC("xxh64StateUpdateStrShort", xxh64_state_update_str_short),
      FN_DESC("xxh64StateUpdateScratch", xxh64_state_update_scratch),
      FN_DESC("xxh64StateUpdateStrLong", xxh64_state_update_str_long),
      FN_DESC("xxh64StateDigestInt", xxh64_state_digest_int),
      FN_DESC("xxh64StateDigestHex", xxh64_state_digest_hex),
      FN_DESC("xxh64StateDigestInto", xxh64_state_digest_into),
      FN_DESC("xxh64StateClone", xxh64_state_clone),

      /* XXH3 */
      FN_DESC("xxh3HashInt", xxh3_hash_int),
      FN_DESC("xxh3HashHex", xxh3_hash_hex),
      FN_DESC("xxh3HashInto", xxh3_hash_into),
      FN_DESC("xxh3HashIntStrShort", xxh3_hash_int_str_short),
      FN_DESC("xxh3HashHexStrShort", xxh3_hash_hex_str_short),
      FN_DESC("xxh3HashIntoStrShort", xxh3_hash_into_str_short),
      FN_DESC("xxh3HashIntScratch", xxh3_hash_int_scratch),
      FN_DESC("xxh3HashHexScratch", xxh3_hash_hex_scratch),
      FN_DESC("xxh3HashIntoScratch", xxh3_hash_into_scratch),
      FN_DESC("xxh3HashIntStrLong", xxh3_hash_int_str_long),
      FN_DESC("xxh3HashHexStrLong", xxh3_hash_hex_str_long),
      FN_DESC("xxh3HashIntoStrLong", xxh3_hash_into_str_long),
      FN_DESC("xxh3HashSeedInt", xxh3_hash_seed_int),
      FN_DESC("xxh3HashSeedHex", xxh3_hash_seed_hex),
      FN_DESC("xxh3HashSeedInto", xxh3_hash_seed_into),
      FN_DESC("xxh3HashSeedIntStrShort", xxh3_hash_seed_int_str_short),
      FN_DESC("xxh3HashSeedHexStrShort", xxh3_hash_seed_hex_str_short),
      FN_DESC("xxh3HashSeedIntoStrShort", xxh3_hash_seed_into_str_short),
      FN_DESC("xxh3HashSeedIntScratch", xxh3_hash_seed_int_scratch),
      FN_DESC("xxh3HashSeedHexScratch", xxh3_hash_seed_hex_scratch),
      FN_DESC("xxh3HashSeedIntoScratch", xxh3_hash_seed_into_scratch),
      FN_DESC("xxh3HashSeedIntStrLong", xxh3_hash_seed_int_str_long),
      FN_DESC("xxh3HashSeedHexStrLong", xxh3_hash_seed_hex_str_long),
      FN_DESC("xxh3HashSeedIntoStrLong", xxh3_hash_seed_into_str_long),
      FN_DESC("xxh3HashSecretInt", xxh3_hash_secret_int),
      FN_DESC("xxh3HashSecretHex", xxh3_hash_secret_hex),
      FN_DESC("xxh3HashSecretInto", xxh3_hash_secret_into),
      FN_DESC("xxh3HashSecretIntStrShort", xxh3_hash_secret_int_str_short),
      FN_DESC("xxh3HashSecretHexStrShort", xxh3_hash_secret_hex_str_short),
      FN_DESC("xxh3HashSecretIntoStrShort", xxh3_hash_secret_into_str_short),
      FN_DESC("xxh3HashSecretIntScratch", xxh3_hash_secret_int_scratch),
      FN_DESC("xxh3HashSecretHexScratch", xxh3_hash_secret_hex_scratch),
      FN_DESC("xxh3HashSecretIntoScratch", xxh3_hash_secret_into_scratch),
      FN_DESC("xxh3HashSecretIntStrLong", xxh3_hash_secret_int_str_long),
      FN_DESC("xxh3HashSecretHexStrLong", xxh3_hash_secret_hex_str_long),
      FN_DESC("xxh3HashSecretIntoStrLong", xxh3_hash_secret_into_str_long),
      FN_DESC("xxh3HashSecretAndSeedInt", xxh3_hash_secseed_int),
      FN_DESC("xxh3HashSecretAndSeedHex", xxh3_hash_secseed_hex),
      FN_DESC("xxh3HashSecretAndSeedInto", xxh3_hash_secseed_into),
      FN_DESC("xxh3StateReset", xxh3_state_reset),
      FN_DESC("xxh3StateResetSeed", xxh3_state_reset_seed),
      FN_DESC("xxh3StateResetSecret", xxh3_state_reset_secret),
      FN_DESC("xxh3StateResetSecretAndSeed", xxh3_state_reset_secseed),
      FN_DESC("xxh3StateClone", xxh3_state_clone),
      FN_DESC("xxh3StateUpdate", xxh3_state_update),
      FN_DESC("xxh3StateUpdateStrShort", xxh3_state_update_str_short),
      FN_DESC("xxh3StateUpdateScratch", xxh3_state_update_scratch),
      FN_DESC("xxh3StateUpdateStrLong", xxh3_state_update_str_long),
      FN_DESC("xxh3StateDigestInt", xxh3_state_digest_int),
      FN_DESC("xxh3StateDigestHex", xxh3_state_digest_hex),
      FN_DESC("xxh3StateDigestInto", xxh3_state_digest_into),

      /* XXH128 */
      FN_DESC("xxh128HashInt", xxh128_hash_int),
      FN_DESC("xxh128HashHex", xxh128_hash_hex),
      FN_DESC("xxh128HashInto", xxh128_hash_into),
      FN_DESC("xxh128HashIntStrShort", xxh128_hash_int_str_short),
      FN_DESC("xxh128HashHexStrShort", xxh128_hash_hex_str_short),
      FN_DESC("xxh128HashIntoStrShort", xxh128_hash_into_str_short),
      FN_DESC("xxh128HashIntScratch", xxh128_hash_int_scratch),
      FN_DESC("xxh128HashHexScratch", xxh128_hash_hex_scratch),
      FN_DESC("xxh128HashIntoScratch", xxh128_hash_into_scratch),
      FN_DESC("xxh128HashIntStrLong", xxh128_hash_int_str_long),
      FN_DESC("xxh128HashHexStrLong", xxh128_hash_hex_str_long),
      FN_DESC("xxh128HashIntoStrLong", xxh128_hash_into_str_long),
      FN_DESC("xxh128HashSeedInt", xxh128_hash_seed_int),
      FN_DESC("xxh128HashSeedHex", xxh128_hash_seed_hex),
      FN_DESC("xxh128HashSeedInto", xxh128_hash_seed_into),
      FN_DESC("xxh128HashSeedIntStrShort", xxh128_hash_seed_int_str_short),
      FN_DESC("xxh128HashSeedHexStrShort", xxh128_hash_seed_hex_str_short),
      FN_DESC("xxh128HashSeedIntoStrShort", xxh128_hash_seed_into_str_short),
      FN_DESC("xxh128HashSeedIntScratch", xxh128_hash_seed_int_scratch),
      FN_DESC("xxh128HashSeedHexScratch", xxh128_hash_seed_hex_scratch),
      FN_DESC("xxh128HashSeedIntoScratch", xxh128_hash_seed_into_scratch),
      FN_DESC("xxh128HashSeedIntStrLong", xxh128_hash_seed_int_str_long),
      FN_DESC("xxh128HashSeedHexStrLong", xxh128_hash_seed_hex_str_long),
      FN_DESC("xxh128HashSeedIntoStrLong", xxh128_hash_seed_into_str_long),
      FN_DESC("xxh128HashSecretInt", xxh128_hash_secret_int),
      FN_DESC("xxh128HashSecretHex", xxh128_hash_secret_hex),
      FN_DESC("xxh128HashSecretInto", xxh128_hash_secret_into),
      FN_DESC("xxh128HashSecretIntStrShort", xxh128_hash_secret_int_str_short),
      FN_DESC("xxh128HashSecretHexStrShort", xxh128_hash_secret_hex_str_short),
      FN_DESC("xxh128HashSecretIntoStrShort", xxh128_hash_secret_into_str_short),
      FN_DESC("xxh128HashSecretIntScratch", xxh128_hash_secret_int_scratch),
      FN_DESC("xxh128HashSecretHexScratch", xxh128_hash_secret_hex_scratch),
      FN_DESC("xxh128HashSecretIntoScratch", xxh128_hash_secret_into_scratch),
      FN_DESC("xxh128HashSecretIntStrLong", xxh128_hash_secret_int_str_long),
      FN_DESC("xxh128HashSecretHexStrLong", xxh128_hash_secret_hex_str_long),
      FN_DESC("xxh128HashSecretIntoStrLong", xxh128_hash_secret_into_str_long),
      FN_DESC("xxh128HashSecretAndSeedInt", xxh128_hash_secseed_int),
      FN_DESC("xxh128HashSecretAndSeedHex", xxh128_hash_secseed_hex),
      FN_DESC("xxh128HashSecretAndSeedInto", xxh128_hash_secseed_into),
      FN_DESC("xxh128StateUpdate", xxh128_state_update),
      FN_DESC("xxh128StateUpdateStrShort", xxh128_state_update_str_short),
      FN_DESC("xxh128StateUpdateScratch", xxh128_state_update_scratch),
      FN_DESC("xxh128StateUpdateStrLong", xxh128_state_update_str_long),
      FN_DESC("xxh128StateDigestInt", xxh128_state_digest_int),
      FN_DESC("xxh128StateDigestHex", xxh128_state_digest_hex),
      FN_DESC("xxh128StateDigestInto", xxh128_state_digest_into)
  };
  napi_value sizes = NULL;
  napi_value v = NULL;

  if (napi_define_properties(env, exports, sizeof(descs) / sizeof(descs[0]), descs) != napi_ok) {
    return false;
  }

  if (napi_create_object(env, &sizes) != napi_ok) {
    return false;
  }
  if (napi_create_uint32(env, (uint32_t)ADDON_XXH32_STATE_AB_SZ, &v) != napi_ok ||
      napi_set_named_property(env, sizes, "xxh32", v) != napi_ok) {
    return false;
  }
  if (napi_create_uint32(env, (uint32_t)ADDON_XXH64_STATE_AB_SZ, &v) != napi_ok ||
      napi_set_named_property(env, sizes, "xxh64", v) != napi_ok) {
    return false;
  }
  if (napi_create_uint32(env, (uint32_t)ADDON_XXH3_STATE_AB_SZ, &v) != napi_ok ||
      napi_set_named_property(env, sizes, "xxh3", v) != napi_ok ||
      napi_set_named_property(env, sizes, "xxh128", v) != napi_ok) {
    return false;
  }
  if (napi_set_named_property(env, exports, "stateSizes", sizes) != napi_ok) {
    return false;
  }
  return true;
}
