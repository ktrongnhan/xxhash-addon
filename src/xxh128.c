#include "xxh3_shared.h"

static inline napi_value xxh128_make_bigint(napi_env env, XXH128_hash_t sum) {
   uint64_t words[2];
   napi_value result = NULL;
   words[0] = sum.low64;
   words[1] = sum.high64;
   if (napi_create_bigint_words(env, 0, 2, words, &result) != napi_ok) {
      return NULL;
   }
   return result;
}

static inline XXH128_hash_t xxh128_compute_secret(const void *ptr, size_t len,
                                                  const uint8_t *secret,
                                                  size_t secret_len,
                                                  int has_seed, uint64_t seed) {
   if (!has_seed) {
      return XXH3_128bits_withSecret(ptr, len, secret, secret_len);
   }
   /* Routes >240B through x86 SIMD dispatch while matching withSecretandSeed */
   if (len <= XXH3_MIDSIZE_MAX) {
      return XXH3_128bits_withSeed(ptr, len, seed);
   }
   return XXH3_128bits_withSecret(ptr, len, secret, secret_len);
}

/* ── One-shot helpers ── */

static inline napi_value xxh128_one_int(napi_env env, napi_callback_info info,
                                        int seeded) {
   size_t argc = seeded ? 3 : 2;
   napi_value args[3];
   uint64_t seed = 0;
   InputSlice slice;
   XXH128_hash_t sum;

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
      sum = XXH3_128bits_withSeed(slice.ptr, slice.len, seed);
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
      sum = XXH3_128bits(slice.ptr, slice.len);
   }
   addon_release_input(&slice);

   return xxh128_make_bigint(env, sum);
}

static inline napi_value xxh128_one_hex(napi_env env, napi_callback_info info,
                                        int seeded) {
   size_t argc = seeded ? 3 : 2;
   napi_value args[3];
   uint64_t seed = 0;
   InputSlice slice;
   XXH128_hash_t sum;
   XXH128_canonical_t canonical;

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
      sum = XXH3_128bits_withSeed(slice.ptr, slice.len, seed);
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
      sum = XXH3_128bits(slice.ptr, slice.len);
   }
   addon_release_input(&slice);

   XXH128_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh128_one_into(napi_env env, napi_callback_info info,
                                         int seeded) {
   size_t argc = seeded ? 5 : 4;
   napi_value args[5];
   uint64_t seed = 0;
   size_t out_idx = seeded ? 2 : 1;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH128_hash_t sum;
   XXH128_canonical_t canonical;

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
   sum = seeded ? XXH3_128bits_withSeed(slice.ptr, slice.len, seed)
                : XXH3_128bits(slice.ptr, slice.len);
   addon_release_input(&slice);

   if (!addon_extract_into_target(
           env, args[out_idx], argc >= out_idx + 2,
           argc >= out_idx + 2 ? args[out_idx + 1] : NULL,
           sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH128_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[out_idx];
}

static napi_value xxh128_secret_hash(napi_env env, napi_callback_info info) {
   size_t argc = 4;
   napi_value args[4];
   const uint8_t *sec_ptr = NULL;
   size_t sec_len = 0;
   int has_seed = 0;
   uint64_t seed = 0;
   InputSlice slice;
   XXH128_hash_t sum;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected input and secret arguments");
      return NULL;
   }
   if (!addon_extract_secret_u8(env, args[1], &sec_ptr, &sec_len)) return NULL;
   if (argc >= 3) {
      napi_valuetype vt;
      if (napi_typeof(env, args[2], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && vt != napi_null) {
         if (!addon_parse_seed64(env, args[2], &seed)) return NULL;
         has_seed = 1;
      }
   }
   if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
   if (argc >= 4 && !addon_apply_slice_len(env, args[3], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }
   sum = xxh128_compute_secret(slice.ptr, slice.len, sec_ptr, sec_len, has_seed,
                               seed);
   addon_release_input(&slice);

   return xxh128_make_bigint(env, sum);
}

static napi_value xxh128_secret_hex(napi_env env, napi_callback_info info) {
   size_t argc = 4;
   napi_value args[4];
   const uint8_t *sec_ptr = NULL;
   size_t sec_len = 0;
   int has_seed = 0;
   uint64_t seed = 0;
   InputSlice slice;
   XXH128_hash_t sum;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected input and secret arguments");
      return NULL;
   }
   if (!addon_extract_secret_u8(env, args[1], &sec_ptr, &sec_len)) return NULL;
   if (argc >= 3) {
      napi_valuetype vt;
      if (napi_typeof(env, args[2], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && vt != napi_null) {
         if (!addon_parse_seed64(env, args[2], &seed)) return NULL;
         has_seed = 1;
      }
   }
   if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
   if (argc >= 4 && !addon_apply_slice_len(env, args[3], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }
   sum = xxh128_compute_secret(slice.ptr, slice.len, sec_ptr, sec_len, has_seed,
                               seed);
   addon_release_input(&slice);

   XXH128_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh128_secret_into(napi_env env, napi_callback_info info) {
   /* (input, secret, seedOrUndef, out, offsetOrUndef, optSliceLen) */
   size_t argc = 6;
   napi_value args[6];
   const uint8_t *sec_ptr = NULL;
   size_t sec_len = 0;
   int has_seed = 0;
   uint64_t seed = 0;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH128_hash_t sum;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 4) {
      napi_throw_type_error(env, NULL,
                            "Expected input, secret, seed, and output");
      return NULL;
   }
   if (!addon_extract_secret_u8(env, args[1], &sec_ptr, &sec_len)) return NULL;
   {
      napi_valuetype vt;
      if (napi_typeof(env, args[2], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && vt != napi_null) {
         if (!addon_parse_seed64(env, args[2], &seed)) return NULL;
         has_seed = 1;
      }
   }
   if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
   if (argc >= 6 && !addon_apply_slice_len(env, args[5], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }
   sum = xxh128_compute_secret(slice.ptr, slice.len, sec_ptr, sec_len, has_seed,
                               seed);
   addon_release_input(&slice);

   if (!addon_extract_into_target(env, args[3], argc >= 5,
                                  argc >= 5 ? args[4] : NULL,
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH128_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[3];
}

static napi_value xxh128_default_hash(napi_env env, napi_callback_info info) {
   return xxh128_one_int(env, info, 0);
}
static napi_value xxh128_default_hex(napi_env env, napi_callback_info info) {
   return xxh128_one_hex(env, info, 0);
}
static napi_value xxh128_default_into(napi_env env, napi_callback_info info) {
   return xxh128_one_into(env, info, 0);
}
static napi_value xxh128_seeded_hash(napi_env env, napi_callback_info info) {
   return xxh128_one_int(env, info, 1);
}
static napi_value xxh128_seeded_hex(napi_env env, napi_callback_info info) {
   return xxh128_one_hex(env, info, 1);
}
static napi_value xxh128_seeded_into(napi_env env, napi_callback_info info) {
   return xxh128_one_into(env, info, 1);
}

/* ── Streaming state operations (ArrayBuffer-backed) ── */

static napi_value xxh128_state_reset(napi_env env, napi_callback_info info) {
   return xxh3_shared_state_reset(env, info, 1);
}

static napi_value xxh128_state_update(napi_env env, napi_callback_info info) {
   /* (stateAb, input, secretOrUndef?, optSliceLen?) */
   size_t argc = 4;
   napi_value args[4];
   XXH3_state_t *st = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected state and input arguments");
      return NULL;
   }
   if (!xxh3_prepare_state(env, args[0], argc >= 3, argc >= 3 ? args[2] : NULL,
                           &st)) {
      return NULL;
   }
   if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
   if (argc >= 4 && !addon_apply_slice_len(env, args[3], &slice)) {
      addon_release_input(&slice);
      return NULL;
   }

   XXH3_128bits_update(st, slice.ptr, slice.len);
   addon_release_input(&slice);
   return NULL;
}

static napi_value xxh128_state_digest(napi_env env, napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   XXH3_state_t *st = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected state buffer");
      return NULL;
   }
   if (!xxh3_prepare_state(env, args[0], argc >= 2, argc >= 2 ? args[1] : NULL,
                           &st)) {
      return NULL;
   }
   return xxh128_make_bigint(env, XXH3_128bits_digest(st));
}

static napi_value xxh128_state_digest_hex(napi_env env,
                                          napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   XXH3_state_t *st = NULL;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected state buffer");
      return NULL;
   }
   if (!xxh3_prepare_state(env, args[0], argc >= 2, argc >= 2 ? args[1] : NULL,
                           &st)) {
      return NULL;
   }
   XXH128_canonicalFromHash(&canonical, XXH3_128bits_digest(st));
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh128_state_digest_into(napi_env env,
                                           napi_callback_info info) {
   /* (stateAb, out, offsetOrUndef?, secretOrUndef?) */
   size_t argc = 4;
   napi_value args[4];
   XXH3_state_t *st = NULL;
   uint8_t *out_ptr = NULL;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected state and output arguments");
      return NULL;
   }
   if (!xxh3_prepare_state(env, args[0], argc >= 4, argc >= 4 ? args[3] : NULL,
                           &st)) {
      return NULL;
   }
   if (!addon_extract_into_target(env, args[1], argc >= 3,
                                  argc >= 3 ? args[2] : NULL,
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH128_canonicalFromHash(&canonical, XXH3_128bits_digest(st));
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[1];
}

static napi_value xxh128_state_clone(napi_env env, napi_callback_info info) {
   return xxh3_shared_clone_state(env, info);
}

int init_xxh128(napi_env env, napi_value exports) {
   static const AlgoSpec spec = {
       "xxh128",
       xxh128_default_hash,
       xxh128_default_hex,
       xxh128_default_into,
       xxh128_seeded_hash,
       xxh128_seeded_hex,
       xxh128_seeded_into,
       xxh128_secret_hash,
       xxh128_secret_hex,
       xxh128_secret_into,
       xxh128_state_reset,
       xxh128_state_update,
       xxh128_state_digest,
       xxh128_state_digest_hex,
       xxh128_state_digest_into,
       xxh128_state_clone,
   };
   return addon_register_algorithm(env, exports, &spec);
}
