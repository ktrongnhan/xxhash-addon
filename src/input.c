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

#define ADDON_STR_SCRATCH_INIT_CAP 16384u
#define ADDON_STR_SCRATCH_KEEP_CAP 262144u

typedef struct {
  char *buf;
  size_t cap;
} addon_str_scratch_t;

static void addon_finalize_instance(napi_env env, void *data, void *hint) {
  addon_str_scratch_t *sc = (addon_str_scratch_t *)data;
  (void)env;
  (void)hint;
  if (sc != NULL) {
    free(sc->buf);
    free(sc);
  }
}

bool addon_init_instance(napi_env env) {
  addon_str_scratch_t *sc = (addon_str_scratch_t *)calloc(1u, sizeof(addon_str_scratch_t));
  if (sc == NULL) {
    return false;
  }
  if (napi_set_instance_data(env, sc, addon_finalize_instance, NULL) != napi_ok) {
    free(sc);
    return false;
  }
  return true;
}

static bool addon_extract_string(napi_env env, napi_value val,
                                 const uint8_t **out_ptr, size_t *out_len) {
  addon_str_scratch_t *sc = NULL;
  size_t written = 0;

  if (ADDON_UNLIKELY(napi_get_instance_data(env, (void **)&sc) != napi_ok || sc == NULL)) {
    napi_throw_error(env, NULL, "Internal string scratch state unavailable");
    return false;
  }

  if (ADDON_UNLIKELY(sc->buf == NULL)) {
    sc->buf = (char *)malloc(ADDON_STR_SCRATCH_INIT_CAP);
    if (ADDON_UNLIKELY(sc->buf == NULL)) {
      napi_throw_error(env, NULL, "Failed to allocate UTF-8 scratch buffer");
      return false;
    }
    sc->cap = ADDON_STR_SCRATCH_INIT_CAP;
  } else if (ADDON_UNLIKELY(sc->cap > ADDON_STR_SCRATCH_KEEP_CAP)) {
    /* Release oversized spike allocation back to the initial L1-friendly capacity. */
    char *shrunk = (char *)realloc(sc->buf, ADDON_STR_SCRATCH_INIT_CAP);
    if (shrunk != NULL) {
      sc->buf = shrunk;
      sc->cap = ADDON_STR_SCRATCH_INIT_CAP;
    }
  }

  if (ADDON_UNLIKELY(napi_get_value_string_utf8(env, val, sc->buf, sc->cap, &written) != napi_ok)) {
    napi_throw_type_error(env, NULL, "Failed to encode UTF-8 string");
    return false;
  }

  /*
   * napi_get_value_string_utf8 writes at most cap - 1 bytes plus NUL and never
   * splits a UTF-8 code point (max 4 bytes). If written + 4 < cap, the entire
   * string was encoded without truncation in a single pass.
   */
  if (ADDON_LIKELY(written + 4u < sc->cap)) {
    return finalize_binary_ptr(env, sc->buf, written, out_ptr, out_len);
  }

  {
    size_t full_len = 0;
    size_t need = 0;
    size_t new_cap = 0;
    char *grown = NULL;

    if (ADDON_UNLIKELY(napi_get_value_string_utf8(env, val, NULL, 0u, &full_len) != napi_ok)) {
      napi_throw_type_error(env, NULL, "Failed to measure UTF-8 string length");
      return false;
    }
    if (full_len == written) {
      return finalize_binary_ptr(env, sc->buf, written, out_ptr, out_len);
    }
    if (ADDON_UNLIKELY(full_len == (size_t)-1)) {
      napi_throw_range_error(env, NULL, "UTF-8 string exceeds maximum addressable size");
      return false;
    }
    need = full_len + 1u;
    if (need <= ADDON_STR_SCRATCH_KEEP_CAP) {
      new_cap = sc->cap;
      while (new_cap < need && new_cap < ADDON_STR_SCRATCH_KEEP_CAP) {
        new_cap <<= 1u;
      }
      if (new_cap < need) {
        new_cap = need;
      }
    } else {
      new_cap = need;
    }
    grown = (char *)realloc(sc->buf, new_cap);
    if (ADDON_UNLIKELY(grown == NULL)) {
      napi_throw_error(env, NULL, "Failed to grow UTF-8 scratch buffer");
      return false;
    }
    sc->buf = grown;
    sc->cap = new_cap;

    if (ADDON_UNLIKELY(napi_get_value_string_utf8(env, val, sc->buf, sc->cap, &written) != napi_ok)) {
      napi_throw_type_error(env, NULL, "Failed to encode UTF-8 string");
      return false;
    }
    return finalize_binary_ptr(env, sc->buf, written, out_ptr, out_len);
  }
}

static bool extract_binary_non_buffer(napi_env env, napi_value val,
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

ADDON_NOINLINE bool addon_extract_binary_slow(napi_env env, napi_value val,
                                              const uint8_t **out_ptr, size_t *out_len) {
  napi_valuetype vtype = napi_undefined;
  if (napi_typeof(env, val, &vtype) == napi_ok && vtype == napi_string) {
    return addon_extract_string(env, val, out_ptr, out_len);
  }
  return extract_binary_non_buffer(env, val, out_ptr, out_len);
}

bool addon_extract_secret(napi_env env, napi_value val,
                          const uint8_t **out_ptr, size_t *out_len) {
  bool is_buf = false;
  if (ADDON_LIKELY(napi_is_buffer(env, val, &is_buf) == napi_ok && is_buf)) {
    void *raw = NULL;
    size_t len = 0;
    if (ADDON_LIKELY(napi_get_buffer_info(env, val, &raw, &len) == napi_ok)) {
      if (!finalize_binary_ptr(env, raw, len, out_ptr, out_len)) {
        return false;
      }
      goto check_len;
    }
  }
  if (!extract_binary_non_buffer(env, val, out_ptr, out_len)) {
    return false;
  }
check_len:
  if (ADDON_UNLIKELY(*out_len < XXH3_SECRET_SIZE_MIN)) {
    napi_throw_range_error(env, NULL, "Secret must be at least 136 bytes");
    return false;
  }
  return true;
}
