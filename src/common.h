#ifndef XXHASH_ADDON_COMMON_H_
#define XXHASH_ADDON_COMMON_H_

#define NAPI_VERSION 8
#include <node_api.h>

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/*
 * Global state per Node.js environment (stored via napi_set_instance_data)
 * so the addon is fully safe in worker_threads and multiple environments.
 */
typedef struct {
   napi_ref shared_array_buffer_ctor; /* NULL if SharedArrayBuffer is absent */
   napi_ref uint8_array_ctor;
   napi_ref hasher_ctor_xxh32;
   napi_ref hasher_ctor_xxh64;
   napi_ref hasher_ctor_xxh3;
   napi_ref hasher_ctor_xxh128;
   int constructing_hasher;
} AddonGlobals;

extern const char addon_hex_pairs[513];

/* Unique napi_type_tag values for each Hasher class to prevent cross-class unwrap */
extern const napi_type_tag XXH32_HASHER_TAG;
extern const napi_type_tag XXH64_HASHER_TAG;
extern const napi_type_tag XXH3_HASHER_TAG;
extern const napi_type_tag XXH128_HASHER_TAG;

/* ── Shared output & validation helpers ── */

static inline napi_value addon_make_hex(napi_env env, const uint8_t *canonical,
                                        size_t width) {
   char hex[32];
   size_t i;
   napi_value result = NULL;
   for (i = 0; i < width; i++) {
      const char *pair = addon_hex_pairs + ((size_t)canonical[i] << 1);
      hex[2 * i] = pair[0];
      hex[2 * i + 1] = pair[1];
   }
   if (napi_create_string_latin1(env, hex, width << 1, &result) != napi_ok) {
      return NULL;
   }
   return result;
}

static inline int addon_parse_seed32(napi_env env, napi_value val,
                                     uint32_t *out) {
   napi_valuetype vt;
   double d;
   uint32_t u;
   if (napi_typeof(env, val, &vt) != napi_ok) return 0;
   if (vt != napi_number) {
      napi_throw_type_error(env, NULL, "Seed must be a number");
      return 0;
   }
   if (napi_get_value_double(env, val, &d) != napi_ok) return 0;
   if (!(d >= 0.0 && d <= 4294967295.0)) {
      napi_throw_range_error(env, NULL,
                             "Seed must be an integer in [0, 0xFFFFFFFF]");
      return 0;
   }
   u = (uint32_t)d;
   if ((double)u != d) {
      napi_throw_range_error(env, NULL,
                             "Seed must be an integer in [0, 0xFFFFFFFF]");
      return 0;
   }
   *out = u;
   return 1;
}

static inline int addon_parse_seed64(napi_env env, napi_value val,
                                     uint64_t *out) {
   napi_valuetype vt;
   if (napi_typeof(env, val, &vt) != napi_ok) return 0;
   if (vt == napi_bigint) {
      bool lossless = false;
      uint64_t u = 0;
      if (napi_get_value_bigint_uint64(env, val, &u, &lossless) != napi_ok) {
         return 0;
      }
      if (!lossless) {
         napi_throw_range_error(
             env, NULL, "Seed must be an integer in [0n, 0xFFFFFFFFFFFFFFFFn]");
         return 0;
      }
      *out = u;
      return 1;
   }
   if (vt == napi_number) {
      double d;
      uint64_t u;
      if (napi_get_value_double(env, val, &d) != napi_ok) return 0;
      if (!(d >= 0.0 && d <= 9007199254740991.0)) {
         napi_throw_range_error(
             env, NULL,
             "Numeric seed must be a safe non-negative integer (0..2^53-1)");
         return 0;
      }
      u = (uint64_t)d;
      if ((double)u != d) {
         napi_throw_range_error(
             env, NULL,
             "Numeric seed must be a safe non-negative integer (0..2^53-1)");
         return 0;
      }
      *out = u;
      return 1;
   }
   napi_throw_type_error(env, NULL, "Seed must be a bigint or number");
   return 0;
}

/*
 * Validates output Uint8Array and optional offset for hashInto / digestInto.
 * On success writes destination pointer to *out_ptr and returns 1.
 */
static inline int addon_extract_into_target(napi_env env, napi_value target_val,
                                            int has_offset,
                                            napi_value offset_val, size_t width,
                                            uint8_t **out_ptr) {
   napi_typedarray_type ta_type;
   size_t out_len = 0;
   void *raw_ptr = NULL;
   size_t offset = 0;

   if (napi_get_typedarray_info(env, target_val, &ta_type, &out_len, &raw_ptr,
                                NULL, NULL) != napi_ok ||
       ta_type != napi_uint8_array) {
      napi_throw_type_error(env, NULL, "Output must be a Uint8Array or Buffer");
      return 0;
   }

   if (out_len == 0) {
      /* Check if detached so detached ArrayBuffer throws TypeError, not RangeError */
      napi_value backing = NULL;
      bool detached = false;
      if (napi_get_typedarray_info(env, target_val, NULL, NULL, NULL, &backing,
                                   NULL) == napi_ok &&
          napi_is_detached_arraybuffer(env, backing, &detached) == napi_ok &&
          detached) {
         napi_throw_type_error(env, NULL,
                               "Output Uint8Array has a detached ArrayBuffer");
         return 0;
      }
   }

   if (has_offset) {
      napi_valuetype vt;
      if (napi_typeof(env, offset_val, &vt) != napi_ok) return 0;
      if (vt != napi_undefined) {
         double d;
         uint64_t u;
         if (vt != napi_number) {
            napi_throw_type_error(env, NULL, "Offset must be a number");
            return 0;
         }
         if (napi_get_value_double(env, offset_val, &d) != napi_ok) return 0;
         if (!(d >= 0.0 && d <= 9007199254740991.0)) {
            napi_throw_range_error(env, NULL,
                                   "Offset must be a non-negative integer");
            return 0;
         }
         u = (uint64_t)d;
         if ((double)u != d) {
            napi_throw_range_error(env, NULL,
                                   "Offset must be a non-negative integer");
            return 0;
         }
         if (u > (uint64_t)out_len) {
            napi_throw_range_error(env, NULL,
                                   "Output buffer is too small for digest");
            return 0;
         }
         offset = (size_t)u;
      }
   }

   if (out_len - offset < width) {
      napi_throw_range_error(env, NULL,
                             "Output buffer is too small for digest");
      return 0;
   }

   *out_ptr = (uint8_t *)raw_ptr + offset;
   return 1;
}

/* Helper to create a native function with optional data + finalizer */
static inline napi_value addon_create_fn(napi_env env, const char *name,
                                         napi_callback cb, void *data,
                                         napi_finalize finalize_cb) {
   napi_value fn = NULL;
   if (napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, data, &fn) !=
       napi_ok) {
      return NULL;
   }
   if (finalize_cb != NULL && data != NULL) {
      if (napi_add_finalizer(env, fn, data, finalize_cb, NULL, NULL) !=
          napi_ok) {
         return NULL;
      }
   }
   return fn;
}

/* Helper to unwrap a tagged Hasher instance safely */
static inline int addon_unwrap_hasher(napi_env env, napi_value jsthis,
                                      const napi_type_tag *tag, void **out) {
   bool match = false;
   if (napi_check_object_type_tag(env, jsthis, tag, &match) != napi_ok ||
       !match) {
      napi_throw_type_error(env, NULL, "Invalid Hasher receiver");
      return 0;
   }
   if (napi_unwrap(env, jsthis, out) != napi_ok || *out == NULL) {
      napi_throw_type_error(env, NULL, "Invalid Hasher receiver");
      return 0;
   }
   return 1;
}

/* Instantiate a tagged Hasher object using a cached constructor ref */
napi_value addon_new_hasher_object(napi_env env, napi_ref ctor_ref,
                                   void *native_obj, napi_finalize finalizer,
                                   const napi_type_tag *tag);

/* Per-algorithm module initializers */
int init_xxh32(napi_env env, napi_value exports, AddonGlobals *globals);
int init_xxh64(napi_env env, napi_value exports, AddonGlobals *globals);
int init_xxh3(napi_env env, napi_value exports, AddonGlobals *globals);
int init_xxh128(napi_env env, napi_value exports, AddonGlobals *globals);

#endif /* XXHASH_ADDON_COMMON_H_ */
