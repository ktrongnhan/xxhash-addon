#include "input.h"
#include "xxh_include.h"

static inline int xxh32_extract_state(napi_env env, napi_value ab_val,
                                      XXH32_state_t **out_state,
                                      int check_bounds) {
   void *raw = NULL;
   XXH32_state_t *st;
   if (!addon_extract_state_ab(env, ab_val, sizeof(XXH32_state_t), &raw)) {
      return 0;
   }
   st = (XXH32_state_t *)raw;
   if (check_bounds && st->bufferedSize >= 16u) {
      napi_throw_range_error(env, NULL, "Corrupted XXH32 hasher state");
      return 0;
   }
   *out_state = st;
   return 1;
}

/* ── One-shot helpers ── */

static inline napi_value xxh32_one_int(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = seeded ? 3 : 2;
   napi_value args[3];
   uint32_t seed = 0;
   InputSlice slice;
   XXH32_hash_t sum;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (seeded) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input and seed arguments");
         return NULL;
      }
      if (!addon_parse_seed32(env, args[1], &seed)) return NULL;
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      if (argc >= 3 && !addon_apply_slice_len(env, args[2], &slice)) {
         addon_release_input(&slice);
         return NULL;
      }
   } else {
      if (argc < 1) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      if (argc >= 2 && !addon_apply_slice_len(env, args[1], &slice)) {
         addon_release_input(&slice);
         return NULL;
      }
   }

   sum = XXH32(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   if (napi_create_uint32(env, sum, &result) != napi_ok) return NULL;
   return result;
}

static inline napi_value xxh32_one_hex(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = seeded ? 3 : 2;
   napi_value args[3];
   uint32_t seed = 0;
   InputSlice slice;
   XXH32_hash_t sum;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (seeded) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input and seed arguments");
         return NULL;
      }
      if (!addon_parse_seed32(env, args[1], &seed)) return NULL;
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      if (argc >= 3 && !addon_apply_slice_len(env, args[2], &slice)) {
         addon_release_input(&slice);
         return NULL;
      }
   } else {
      if (argc < 1) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      if (argc >= 2 && !addon_apply_slice_len(env, args[1], &slice)) {
         addon_release_input(&slice);
         return NULL;
      }
   }

   sum = XXH32(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   XXH32_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh32_one_into(napi_env env, napi_callback_info info,
                                        int seeded) {
   size_t argc = seeded ? 5 : 4;
   napi_value args[5];
   uint32_t seed = 0;
   size_t out_idx = seeded ? 2 : 1;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH32_hash_t sum;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < out_idx + 1) {
      napi_throw_type_error(env, NULL, "Expected input and output arguments");
      return NULL;
   }
   if (seeded && !addon_parse_seed32(env, args[1], &seed)) return NULL;

   /* Extract and hash input BEFORE acquiring out_ptr so no JS can invalidate out_ptr */
   if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
   if (argc >= out_idx + 3 &&
       !addon_apply_slice_len(env, args[out_idx + 2], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }
   sum = XXH32(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   if (!addon_extract_into_target(
           env, args[out_idx], argc >= out_idx + 2,
           argc >= out_idx + 2 ? args[out_idx + 1] : NULL,
           sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH32_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[out_idx];
}

static napi_value xxh32_default_hash(napi_env env, napi_callback_info info) {
   return xxh32_one_int(env, info, 0);
}
static napi_value xxh32_default_hex(napi_env env, napi_callback_info info) {
   return xxh32_one_hex(env, info, 0);
}
static napi_value xxh32_default_into(napi_env env, napi_callback_info info) {
   return xxh32_one_into(env, info, 0);
}
static napi_value xxh32_seeded_hash(napi_env env, napi_callback_info info) {
   return xxh32_one_int(env, info, 1);
}
static napi_value xxh32_seeded_hex(napi_env env, napi_callback_info info) {
   return xxh32_one_hex(env, info, 1);
}
static napi_value xxh32_seeded_into(napi_env env, napi_callback_info info) {
   return xxh32_one_into(env, info, 1);
}

/* ── Streaming state operations (ArrayBuffer-backed) ── */

static napi_value xxh32_state_reset(napi_env env, napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   XXH32_state_t *st = NULL;
   uint32_t seed = 0;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected state buffer");
      return NULL;
   }
   if (!xxh32_extract_state(env, args[0], &st, 0)) return NULL;
   if (argc >= 2) {
      napi_valuetype vt;
      if (napi_typeof(env, args[1], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && !addon_parse_seed32(env, args[1], &seed)) {
         return NULL;
      }
   }
   if (XXH32_reset(st, seed) != XXH_OK) {
      napi_throw_error(env, NULL, "xxHash32 reset failed");
      return NULL;
   }
   return NULL;
}

static napi_value xxh32_state_update(napi_env env, napi_callback_info info) {
   size_t argc = 3;
   napi_value args[3];
   XXH32_state_t *st = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected state and input arguments");
      return NULL;
   }
   if (!xxh32_extract_state(env, args[0], &st, 1)) return NULL;
   if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
   if (argc >= 3 && !addon_apply_slice_len(env, args[2], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }

   {
      /* Stage 48B state on stack so compiler proves non-aliasing with input */
      XXH32_state_t local = *st;
      XXH32_update(&local, slice.ptr, slice.len);
      *st = local;
   }
   addon_release_input(&slice);
   return NULL;
}

static napi_value xxh32_state_digest(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   XXH32_state_t *st = NULL;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1 || !xxh32_extract_state(env, arg, &st, 1)) return NULL;
   if (napi_create_uint32(env, XXH32_digest(st), &result) != napi_ok) {
      return NULL;
   }
   return result;
}

static napi_value xxh32_state_digest_hex(napi_env env,
                                         napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   XXH32_state_t *st = NULL;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1 || !xxh32_extract_state(env, arg, &st, 1)) return NULL;
   XXH32_canonicalFromHash(&canonical, XXH32_digest(st));
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh32_state_digest_into(napi_env env,
                                          napi_callback_info info) {
   size_t argc = 3;
   napi_value args[3];
   XXH32_state_t *st = NULL;
   uint8_t *out_ptr = NULL;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected state and output arguments");
      return NULL;
   }
   if (!xxh32_extract_state(env, args[0], &st, 1)) return NULL;
   if (!addon_extract_into_target(env, args[1], argc >= 3,
                                  argc >= 3 ? args[2] : NULL,
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH32_canonicalFromHash(&canonical, XXH32_digest(st));
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[1];
}

int init_xxh32(napi_env env, napi_value exports) {
   static const AlgoSpec spec = {
       "xxh32",
       xxh32_default_hash,
       xxh32_default_hex,
       xxh32_default_into,
       xxh32_seeded_hash,
       xxh32_seeded_hex,
       xxh32_seeded_into,
       NULL,
       NULL,
       NULL,
       xxh32_state_reset,
       xxh32_state_update,
       xxh32_state_digest,
       xxh32_state_digest_hex,
       xxh32_state_digest_into,
       NULL,
   };
   return addon_register_algorithm(env, exports, &spec);
}
