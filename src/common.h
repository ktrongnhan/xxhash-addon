#ifndef XXHASH_ADDON_COMMON_H_
#define XXHASH_ADDON_COMMON_H_

#define NAPI_VERSION 8
#include <node_api.h>

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* Disjoint magic IDs stored as first field of every wrapped native struct */
#define ALGO_MAGIC_XXH32 0x58333201u
#define ALGO_MAGIC_XXH64 0x58363402u
#define ALGO_MAGIC_XXH3 0x58330003u
#define ALGO_MAGIC_XXH128 0x58313204u

#define CFG_MAGIC_XXH32 0x43333211u
#define CFG_MAGIC_XXH64 0x43363412u
#define CFG_MAGIC_XXH3 0x43330013u
#define CFG_MAGIC_XXH128 0x43313214u

typedef struct {
   uint32_t magic;
} HasherHeader;

/*
 * Global state per Node.js environment (stored via napi_set_instance_data)
 * so the addon is fully safe in worker_threads and multiple environments.
 */
typedef struct {
   napi_ref sab_byte_length_getter; /* SharedArrayBuffer.prototype.byteLength getter */
   napi_ref uint8_array_ctor;
   napi_ref hasher_ctor_xxh32;
   napi_ref hasher_ctor_xxh64;
   napi_ref hasher_ctor_xxh3;
   napi_ref hasher_ctor_xxh128;
   int constructing_hasher;
} AddonGlobals;

extern const char addon_hex_pairs[513];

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
 * Must be called AFTER input extraction so no JS executes between acquiring
 * out_ptr and memcpy().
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

/* Fast Hasher unwrap using single napi_unwrap + magic header check (no napi_check_object_type_tag) */
static inline int addon_unwrap_hasher(napi_env env, napi_value jsthis,
                                      uint32_t expected_magic, void **out) {
   void *ptr = NULL;
   if (napi_unwrap(env, jsthis, &ptr) != napi_ok || ptr == NULL ||
       ((const HasherHeader *)ptr)->magic != expected_magic) {
      napi_throw_type_error(env, NULL, "Invalid Hasher receiver");
      return 0;
   }
   *out = ptr;
   return 1;
}

/* Unwrap a native config pointer and verify algorithm ownership via magic ID */
static inline int addon_get_bound_cfg(napi_env env, napi_value handle_val,
                                      uint32_t expected_magic,
                                      void **out_cfg) {
   void *ptr = NULL;
   if (napi_unwrap(env, handle_val, &ptr) != napi_ok || ptr == NULL ||
       ((const HasherHeader *)ptr)->magic != expected_magic) {
      napi_throw_type_error(env, NULL, "Invalid bound config");
      return 0;
   }
   *out_cfg = ptr;
   return 1;
}

/* Shared Hasher constructor, class/namespace registration, and bound-config builder (src/addon.c) */
napi_value addon_hasher_ctor(napi_env env, napi_callback_info info);

napi_value addon_new_hasher_object(napi_env env, napi_ref ctor_ref,
                                   void *native_obj, napi_finalize finalizer);

int addon_register_algorithm(napi_env env, napi_value exports,
                             const char *algo_name, const char *class_name,
                             uint32_t byte_length, napi_ref *out_ctor_ref,
                             napi_callback cb_hash, napi_callback cb_hex,
                             napi_callback cb_into, napi_callback cb_create,
                             napi_callback cb_bound_hash,
                             napi_callback cb_bound_hex,
                             napi_callback cb_bound_into,
                             napi_callback cb_bound_create,
                             napi_callback cb_with_seed,
                             napi_callback cb_with_secret,
                             napi_callback cb_update, napi_callback cb_digest,
                             napi_callback cb_digest_hex,
                             napi_callback cb_digest_into,
                             napi_callback cb_reset, napi_callback cb_clone);

napi_value addon_create_bound_cfg(napi_env env, void *cfg, uint32_t *refcount,
                                  napi_finalize finalizer);

/* Per-algorithm module initializers */
int init_xxh32(napi_env env, napi_value exports, AddonGlobals *globals);
int init_xxh64(napi_env env, napi_value exports, AddonGlobals *globals);
int init_xxh3(napi_env env, napi_value exports, AddonGlobals *globals);
int init_xxh128(napi_env env, napi_value exports, AddonGlobals *globals);

#endif /* XXHASH_ADDON_COMMON_H_ */
