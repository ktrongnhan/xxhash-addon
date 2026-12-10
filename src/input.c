#include "input.h"

static void env_state_cleanup(napi_env env, void *data, void *hint) {
  NapiEnvState *st = (NapiEnvState *)data;
  (void)hint;
  if (st == NULL) {
    return;
  }
  if (st->str_scratch_ref != NULL) {
    napi_delete_reference(env, st->str_scratch_ref);
    st->str_scratch_ref = NULL;
  }
  if (st->sab_ctor_ref != NULL) {
    napi_delete_reference(env, st->sab_ctor_ref);
    st->sab_ctor_ref = NULL;
  }
  if (st->u8_ctor_ref != NULL) {
    napi_delete_reference(env, st->u8_ctor_ref);
    st->u8_ctor_ref = NULL;
  }
  free(st);
}

NapiEnvState *addon_env_state_init(napi_env env) {
  NapiEnvState *st = (NapiEnvState *)calloc(1u, sizeof(NapiEnvState));
  if (st == NULL) {
    napi_throw_error(env, NULL, "Out of memory initializing xxhash-addon state");
    return NULL;
  }
  if (napi_set_instance_data(env, st, env_state_cleanup, NULL) != napi_ok) {
    free(st);
    napi_throw_error(env, NULL, "Failed to store addon instance data");
    return NULL;
  }
  return st;
}

NapiEnvState *addon_env_state_get(napi_env env) {
  void *data = NULL;
  if (napi_get_instance_data(env, &data) != napi_ok || data == NULL) {
    return NULL;
  }
  return (NapiEnvState *)data;
}

napi_value addon_set_str_scratch(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value arg0 = NULL;
  void *raw = NULL;
  size_t len = 0;
  NapiEnvState *st;
  napi_ref new_ref = NULL;

  if (napi_get_cb_info(env, info, &argc, &arg0, NULL, NULL) != napi_ok || argc < 1u) {
    napi_throw_type_error(env, NULL, "Expected a Buffer for string scratch");
    return NULL;
  }
  if (napi_get_buffer_info(env, arg0, &raw, &len) != napi_ok || raw == NULL || len == 0u) {
    napi_throw_type_error(env, NULL, "String scratch must be a non-empty Buffer");
    return NULL;
  }
  st = addon_env_state_get(env);
  if (st == NULL) {
    napi_throw_error(env, NULL, "Addon instance state not initialized");
    return NULL;
  }
  if (napi_create_reference(env, arg0, 1u, &new_ref) != napi_ok) {
    napi_throw_error(env, NULL, "Failed to pin string scratch buffer");
    return NULL;
  }
  if (st->str_scratch_ref != NULL) {
    napi_delete_reference(env, st->str_scratch_ref);
  }
  st->str_scratch_ref = new_ref;
  st->str_scratch_ptr = (const uint8_t *)raw;
  st->str_scratch_cap = len;
  return NULL;
}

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

static void init_sab_helpers(napi_env env, NapiEnvState *st) {
  napi_value global = NULL;
  napi_value ctor = NULL;
  napi_valuetype vtype = napi_undefined;

  st->sab_checked = true;
  if (napi_get_global(env, &global) != napi_ok) {
    return;
  }
  if (napi_get_named_property(env, global, "SharedArrayBuffer", &ctor) == napi_ok &&
      napi_typeof(env, ctor, &vtype) == napi_ok && vtype == napi_function) {
    (void)napi_create_reference(env, ctor, 1u, &st->sab_ctor_ref);
  }
  if (napi_get_named_property(env, global, "Uint8Array", &ctor) == napi_ok &&
      napi_typeof(env, ctor, &vtype) == napi_ok && vtype == napi_function) {
    (void)napi_create_reference(env, ctor, 1u, &st->u8_ctor_ref);
  }
}

ADDON_NOINLINE bool addon_extract_binary_slow(napi_env env, napi_value val,
                                              const uint8_t **out_ptr, size_t *out_len) {
  napi_typedarray_type ta_type;
  size_t len = 0;
  void *raw = NULL;
  napi_valuetype vtype = napi_undefined;

  if (napi_get_typedarray_info(env, val, &ta_type, &len, &raw, NULL, NULL) == napi_ok) {
    size_t elem = typedarray_elem_size(ta_type);
    if (elem > 0u) {
      size_t byte_len = len * elem;
      *out_ptr = (byte_len == 0u || raw == NULL) ? (const uint8_t *)"" : (const uint8_t *)raw;
      *out_len = byte_len;
      return true;
    }
  }

  if (napi_get_dataview_info(env, val, &len, &raw, NULL, NULL) == napi_ok) {
    *out_ptr = (len == 0u || raw == NULL) ? (const uint8_t *)"" : (const uint8_t *)raw;
    *out_len = len;
    return true;
  }

  if (napi_get_arraybuffer_info(env, val, &raw, &len) == napi_ok) {
    *out_ptr = (len == 0u || raw == NULL) ? (const uint8_t *)"" : (const uint8_t *)raw;
    *out_len = len;
    return true;
  }

  /* Fallback for SharedArrayBuffer on runtimes where napi_get_arraybuffer_info rejects SAB. */
  if (napi_typeof(env, val, &vtype) == napi_ok && vtype == napi_object) {
    NapiEnvState *st = addon_env_state_get(env);
    if (st != NULL) {
      if (!st->sab_checked) {
        init_sab_helpers(env, st);
      }
      if (st->sab_ctor_ref != NULL && st->u8_ctor_ref != NULL) {
        napi_value sab_ctor = NULL;
        bool is_sab = false;
        if (napi_get_reference_value(env, st->sab_ctor_ref, &sab_ctor) == napi_ok &&
            napi_instanceof(env, val, sab_ctor, &is_sab) == napi_ok && is_sab) {
          napi_value u8_ctor = NULL;
          napi_value view = NULL;
          if (napi_get_reference_value(env, st->u8_ctor_ref, &u8_ctor) == napi_ok &&
              napi_new_instance(env, u8_ctor, 1u, &val, &view) == napi_ok &&
              napi_get_typedarray_info(env, view, &ta_type, &len, &raw, NULL, NULL) == napi_ok) {
            *out_ptr = (len == 0u || raw == NULL) ? (const uint8_t *)"" : (const uint8_t *)raw;
            *out_len = len;
            return true;
          }
        }
      }
    }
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

bool addon_extract_writable_u8(napi_env env, napi_value out_val,
                               napi_value offset_val, bool has_offset,
                               size_t width, uint8_t **out_ptr) {
  napi_typedarray_type ta_type;
  size_t byte_len = 0;
  void *raw = NULL;
  size_t off = 0;

  if (ADDON_UNLIKELY(napi_get_typedarray_info(env, out_val, &ta_type, &byte_len,
                                              &raw, NULL, NULL) != napi_ok ||
                     ta_type != napi_uint8_array)) {
    napi_throw_type_error(env, NULL, "Output must be a Uint8Array or Buffer");
    return false;
  }

  if (has_offset) {
    napi_valuetype vtype = napi_undefined;
    if (napi_typeof(env, offset_val, &vtype) != napi_ok) {
      napi_throw_type_error(env, NULL, "Invalid offset");
      return false;
    }
    if (vtype != napi_undefined) {
      double d = 0.0;
      if (ADDON_UNLIKELY(vtype != napi_number ||
                         napi_get_value_double(env, offset_val, &d) != napi_ok)) {
        napi_throw_type_error(env, NULL, "Offset must be a non-negative integer");
        return false;
      }
      /* NaN-safe, <math.h>-free check for non-negative safe integer */
      if (ADDON_UNLIKELY(!(d >= 0.0 && d <= 9007199254740991.0))) {
        napi_throw_range_error(env, NULL, "Offset must be a non-negative safe integer");
        return false;
      }
      off = (size_t)d;
      if (ADDON_UNLIKELY((double)off != d)) {
        napi_throw_range_error(env, NULL, "Offset must be an integer");
        return false;
      }
    }
  }

  if (ADDON_UNLIKELY(raw == NULL || off > byte_len || byte_len - off < width)) {
    napi_throw_range_error(env, NULL, "Output buffer is too small for digest at given offset");
    return false;
  }

  *out_ptr = (uint8_t *)raw + off;
  return true;
}

ADDON_NOINLINE bool addon_extract_long_string(napi_env env, napi_value str_val,
                                              uint8_t **out_heap, size_t *out_len) {
  size_t utf8_len = 0;
  size_t written = 0;
  uint8_t *buf;

  if (napi_get_value_string_utf8(env, str_val, NULL, 0u, &utf8_len) != napi_ok) {
    napi_throw_type_error(env, NULL, "Expected a string");
    return false;
  }
  if (utf8_len == 0u) {
    *out_heap = NULL;
    *out_len = 0u;
    return true;
  }
  buf = (uint8_t *)malloc(utf8_len + 1u);
  if (buf == NULL) {
    napi_throw_error(env, NULL, "Out of memory encoding UTF-8 string");
    return false;
  }
  if (napi_get_value_string_utf8(env, str_val, (char *)buf, utf8_len + 1u, &written) != napi_ok) {
    free(buf);
    napi_throw_error(env, NULL, "Failed to encode UTF-8 string");
    return false;
  }
  *out_heap = buf;
  *out_len = written;
  return true;
}

bool addon_extract_scratch(napi_env env, napi_value len_val,
                           const uint8_t **out_ptr, size_t *out_len) {
  uint32_t byte_len = 0;
  NapiEnvState *st;

  if (ADDON_UNLIKELY(napi_get_value_uint32(env, len_val, &byte_len) != napi_ok)) {
    napi_throw_type_error(env, NULL, "Invalid scratch byte length");
    return false;
  }
  st = addon_env_state_get(env);
  if (ADDON_UNLIKELY(st == NULL || st->str_scratch_ptr == NULL ||
                     (size_t)byte_len > st->str_scratch_cap)) {
    napi_throw_range_error(env, NULL, "Scratch byte length out of bounds");
    return false;
  }
  *out_ptr = (byte_len == 0u) ? (const uint8_t *)"" : st->str_scratch_ptr;
  *out_len = (size_t)byte_len;
  return true;
}
