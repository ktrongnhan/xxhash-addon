#include "input.h"
#include "xxh_include.h"

static inline int xxh64_extract_state(napi_env env, napi_value ab_val,
                                      XXH64_state_t **out_state,
                                      int check_bounds) {
   void *raw = NULL;
   XXH64_state_t *st;
   if (!addon_extract_state_ab(env, ab_val, sizeof(XXH64_state_t), &raw)) {
      return 0;
   }
   st = (XXH64_state_t *)raw;
   if (check_bounds && st->bufferedSize >= 32u) {
      napi_throw_range_error(env, NULL, "Corrupted XXH64 hasher state");
      return 0;
   }
   *out_state = st;
   return 1;
}

/* ── One-shot helpers ── */

static inline napi_value xxh64_one_int(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = seeded ? 3 : 2;
   napi_value args[3];
   uint64_t seed = 0;
   InputSlice slice;
   XXH64_hash_t sum;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (seeded) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input and seed arguments");
         return NULL;
      }
      if (!addon_parse_seed64(env, args[1], &seed)) return NULL;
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

   sum = XXH64(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   if (napi_create_bigint_uint64(env, sum, &result) != napi_ok) return NULL;
   return result;
}

static inline napi_value xxh64_one_hex(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = seeded ? 3 : 2;
   napi_value args[3];
   uint64_t seed = 0;
   InputSlice slice;
   XXH64_hash_t sum;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (seeded) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input and seed arguments");
         return NULL;
      }
      if (!addon_parse_seed64(env, args[1], &seed)) return NULL;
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

   sum = XXH64(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   XXH64_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh64_one_into(napi_env env, napi_callback_info info,
                                        int seeded) {
   size_t argc = seeded ? 5 : 4;
   napi_value args[5];
   uint64_t seed = 0;
   size_t out_idx = seeded ? 2 : 1;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH64_hash_t sum;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < out_idx + 1) {
      napi_throw_type_error(env, NULL, "Expected input and output arguments");
      return NULL;
   }
   if (seeded && !addon_parse_seed64(env, args[1], &seed)) return NULL;

   if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
   if (argc >= out_idx + 3 &&
       !addon_apply_slice_len(env, args[out_idx + 2], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }
   sum = XXH64(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   if (!addon_extract_into_target(
           env, args[out_idx], argc >= out_idx + 2,
           argc >= out_idx + 2 ? args[out_idx + 1] : NULL,
           sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH64_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[out_idx];
}

static napi_value xxh64_default_hash(napi_env env, napi_callback_info info) {
   return xxh64_one_int(env, info, 0);
}
static napi_value xxh64_default_hex(napi_env env, napi_callback_info info) {
   return xxh64_one_hex(env, info, 0);
}
static napi_value xxh64_default_into(napi_env env, napi_callback_info info) {
   return xxh64_one_into(env, info, 0);
}
static napi_value xxh64_seeded_hash(napi_env env, napi_callback_info info) {
   return xxh64_one_int(env, info, 1);
}
static napi_value xxh64_seeded_hex(napi_env env, napi_callback_info info) {
   return xxh64_one_hex(env, info, 1);
}
static napi_value xxh64_seeded_into(napi_env env, napi_callback_info info) {
   return xxh64_one_into(env, info, 1);
}

/* ── Streaming state operations (ArrayBuffer-backed) ── */

static napi_value xxh64_state_reset(napi_env env, napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   XXH64_state_t *st = NULL;
   uint64_t seed = 0;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected state buffer");
      return NULL;
   }
   if (!xxh64_extract_state(env, args[0], &st, 0)) return NULL;
   if (argc >= 2) {
      napi_valuetype vt;
      if (napi_typeof(env, args[1], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && !addon_parse_seed64(env, args[1], &seed)) {
         return NULL;
      }
   }
   if (XXH64_reset(st, seed) != XXH_OK) {
      napi_throw_error(env, NULL, "xxHash64 reset failed");
      return NULL;
   }
   return NULL;
}

static napi_value xxh64_state_update(napi_env env, napi_callback_info info) {
   size_t argc = 3;
   napi_value args[3];
   XXH64_state_t *st = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected state and input arguments");
      return NULL;
   }
   if (!xxh64_extract_state(env, args[0], &st, 1)) return NULL;
   if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
   if (argc >= 3 && !addon_apply_slice_len(env, args[2], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }

   XXH64_update(st, slice.ptr, slice.len);
   addon_release_input(&slice);
   return NULL;
}

static napi_value xxh64_state_digest(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   XXH64_state_t *st = NULL;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1 || !xxh64_extract_state(env, arg, &st, 1)) return NULL;
   if (napi_create_bigint_uint64(env, XXH64_digest(st), &result) != napi_ok) {
      return NULL;
   }
   return result;
}

static napi_value xxh64_state_digest_hex(napi_env env,
                                         napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   XXH64_state_t *st = NULL;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1 || !xxh64_extract_state(env, arg, &st, 1)) return NULL;
   XXH64_canonicalFromHash(&canonical, XXH64_digest(st));
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh64_state_digest_into(napi_env env,
                                          napi_callback_info info) {
   size_t argc = 3;
   napi_value args[3];
   XXH64_state_t *st = NULL;
   uint8_t *out_ptr = NULL;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected state and output arguments");
      return NULL;
   }
   if (!xxh64_extract_state(env, args[0], &st, 1)) return NULL;
   if (!addon_extract_into_target(env, args[1], argc >= 3,
                                  argc >= 3 ? args[2] : NULL,
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH64_canonicalFromHash(&canonical, XXH64_digest(st));
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[1];
}

int init_xxh64(napi_env env, napi_value exports) {
   static const AlgoSpec spec = {
       "xxh64",
       xxh64_default_hash,
       xxh64_default_hex,
       xxh64_default_into,
       xxh64_seeded_hash,
       xxh64_seeded_hex,
       xxh64_seeded_into,
       NULL,
       NULL,
       NULL,
       xxh64_state_reset,
       xxh64_state_update,
       xxh64_state_digest,
       xxh64_state_digest_hex,
       xxh64_state_digest_into,
       NULL,
   };
   return addon_register_algorithm(env, exports, &spec);
}
