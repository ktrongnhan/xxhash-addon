#ifndef XXHASH_ADDON_XXH3_SHARED_H_
#define XXHASH_ADDON_XXH3_SHARED_H_

#include "input.h"
#include "xxh_include.h"

#define XXH3_STATE_AB_SIZE (sizeof(XXH3_state_t) + 64u)

static inline XXH3_state_t *xxh3_align_state(void *raw) {
   uintptr_t aligned = ((uintptr_t)raw + 63u) & ~(uintptr_t)63u;
   return (XXH3_state_t *)aligned;
}

static inline int xxh3_extract_raw_state(napi_env env, napi_value ab_val,
                                         XXH3_state_t **out_state) {
   void *raw = NULL;
   if (!addon_extract_state_ab(env, ab_val, XXH3_STATE_AB_SIZE, &raw)) {
      return 0;
   }
   *out_state = xxh3_align_state(raw);
   return 1;
}

/*
 * Validates and defensively rebinds an ArrayBuffer-backed XXH3_state_t before
 * update/digest so corrupted or forged raw ArrayBuffers cannot dereference
 * arbitrary pointers or index past internal buffers.
 */
static inline int xxh3_prepare_state(napi_env env, napi_value ab_val,
                                     int has_secret_arg, napi_value secret_val,
                                     XXH3_state_t **out_state) {
   XXH3_state_t *st = NULL;
   int use_ext_secret = 0;

   if (!xxh3_extract_raw_state(env, ab_val, &st)) return 0;

   if (has_secret_arg) {
      napi_valuetype vt;
      if (napi_typeof(env, secret_val, &vt) != napi_ok) return 0;
      if (vt != napi_undefined && vt != napi_null) {
         const uint8_t *sec_ptr = NULL;
         size_t sec_len = 0;
         if (!addon_extract_secret_u8(env, secret_val, &sec_ptr, &sec_len)) {
            return 0;
         }
         st->extSecret = sec_ptr;
         st->secretLimit = sec_len - XXH_STRIPE_LEN;
         st->nbStripesPerBlock = st->secretLimit / XXH_SECRET_CONSUME_RATE;
         use_ext_secret = 1;
      }
   }

   if (!use_ext_secret) {
      st->extSecret = (st->seed == 0) ? XXH3_kSecret : NULL;
      st->secretLimit = XXH_SECRET_DEFAULT_SIZE - XXH_STRIPE_LEN;
      st->nbStripesPerBlock = st->secretLimit / XXH_SECRET_CONSUME_RATE;
   }

   if (st->bufferedSize > XXH3_INTERNALBUFFER_SIZE ||
       st->nbStripesSoFar > st->nbStripesPerBlock ||
       (st->totalLen > XXH3_MIDSIZE_MAX && st->bufferedSize == 0)) {
      napi_throw_range_error(env, NULL, "Corrupted XXH3 hasher state");
      return 0;
   }

   *out_state = st;
   return 1;
}

/* Shared reset(stateAb, seedOrUndef, secretOrUndef) for XXH3 and XXH128 */
static inline napi_value xxh3_shared_state_reset(napi_env env,
                                                 napi_callback_info info,
                                                 int is_128) {
   size_t argc = 3;
   napi_value args[3];
   XXH3_state_t *st = NULL;
   int has_seed = 0;
   uint64_t seed = 0;
   int has_secret = 0;
   const uint8_t *sec_ptr = NULL;
   size_t sec_len = 0;
   XXH_errorcode rc;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected state buffer");
      return NULL;
   }
   if (!xxh3_extract_raw_state(env, args[0], &st)) return NULL;

   if (argc >= 2) {
      napi_valuetype vt;
      if (napi_typeof(env, args[1], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && vt != napi_null) {
         if (!addon_parse_seed64(env, args[1], &seed)) return NULL;
         has_seed = 1;
      }
   }
   if (argc >= 3) {
      napi_valuetype vt;
      if (napi_typeof(env, args[2], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined && vt != napi_null) {
         if (!addon_extract_secret_u8(env, args[2], &sec_ptr, &sec_len)) {
            return NULL;
         }
         has_secret = 1;
      }
   }

   if (has_secret) {
      if (has_seed) {
         rc = is_128 ? XXH3_128bits_reset_withSecretandSeed(st, sec_ptr,
                                                            sec_len, seed)
                     : XXH3_64bits_reset_withSecretandSeed(st, sec_ptr, sec_len,
                                                           seed);
      } else {
         rc = is_128 ? XXH3_128bits_reset_withSecret(st, sec_ptr, sec_len)
                     : XXH3_64bits_reset_withSecret(st, sec_ptr, sec_len);
      }
   } else if (has_seed) {
      /*
       * Always ensure extSecret is non-NULL before reset_withSeed if state was
       * uninitialized or customSecret might not match seed: seed==0 uses
       * default secret; for seed!=0, XXH3_reset_withSeed skips re-deriving
       * customSecret when (seed == st->seed && st->extSecret == NULL).
       */
      rc = is_128 ? XXH3_128bits_reset_withSeed(st, seed)
                  : XXH3_64bits_reset_withSeed(st, seed);
   } else {
      rc = is_128 ? XXH3_128bits_reset(st) : XXH3_64bits_reset(st);
   }

   if (rc != XXH_OK) {
      napi_throw_error(env, NULL, "xxHash3 reset failed");
      return NULL;
   }
   return NULL;
}

/* Alignment-safe state copy between two ArrayBuffer-backed XXH3 states */
static inline napi_value xxh3_shared_clone_state(napi_env env,
                                                 napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   XXH3_state_t *src = NULL;
   XXH3_state_t *dst = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL,
                            "Expected source and destination state buffers");
      return NULL;
   }
   if (!xxh3_extract_raw_state(env, args[0], &src) ||
       !xxh3_extract_raw_state(env, args[1], &dst)) {
      return NULL;
   }
   XXH3_copyState(dst, src);
   /* Never keep a raw pointer across clones; update/digest rebinds extSecret */
   dst->extSecret = NULL;
   return NULL;
}

#endif /* XXHASH_ADDON_XXH3_SHARED_H_ */
