#include "napi/napi_common.h"

#include <math.h>
#include <stdlib.h>

static void napi_unlink_ctx(NapiEnvState *st, BoundContext *ctx) {
  if (ctx->env_prev != NULL) {
    ctx->env_prev->env_next = ctx->env_next;
  } else if (st->ctx_head == ctx) {
    st->ctx_head = ctx->env_next;
  }
  if (ctx->env_next != NULL) {
    ctx->env_next->env_prev = ctx->env_prev;
  }
  ctx->env_prev = NULL;
  ctx->env_next = NULL;
}

void napi_env_track_ctx(NapiEnvState *st, BoundContext *ctx) {
  ctx->env_state = st;
  ctx->env_prev = NULL;
  ctx->env_next = st->ctx_head;
  if (st->ctx_head != NULL) {
    st->ctx_head->env_prev = ctx;
  }
  st->ctx_head = ctx;
}

void napi_env_release_ctx(NapiEnvState *st, BoundContext *ctx) {
  if (ctx == NULL || st == NULL || st->cleaning_up) return;
  if (ctx->refcount > 1u) {
    ctx->refcount--;
    return;
  }
  napi_unlink_ctx(st, ctx);
  ctx->env_state = NULL;
  addon_free_aligned64(ctx);
}

static void napi_unlink_hasher(NapiEnvState *st, HasherImpl *h) {
  if (h->env_prev != NULL) {
    h->env_prev->env_next = h->env_next;
  } else if (st->hasher_head == h) {
    st->hasher_head = h->env_next;
  }
  if (h->env_next != NULL) {
    h->env_next->env_prev = h->env_prev;
  }
  h->env_prev = NULL;
  h->env_next = NULL;
}

void napi_env_track_hasher(NapiEnvState *st, HasherImpl *h) {
  h->env_state = st;
  h->env_prev = NULL;
  h->env_next = st->hasher_head;
  if (st->hasher_head != NULL) {
    st->hasher_head->env_prev = h;
  }
  st->hasher_head = h;
}

void napi_env_destroy_hasher(NapiEnvState *st, HasherImpl *h) {
  BoundContext *ctx;
  if (h == NULL || st == NULL || st->cleaning_up || h->freed) return;
  h->freed = 1;
  napi_unlink_hasher(st, h);
  ctx = h->ctx;
  h->ctx = NULL;
  addon_free_aligned64(h);
  if (ctx != NULL) {
    napi_env_release_ctx(st, ctx);
  }
}

void napi_env_cleanup(napi_env env, void *data, void *hint) {
  NapiEnvState *st = (NapiEnvState *)data;
  (void)hint;
  if (st == NULL) return;
  st->cleaning_up = 1;

  while (st->hasher_head != NULL) {
    HasherImpl *h = st->hasher_head;
    st->hasher_head = h->env_next;
    addon_free_aligned64(h);
  }
  while (st->ctx_head != NULL) {
    BoundContext *ctx = st->ctx_head;
    st->ctx_head = ctx->env_next;
    addon_free_aligned64(ctx);
  }

  if (st->bytes_pool_ref != NULL) {
    napi_delete_reference(env, st->bytes_pool_ref);
  }
  if (st->str_scratch_ref != NULL) {
    napi_delete_reference(env, st->str_scratch_ref);
  }
  if (st->sab_byte_length_getter != NULL) {
    napi_delete_reference(env, st->sab_byte_length_getter);
  }
  if (st->uint8_array_ctor != NULL) {
    napi_delete_reference(env, st->uint8_array_ctor);
  }

  free(st);
}

ADDON_NOINLINE int napi_check_view_not_detached(napi_env env, napi_value val) {
  napi_value backing = NULL;
  bool detached = false;
  if (napi_get_typedarray_info(env, val, NULL, NULL, NULL, &backing, NULL) == napi_ok ||
      napi_get_dataview_info(env, val, NULL, NULL, &backing, NULL) == napi_ok) {
    if (backing != NULL &&
        napi_is_detached_arraybuffer(env, backing, &detached) == napi_ok &&
        detached) {
      napi_throw_type_error(env, NULL, "Cannot use a detached ArrayBuffer");
      return 0;
    }
  }
  return 1;
}

ADDON_NOINLINE int napi_extract_binary_slow(
    napi_env env,
    napi_value val,
    const uint8_t **out_data,
    size_t *out_len,
    const char *err_msg) {
  void *raw = NULL;
  size_t blen = 0;
  NapiEnvState *st = NULL;

  /* DataView (required for runtimes like Deno where napi_get_buffer_info only accepts TypedArrays) */
  {
    bool is_dv = false;
    if (napi_is_dataview(env, val, &is_dv) == napi_ok && is_dv) {
      napi_value backing = NULL;
      size_t byte_offset = 0;
      if (napi_get_dataview_info(env, val, &blen, &raw, &backing, &byte_offset) == napi_ok) {
        if (blen == 0u) {
          bool detached = false;
          if (backing != NULL &&
              napi_is_detached_arraybuffer(env, backing, &detached) == napi_ok &&
              detached) {
            napi_throw_type_error(env, NULL, "Cannot use a detached ArrayBuffer");
            return 0;
          }
          *out_data = (const uint8_t *)"";
          *out_len = 0u;
          return 1;
        }
        *out_data = (const uint8_t *)raw;
        *out_len = blen;
        return 1;
      }
    }
  }

  /* ArrayBuffer (and SharedArrayBuffer directly on Node 24+) */
  if (napi_get_arraybuffer_info(env, val, &raw, &blen) == napi_ok) {
    if (blen == 0u) {
      bool detached = false;
      if (napi_is_detached_arraybuffer(env, val, &detached) == napi_ok && detached) {
        napi_throw_type_error(env, NULL, "Cannot use a detached ArrayBuffer");
        return 0;
      }
      *out_data = (const uint8_t *)"";
      *out_len = 0u;
      return 1;
    }
    *out_data = (const uint8_t *)raw;
    *out_len = blen;
    return 1;
  }

  /* Portable SharedArrayBuffer fallback (Node 20/22): brand-checked getter */
  if (napi_get_instance_data(env, (void **)&st) == napi_ok &&
      st != NULL &&
      st->sab_byte_length_getter != NULL &&
      st->uint8_array_ctor != NULL) {
    napi_value getter = NULL;
    napi_value ignored = NULL;
    if (napi_get_reference_value(env, st->sab_byte_length_getter, &getter) == napi_ok) {
      napi_status brand = napi_call_function(env, val, getter, 0, NULL, &ignored);
      if (brand == napi_ok) {
        napi_value u8_ctor = NULL;
        napi_value view = NULL;
        if (napi_get_reference_value(env, st->uint8_array_ctor, &u8_ctor) == napi_ok &&
            napi_new_instance(env, u8_ctor, 1, &val, &view) == napi_ok &&
            napi_get_buffer_info(env, view, &raw, &blen) == napi_ok) {
          *out_data = blen > 0u ? (const uint8_t *)raw : (const uint8_t *)"";
          *out_len = blen;
          return 1;
        }
        return 0;
      }
      if (brand == napi_pending_exception) {
        napi_value exc = NULL;
        napi_get_and_clear_last_exception(env, &exc);
      }
    }
  }

  napi_throw_type_error(env, NULL, err_msg);
  return 0;
}

int napi_extract_writable_u8(
    napi_env env,
    napi_value out_val,
    napi_value offset_val,
    size_t required_bytes,
    uint8_t **out_ptr) {
  napi_typedarray_type ta_type = napi_int8_array;
  size_t elem_len = 0;
  void *data = NULL;
  napi_value backing = NULL;
  double offset_d = 0.0;
  size_t offset = 0;
  bool is_ta = false;
  bool detached = false;

  if (ADDON_UNLIKELY(
          napi_is_typedarray(env, out_val, &is_ta) != napi_ok || !is_ta)) {
    napi_throw_type_error(env, NULL, "out must be a Uint8Array or Buffer");
    return 0;
  }
  if (ADDON_UNLIKELY(
          napi_get_typedarray_info(
              env, out_val, &ta_type, &elem_len, &data, &backing, NULL) != napi_ok ||
          ta_type != napi_uint8_array)) {
    napi_throw_type_error(env, NULL, "out must be a Uint8Array or Buffer");
    return 0;
  }
  if (ADDON_UNLIKELY(
          elem_len == 0u && backing != NULL &&
          napi_is_detached_arraybuffer(env, backing, &detached) == napi_ok &&
          detached)) {
    napi_throw_type_error(env, NULL, "Cannot write into a detached ArrayBuffer");
    return 0;
  }
  if (ADDON_UNLIKELY(napi_get_value_double(env, offset_val, &offset_d) != napi_ok)) {
    napi_throw_type_error(env, NULL, "offset must be a non-negative integer");
    return 0;
  }
  if (ADDON_UNLIKELY(
          offset_d < 0.0 || offset_d > (double)elem_len)) {
    napi_throw_range_error(env, NULL, "Output buffer is too small for digest at given offset");
    return 0;
  }
  offset = (size_t)offset_d;
  if (ADDON_UNLIKELY(elem_len - offset < required_bytes)) {
    napi_throw_range_error(env, NULL, "Output buffer is too small for digest at given offset");
    return 0;
  }
  *out_ptr = (uint8_t *)data + offset;
  return 1;
}

int napi_extract_seed32(napi_env env, napi_value val, uint32_t *out_seed) {
  napi_valuetype t = napi_undefined;
  double d = 0.0;
  if (napi_typeof(env, val, &t) != napi_ok || t != napi_number) {
    napi_throw_type_error(env, NULL, "XXH32 seed must be a 32-bit unsigned integer");
    return 0;
  }
  if (napi_get_value_double(env, val, &d) != napi_ok ||
      !isfinite(d) || d < 0.0 || d > 4294967295.0 || floor(d) != d) {
    napi_throw_range_error(env, NULL, "XXH32 seed must be an integer in [0, 0xFFFFFFFF]");
    return 0;
  }
  *out_seed = (uint32_t)d;
  return 1;
}

int napi_extract_seed64(napi_env env, napi_value val, uint64_t *out_seed) {
  napi_valuetype t = napi_undefined;
  if (napi_typeof(env, val, &t) != napi_ok) {
    napi_throw_type_error(env, NULL, "Seed must be a non-negative safe integer or BigInt");
    return 0;
  }
  if (t == napi_bigint) {
    bool lossless = false;
    uint64_t v = 0;
    if (napi_get_value_bigint_uint64(env, val, &v, &lossless) != napi_ok || !lossless) {
      napi_throw_range_error(env, NULL, "Seed must be a 64-bit unsigned integer (0..2^64-1)");
      return 0;
    }
    *out_seed = v;
    return 1;
  }
  if (t == napi_number) {
    double d = 0.0;
    if (napi_get_value_double(env, val, &d) != napi_ok ||
        !isfinite(d) || d < 0.0 || d > 9007199254740991.0 || floor(d) != d) {
      napi_throw_range_error(env, NULL, "Seed number must be a non-negative safe integer");
      return 0;
    }
    *out_seed = (uint64_t)d;
    return 1;
  }
  napi_throw_type_error(env, NULL, "Seed must be a non-negative safe integer or BigInt");
  return 0;
}

ADDON_NOINLINE int napi_extract_long_string(
    napi_env env, napi_value val, uint8_t **out_heap, size_t *out_len) {
  size_t full_len = 0;
  size_t written = 0;
  uint8_t *buf;
  if (napi_get_value_string_utf8(env, val, NULL, 0, &full_len) != napi_ok) {
    napi_throw_type_error(env, NULL, "Expected string input");
    return 0;
  }
  if (full_len == 0u) {
    *out_heap = NULL;
    *out_len = 0u;
    return 1;
  }
  buf = (uint8_t *)malloc(full_len + 1u);
  if (ADDON_UNLIKELY(buf == NULL)) {
    napi_throw_error(env, NULL, "Out of memory encoding UTF-8 string");
    return 0;
  }
  if (napi_get_value_string_utf8(env, val, (char *)buf, full_len + 1u, &written) != napi_ok) {
    free(buf);
    return 0;
  }
  *out_heap = buf;
  *out_len = written;
  return 1;
}
