#include "input.h"

static size_t typedarray_elem_size(napi_typedarray_type type) {
  switch (type) {
    case napi_int8_array:
    case napi_uint8_array:
    case napi_uint8_clamped_array:
      return 1u;
    case napi_int16_array:
    case napi_uint16_array:
      return 2u;
    case napi_int32_array:
    case napi_uint32_array:
    case napi_float32_array:
      return 4u;
    case napi_float64_array:
    case napi_bigint64_array:
    case napi_biguint64_array:
      return 8u;
    default:
      return 0u;
  }
}

static inline bool finalize_binary_ptr(napi_env env, void *raw, size_t byte_len,
                                       const uint8_t **out_ptr, size_t *out_len) {
  if (byte_len == 0u) {
    *out_ptr = (const uint8_t *)"";
    *out_len = 0u;
    return true;
  }
  if (ADDON_LIKELY(raw != NULL)) {
    *out_ptr = (const uint8_t *)raw;
    *out_len = byte_len;
    return true;
  }
  napi_throw_type_error(env, NULL, "Input buffer has null backing store");
  return false;
}

ADDON_NOINLINE bool addon_extract_binary_slow(napi_env env, napi_value val,
                                              const uint8_t **out_ptr, size_t *out_len) {
  bool ok = false;
  napi_typedarray_type ta_type;
  size_t len = 0;
  void *raw = NULL;

  if (napi_is_typedarray(env, val, &ok) == napi_ok && ok &&
      napi_get_typedarray_info(env, val, &ta_type, &len, &raw, NULL, NULL) == napi_ok) {
    size_t elem = typedarray_elem_size(ta_type);
    if (elem > 0u) {
      return finalize_binary_ptr(env, raw, len * elem, out_ptr, out_len);
    }
  }

  if (napi_is_dataview(env, val, &ok) == napi_ok && ok &&
      napi_get_dataview_info(env, val, &len, &raw, NULL, NULL) == napi_ok) {
    return finalize_binary_ptr(env, raw, len, out_ptr, out_len);
  }

  if (napi_is_arraybuffer(env, val, &ok) == napi_ok && ok &&
      napi_get_arraybuffer_info(env, val, &raw, &len) == napi_ok) {
    return finalize_binary_ptr(env, raw, len, out_ptr, out_len);
  }

  napi_throw_type_error(
      env, NULL,
      "Input must be a Buffer, TypedArray, DataView, ArrayBuffer, SharedArrayBuffer, or string");
  return false;
}

bool addon_extract_secret(napi_env env, napi_value val,
                          const uint8_t **out_ptr, size_t *out_len) {
  if (!addon_extract_binary(env, val, out_ptr, out_len)) {
    return false;
  }
  if (ADDON_UNLIKELY(*out_len < XXH3_SECRET_SIZE_MIN)) {
    napi_throw_range_error(env, NULL, "Secret must be at least 136 bytes");
    return false;
  }
  return true;
}
