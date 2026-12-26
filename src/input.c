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

typedef struct addon_str_scratch addon_str_scratch_t;
typedef struct addon_instance addon_instance_t;

struct addon_str_scratch {
  addon_str_scratch_t *next;
  const uint8_t *token_ptr;
  const uint8_t *buf_ptr;
  size_t buf_cap;
};

struct addon_instance {
  addon_str_scratch_t *head;
};

static addon_str_scratch_t *find_str_scratch(addon_instance_t *inst, const void *tok_raw) {
  addon_str_scratch_t *cur;
  for (cur = inst->head; cur != NULL; cur = cur->next) {
    if (ADDON_LIKELY(cur->token_ptr == tok_raw)) {
      return cur;
    }
  }
  return NULL;
}

static void addon_finalize_instance(napi_env env, void *data, void *hint) {
  addon_instance_t *inst = (addon_instance_t *)data;
  addon_str_scratch_t *cur;
  (void)env;
  (void)hint;
  if (inst == NULL) {
    return;
  }
  cur = inst->head;
  while (cur != NULL) {
    addon_str_scratch_t *next = cur->next;
    free(cur);
    cur = next;
  }
  free(inst);
}

static napi_value bind_str_scratch(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  addon_instance_t *inst = NULL;
  bool is_buf = false;
  void *buf_raw = NULL;
  size_t buf_cap = 0;
  bool is_ab = false;
  void *tok_raw = NULL;
  size_t tok_len = 0;
  addon_str_scratch_t *sc = NULL;

  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 2u ||
      napi_get_instance_data(env, (void **)&inst) != napi_ok || inst == NULL) {
    napi_throw_type_error(env, NULL, "Invalid internal scratch binding");
    return NULL;
  }
  if (napi_is_buffer(env, args[0], &is_buf) != napi_ok || !is_buf ||
      napi_get_buffer_info(env, args[0], &buf_raw, &buf_cap) != napi_ok ||
      buf_raw == NULL || buf_cap == 0u) {
    napi_throw_type_error(env, NULL, "Invalid internal scratch buffer");
    return NULL;
  }
  if (napi_is_arraybuffer(env, args[1], &is_ab) != napi_ok || !is_ab ||
      napi_get_arraybuffer_info(env, args[1], &tok_raw, &tok_len) != napi_ok ||
      tok_raw == NULL || tok_len < sizeof(uint32_t)) {
    napi_throw_type_error(env, NULL, "Invalid internal scratch token");
    return NULL;
  }

  sc = find_str_scratch(inst, tok_raw);
  if (sc != NULL) {
    sc->buf_ptr = (const uint8_t *)buf_raw;
    sc->buf_cap = buf_cap;
    return args[1];
  }

  sc = (addon_str_scratch_t *)calloc(1u, sizeof(addon_str_scratch_t));
  if (sc == NULL) {
    napi_throw_error(env, NULL, "Out of memory allocating internal scratch");
    return NULL;
  }
  sc->token_ptr = (const uint8_t *)tok_raw;
  sc->buf_ptr = (const uint8_t *)buf_raw;
  sc->buf_cap = buf_cap;
  sc->next = inst->head;
  inst->head = sc;
  return args[1];
}

bool addon_register_str_scratch(napi_env env, napi_value exports) {
  static const napi_property_descriptor desc = {
      "bindStrScratch", NULL, bind_str_scratch, NULL, NULL, NULL, napi_default, NULL};
  addon_instance_t *inst = (addon_instance_t *)calloc(1u, sizeof(addon_instance_t));
  if (inst == NULL) {
    return false;
  }
  if (napi_set_instance_data(env, inst, addon_finalize_instance, NULL) != napi_ok) {
    free(inst);
    return false;
  }
  return napi_define_properties(env, exports, 1u, &desc) == napi_ok;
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
  bool ok = false;
  void *raw = NULL;
  size_t len = 0;
  if (ADDON_LIKELY(napi_is_arraybuffer(env, val, &ok) == napi_ok && ok &&
                   napi_get_arraybuffer_info(env, val, &raw, &len) == napi_ok)) {
    if (ADDON_LIKELY(raw != NULL)) {
      addon_instance_t *inst = NULL;
      if (ADDON_LIKELY(napi_get_instance_data(env, (void **)&inst) == napi_ok && inst != NULL)) {
        const addon_str_scratch_t *sc = find_str_scratch(inst, raw);
        if (ADDON_LIKELY(sc != NULL)) {
          uint32_t len32 = 0;
          memcpy(&len32, sc->token_ptr, sizeof(len32));
          if (ADDON_LIKELY((size_t)len32 <= sc->buf_cap)) {
            return finalize_binary_ptr(env, (void *)sc->buf_ptr, (size_t)len32, out_ptr, out_len);
          }
          napi_throw_range_error(env, NULL, "Internal scratch slice length out of bounds");
          return false;
        }
      }
    }
    return finalize_binary_ptr(env, raw, len, out_ptr, out_len);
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
