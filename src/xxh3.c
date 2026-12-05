#include "xxh3_shared.h"

static inline XXH64_hash_t xxh3_compute_bound(const void *ptr, size_t len,
                                              XXH3SharedConfig *cfg) {
   if (cfg->mode == XXH3_MODE_SECRET) {
      return XXH3_64bits_withSecret(ptr, len, cfg->secret, cfg->secret_len);
   }
   if (len <= XXH3_MIDSIZE_MAX) {
      return XXH3_64bits_withSeed(ptr, len, cfg->seed);
   }
   xxh3_shared_ensure_secret(cfg);
   return XXH3_64bits_withSecret(ptr, len, cfg->secret, cfg->secret_len);
}

static inline napi_value xxh3_one_int(napi_env env, napi_callback_info info,
                                      int bound) {
   size_t argc = bound ? 2 : 1;
   napi_value args[2];
   void *data = NULL;
   InputSlice slice;
   XXH64_hash_t sum;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (bound) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_get_bound_cfg(env, args[0], CFG_MAGIC_XXH3, &data)) return NULL;
      if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
      sum = xxh3_compute_bound(slice.ptr, slice.len, (XXH3SharedConfig *)data);
   } else {
      if (argc < 1) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      sum = XXH3_64bits(slice.ptr, slice.len);
   }
   addon_release_input(&slice);

   if (napi_create_bigint_uint64(env, sum, &result) != napi_ok) return NULL;
   return result;
}

static inline napi_value xxh3_one_hex(napi_env env, napi_callback_info info,
                                      int bound) {
   size_t argc = bound ? 2 : 1;
   napi_value args[2];
   void *data = NULL;
   InputSlice slice;
   XXH64_hash_t sum;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (bound) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_get_bound_cfg(env, args[0], CFG_MAGIC_XXH3, &data)) return NULL;
      if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
      sum = xxh3_compute_bound(slice.ptr, slice.len, (XXH3SharedConfig *)data);
   } else {
      if (argc < 1) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      sum = XXH3_64bits(slice.ptr, slice.len);
   }
   addon_release_input(&slice);

   XXH64_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh3_one_into(napi_env env, napi_callback_info info,
                                       int bound) {
   size_t argc = bound ? 4 : 3;
   napi_value args[4];
   void *data = NULL;
   size_t base = bound ? 1 : 0;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH64_hash_t sum;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < base + 2) {
      napi_throw_type_error(env, NULL, "Expected input and output arguments");
      return NULL;
   }
   if (bound && !addon_get_bound_cfg(env, args[0], CFG_MAGIC_XXH3, &data)) {
      return NULL;
   }

   if (!addon_extract_hash_input(env, args[base], &slice)) return NULL;
   sum = bound ? xxh3_compute_bound(slice.ptr, slice.len,
                                    (XXH3SharedConfig *)data)
               : XXH3_64bits(slice.ptr, slice.len);
   addon_release_input(&slice);

   if (!addon_extract_into_target(env, args[base + 1], argc >= base + 3,
                                  argc >= base + 3 ? args[base + 2] : NULL,
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH64_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[base + 1];
}

static napi_value xxh3_default_hash(napi_env env, napi_callback_info info) {
   return xxh3_one_int(env, info, 0);
}
static napi_value xxh3_default_hex(napi_env env, napi_callback_info info) {
   return xxh3_one_hex(env, info, 0);
}
static napi_value xxh3_default_into(napi_env env, napi_callback_info info) {
   return xxh3_one_into(env, info, 0);
}
static napi_value xxh3_bound_hash(napi_env env, napi_callback_info info) {
   return xxh3_one_int(env, info, 1);
}
static napi_value xxh3_bound_hex(napi_env env, napi_callback_info info) {
   return xxh3_one_hex(env, info, 1);
}
static napi_value xxh3_bound_into(napi_env env, napi_callback_info info) {
   return xxh3_one_into(env, info, 1);
}

/* ── Streaming Hasher methods ── */

static napi_value xxh3_hasher_update(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   napi_value jsthis = NULL;
   XXH3SharedHasher *h = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, &arg, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH3, (void **)&h)) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   XXH3_64bits_update(h->state, slice.ptr, slice.len);
   addon_release_input(&slice);
   return jsthis;
}

static napi_value xxh3_hasher_digest(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH3SharedHasher *h = NULL;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH3, (void **)&h)) {
      return NULL;
   }
   if (napi_create_bigint_uint64(env, XXH3_64bits_digest(h->state), &result) !=
       napi_ok) {
      return NULL;
   }
   return result;
}

static napi_value xxh3_hasher_digest_hex(napi_env env,
                                         napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH3SharedHasher *h = NULL;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH3, (void **)&h)) {
      return NULL;
   }
   XXH64_canonicalFromHash(&canonical, XXH3_64bits_digest(h->state));
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh3_hasher_digest_into(napi_env env,
                                          napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   napi_value jsthis = NULL;
   XXH3SharedHasher *h = NULL;
   uint8_t *out_ptr = NULL;
   XXH64_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH3, (void **)&h)) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected output argument");
      return NULL;
   }
   if (!addon_extract_into_target(env, args[0], argc >= 2, args[1],
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH64_canonicalFromHash(&canonical, XXH3_64bits_digest(h->state));
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[0];
}

static napi_value xxh3_hasher_reset(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH3SharedHasher *h = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH3, (void **)&h)) {
      return NULL;
   }
   if (xxh3_shared_reset_state(h->state, h->cfg, 0) != XXH_OK) {
      napi_throw_error(env, NULL, "xxHash3 reset failed");
      return NULL;
   }
   return jsthis;
}

static napi_value xxh3_hasher_clone(napi_env env, napi_callback_info info) {
   return xxh3_shared_clone_hasher(env, info, ALGO_MAGIC_XXH3, 0);
}

static napi_value xxh3_default_create_hasher(napi_env env,
                                             napi_callback_info info) {
   (void)info;
   return xxh3_shared_create_hasher(env, NULL, ALGO_MAGIC_XXH3, 0);
}

static napi_value xxh3_bound_create_hasher(napi_env env,
                                           napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   void *data = NULL;
   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1 || !addon_get_bound_cfg(env, arg, CFG_MAGIC_XXH3, &data)) {
      return NULL;
   }
   return xxh3_shared_create_hasher(env, (XXH3SharedConfig *)data,
                                    ALGO_MAGIC_XXH3, 0);
}

static napi_value xxh3_wrap_cfg(napi_env env, XXH3SharedConfig *cfg) {
   napi_value out;
   if (cfg == NULL) return NULL;
   out = addon_create_bound_cfg(env, cfg, &cfg->refcount,
                                xxh3_shared_cfg_finalizer);
   xxh3_shared_cfg_unref(cfg);
   return out;
}

static napi_value xxh3_with_seed(napi_env env, napi_callback_info info) {
   return xxh3_wrap_cfg(env, xxh3_alloc_seed_cfg(env, info, CFG_MAGIC_XXH3));
}

static napi_value xxh3_with_secret(napi_env env, napi_callback_info info) {
   return xxh3_wrap_cfg(env, xxh3_alloc_secret_cfg(env, info, CFG_MAGIC_XXH3));
}

int init_xxh3(napi_env env, napi_value exports, AddonGlobals *globals) {
   return addon_register_algorithm(
       env, exports, "xxh3", "XXH3Hasher", 8, &globals->hasher_ctor_xxh3,
       xxh3_default_hash, xxh3_default_hex, xxh3_default_into,
       xxh3_default_create_hasher, xxh3_bound_hash, xxh3_bound_hex,
       xxh3_bound_into, xxh3_bound_create_hasher, xxh3_with_seed,
       xxh3_with_secret, xxh3_hasher_update, xxh3_hasher_digest,
       xxh3_hasher_digest_hex, xxh3_hasher_digest_into, xxh3_hasher_reset,
       xxh3_hasher_clone);
}
