#include "input.h"
#include "xxh_include.h"

typedef struct {
   HasherHeader header;
   uint32_t refcount;
   XXH32_hash_t seed;
} XXH32Config;

typedef struct {
   HasherHeader header;
   XXH32_state_t state;
   XXH32_hash_t seed;
} XXH32Hasher;

static void xxh32_cfg_unref(XXH32Config *cfg) {
   if (cfg != NULL && --cfg->refcount == 0) free(cfg);
}

static void xxh32_cfg_finalizer(napi_env env, void *data, void *hint) {
   (void)env;
   (void)hint;
   xxh32_cfg_unref((XXH32Config *)data);
}

static void xxh32_hasher_finalizer(napi_env env, void *data, void *hint) {
   (void)env;
   (void)hint;
   free(data);
}

/* ── One-shot helpers ── */

static inline napi_value xxh32_one_int(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = seeded ? 2 : 1;
   napi_value args[2];
   void *data = NULL;
   InputSlice slice;
   XXH32_hash_t sum;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (seeded) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_get_bound_cfg(env, args[0], CFG_MAGIC_XXH32, &data)) return NULL;
      if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
      sum = XXH32(slice.ptr, slice.len, ((const XXH32Config *)data)->seed);
   } else {
      if (argc < 1) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      sum = XXH32(slice.ptr, slice.len, 0);
   }
   addon_release_input(&slice);

   if (napi_create_uint32(env, sum, &result) != napi_ok) return NULL;
   return result;
}

static inline napi_value xxh32_one_hex(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = seeded ? 2 : 1;
   napi_value args[2];
   void *data = NULL;
   InputSlice slice;
   XXH32_hash_t sum;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (seeded) {
      if (argc < 2) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_get_bound_cfg(env, args[0], CFG_MAGIC_XXH32, &data)) return NULL;
      if (!addon_extract_hash_input(env, args[1], &slice)) return NULL;
      sum = XXH32(slice.ptr, slice.len, ((const XXH32Config *)data)->seed);
   } else {
      if (argc < 1) {
         napi_throw_type_error(env, NULL, "Expected input argument");
         return NULL;
      }
      if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;
      sum = XXH32(slice.ptr, slice.len, 0);
   }
   addon_release_input(&slice);

   XXH32_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh32_one_into(napi_env env, napi_callback_info info,
                                        int seeded) {
   size_t argc = seeded ? 4 : 3;
   napi_value args[4];
   void *data = NULL;
   size_t base = seeded ? 1 : 0;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH32_hash_t sum;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < base + 2) {
      napi_throw_type_error(env, NULL, "Expected input and output arguments");
      return NULL;
   }
   if (seeded && !addon_get_bound_cfg(env, args[0], CFG_MAGIC_XXH32, &data)) {
      return NULL;
   }

   /* Extract and hash input BEFORE acquiring out_ptr so no JS can invalidate out_ptr */
   if (!addon_extract_hash_input(env, args[base], &slice)) return NULL;
   sum = XXH32(slice.ptr, slice.len,
               seeded ? ((const XXH32Config *)data)->seed : 0);
   addon_release_input(&slice);

   if (!addon_extract_into_target(env, args[base + 1], argc >= base + 3,
                                  argc >= base + 3 ? args[base + 2] : NULL,
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   XXH32_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[base + 1];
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

/* ── Streaming Hasher methods ── */

static napi_value xxh32_hasher_update(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   napi_value jsthis = NULL;
   XXH32Hasher *h = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, &arg, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH32, (void **)&h)) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   {
      /* Stage 48B state on stack so compiler proves non-aliasing with input */
      XXH32_state_t local = h->state;
      XXH32_update(&local, slice.ptr, slice.len);
      h->state = local;
   }
   addon_release_input(&slice);
   return jsthis;
}

static napi_value xxh32_hasher_digest(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH32Hasher *h = NULL;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH32, (void **)&h)) {
      return NULL;
   }
   if (napi_create_uint32(env, XXH32_digest(&h->state), &result) != napi_ok) {
      return NULL;
   }
   return result;
}

static napi_value xxh32_hasher_digest_hex(napi_env env,
                                          napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH32Hasher *h = NULL;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH32, (void **)&h)) {
      return NULL;
   }
   XXH32_canonicalFromHash(&canonical, XXH32_digest(&h->state));
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh32_hasher_digest_into(napi_env env,
                                           napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   napi_value jsthis = NULL;
   XXH32Hasher *h = NULL;
   uint8_t *out_ptr = NULL;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH32, (void **)&h)) {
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
   XXH32_canonicalFromHash(&canonical, XXH32_digest(&h->state));
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[0];
}

static napi_value xxh32_hasher_reset(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH32Hasher *h = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH32, (void **)&h)) {
      return NULL;
   }
   if (XXH32_reset(&h->state, h->seed) != XXH_OK) {
      napi_throw_error(env, NULL, "xxHash32 reset failed");
      return NULL;
   }
   return jsthis;
}

static napi_value xxh32_hasher_clone(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH32Hasher *src = NULL;
   XXH32Hasher *dst = NULL;
   AddonGlobals *globals = NULL;
   napi_value obj = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, ALGO_MAGIC_XXH32, (void **)&src)) {
      return NULL;
   }
   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   dst = (XXH32Hasher *)malloc(sizeof(XXH32Hasher));
   if (dst == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   dst->header.magic = ALGO_MAGIC_XXH32;
   dst->seed = src->seed;
   XXH32_copyState(&dst->state, &src->state);

   obj = addon_new_hasher_object(env, globals->hasher_ctor_xxh32, dst,
                                 xxh32_hasher_finalizer);
   if (obj == NULL) free(dst);
   return obj;
}

static napi_value xxh32_create_hasher_impl(napi_env env, XXH32_hash_t seed) {
   AddonGlobals *globals = NULL;
   XXH32Hasher *h = NULL;
   napi_value obj = NULL;

   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   h = (XXH32Hasher *)malloc(sizeof(XXH32Hasher));
   if (h == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   h->header.magic = ALGO_MAGIC_XXH32;
   h->seed = seed;
   if (XXH32_reset(&h->state, seed) != XXH_OK) {
      free(h);
      napi_throw_error(env, NULL, "xxHash32 init failed");
      return NULL;
   }
   obj = addon_new_hasher_object(env, globals->hasher_ctor_xxh32, h,
                                 xxh32_hasher_finalizer);
   if (obj == NULL) free(h);
   return obj;
}

static napi_value xxh32_default_create_hasher(napi_env env,
                                              napi_callback_info info) {
   (void)info;
   return xxh32_create_hasher_impl(env, 0);
}

static napi_value xxh32_seeded_create_hasher(napi_env env,
                                             napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   void *data = NULL;
   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1 || !addon_get_bound_cfg(env, arg, CFG_MAGIC_XXH32, &data)) {
      return NULL;
   }
   return xxh32_create_hasher_impl(env, ((const XXH32Config *)data)->seed);
}

static napi_value xxh32_with_seed(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   uint32_t seed = 0;
   XXH32Config *cfg = NULL;
   napi_value out = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected seed argument");
      return NULL;
   }
   if (!addon_parse_seed32(env, arg, &seed)) return NULL;

   cfg = (XXH32Config *)malloc(sizeof(XXH32Config));
   if (cfg == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   cfg->header.magic = CFG_MAGIC_XXH32;
   cfg->refcount = 1;
   cfg->seed = seed;

   out = addon_create_bound_cfg(env, cfg, &cfg->refcount, xxh32_cfg_finalizer);
   xxh32_cfg_unref(cfg);
   return out;
}

int init_xxh32(napi_env env, napi_value exports, AddonGlobals *globals) {
   return addon_register_algorithm(
       env, exports, "xxh32", "XXH32Hasher", 4, &globals->hasher_ctor_xxh32,
       xxh32_default_hash, xxh32_default_hex, xxh32_default_into,
       xxh32_default_create_hasher, xxh32_seeded_hash, xxh32_seeded_hex,
       xxh32_seeded_into, xxh32_seeded_create_hasher, xxh32_with_seed, NULL,
       xxh32_hasher_update, xxh32_hasher_digest, xxh32_hasher_digest_hex,
       xxh32_hasher_digest_into, xxh32_hasher_reset, xxh32_hasher_clone);
}
