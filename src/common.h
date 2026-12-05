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
   napi_ref sab_byte_length_getter; /* SharedArrayBuffer.prototype.byteLength */
   napi_ref ta_byte_length_getter;  /* %TypedArray%.prototype.byteLength */
   napi_ref uint8_array_ctor;
} AddonGlobals;

extern const char addon_hex_pairs[513];

/* ── Shared output & validation helpers ── */

static inline napi_value addon_make_hex(napi_env env, const uint8_t *canonical,
                                        size_t width) {
   char hex[32];
   size_t i;
   napi_value result = NULL;
   for (i = 0; i < width; i++) {
      const char *pair = &addon_hex_pairs[(size_t)canonical[i] * 2];
      hex[i * 2] = pair[0];
      hex[i * 2 + 1] = pair[1];
   }
   if (napi_create_string_latin1(env, hex, width * 2, &result) != napi_ok) {
      return NULL;
   }
   return result;
}

/* Validates uint32 seed: number, integer in [0, 0xFFFFFFFF]. */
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
      napi_throw_range_error(
          env, NULL, "Seed must be an integer in range 0..4294967295");
      return 0;
   }
   u = (uint32_t)d;
   if ((double)u != d) {
      napi_throw_range_error(
          env, NULL, "Seed must be an integer in range 0..4294967295");
      return 0;
   }
   *out = u;
   return 1;
}

/* Validates uint64 seed: BigInt in [0, 2^64-1] OR safe non-negative integer. */
static inline int addon_parse_seed64(napi_env env, napi_value val,
                                     uint64_t *out) {
   uint64_t u = 0;
   bool lossless = false;
   napi_valuetype vt;

   /* Fast path: JS withSeed normalizes valid seeds to BigInt once */
   if (napi_get_value_bigint_uint64(env, val, &u, &lossless) == napi_ok) {
      if (!lossless) {
         napi_throw_range_error(env, NULL,
                                "BigInt seed must be in range 0..2^64-1");
         return 0;
      }
      *out = u;
      return 1;
   }

   if (napi_typeof(env, val, &vt) != napi_ok) return 0;
   if (vt == napi_number) {
      double d;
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
   /* Initialize to sentinel -1 so Node 24.0-24.13.0 Float16Array cannot match */
   napi_typedarray_type ta_type = (napi_typedarray_type)-1;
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

/* Extracts a JS-owned ArrayBuffer backing a Hasher state with min_size check */
static inline int addon_extract_state_ab(napi_env env, napi_value ab_val,
                                         size_t min_size, void **out_ptr) {
   void *data = NULL;
   size_t byte_len = 0;
   if (napi_get_arraybuffer_info(env, ab_val, &data, &byte_len) != napi_ok ||
       byte_len < min_size || data == NULL) {
      napi_throw_type_error(env, NULL, "Invalid Hasher state buffer");
      return 0;
   }
   *out_ptr = data;
   return 1;
}

/* Extracts a validated private Uint8Array secret (>= 136 bytes) */
static inline int addon_extract_secret_u8(napi_env env, napi_value val,
                                          const uint8_t **out_ptr,
                                          size_t *out_len) {
   napi_typedarray_type ta_type = (napi_typedarray_type)-1;
   size_t len = 0;
   void *data = NULL;
   if (napi_get_typedarray_info(env, val, &ta_type, &len, &data, NULL, NULL) !=
           napi_ok ||
       ta_type != napi_uint8_array) {
      napi_throw_type_error(env, NULL, "Secret must be a Uint8Array");
      return 0;
   }
   if (len < 136) {
      napi_throw_range_error(env, NULL,
                             "Secret must be at least 136 bytes long");
      return 0;
   }
   *out_ptr = (const uint8_t *)data;
   *out_len = len;
   return 1;
}

/* Named algorithm callback table to avoid positional registration mistakes */
typedef struct {
   const char *algo_name;
   napi_callback hash;
   napi_callback hash_hex;
   napi_callback hash_into;
   napi_callback hash_seeded;
   napi_callback hash_hex_seeded;
   napi_callback hash_into_seeded;
   napi_callback hash_secret;      /* NULL for xxh32/xxh64 */
   napi_callback hash_hex_secret;  /* NULL for xxh32/xxh64 */
   napi_callback hash_into_secret; /* NULL for xxh32/xxh64 */
   napi_callback reset;
   napi_callback update;
   napi_callback digest;
   napi_callback digest_hex;
   napi_callback digest_into;
   napi_callback clone_state;      /* NULL for xxh32/xxh64 */
} AlgoSpec;

int addon_register_algorithm(napi_env env, napi_value exports,
                             const AlgoSpec *spec);

/* Per-algorithm module initializers */
int init_xxh32(napi_env env, napi_value exports);
int init_xxh64(napi_env env, napi_value exports);
int init_xxh3(napi_env env, napi_value exports);
int init_xxh128(napi_env env, napi_value exports);

#endif /* XXHASH_ADDON_COMMON_H_ */
