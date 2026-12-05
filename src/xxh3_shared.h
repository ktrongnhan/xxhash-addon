#ifndef XXHASH_ADDON_XXH3_SHARED_H_
#define XXHASH_ADDON_XXH3_SHARED_H_

#include "input.h"
#include "xxh_include.h"

enum {
   XXH3_MODE_DEFAULT = 0,
   XXH3_MODE_SEED = 1,
   XXH3_MODE_SECRET = 2,
   XXH3_MODE_SECRET_SEED = 3
};

#ifdef _MSC_VER
#pragma warning(push)
#pragma warning(disable : 4200)
#endif
typedef struct {
   HasherHeader header;
   uint32_t refcount;
   uint8_t mode;
   uint8_t secret_ready; /* 0 for lazy MODE_SEED until first >240B call or createHasher() */
   XXH64_hash_t seed;
   size_t secret_len;
   uint8_t secret[];
} XXH3SharedConfig;
#ifdef _MSC_VER
#pragma warning(pop)
#endif

typedef struct {
   HasherHeader header;
   XXH3_state_t *state;
   XXH3SharedConfig *cfg; /* NULL for default seed 0 */
} XXH3SharedHasher;

static inline void xxh3_shared_cfg_unref(XXH3SharedConfig *cfg) {
   if (cfg != NULL && --cfg->refcount == 0) {
      free(cfg);
   }
}

static inline void xxh3_shared_ensure_secret(XXH3SharedConfig *cfg) {
   if (!cfg->secret_ready) {
      XXH3_generateSecret_fromSeed(cfg->secret, cfg->seed);
      cfg->secret_ready = 1;
   }
}

static void xxh3_shared_cfg_finalizer(napi_env env, void *data, void *hint) {
   (void)env;
   (void)hint;
   xxh3_shared_cfg_unref((XXH3SharedConfig *)data);
}

static void xxh3_shared_hasher_finalizer(napi_env env, void *data, void *hint) {
   XXH3SharedHasher *h = (XXH3SharedHasher *)data;
   (void)env;
   (void)hint;
   if (h->state != NULL) XXH3_freeState(h->state);
   xxh3_shared_cfg_unref(h->cfg);
   free(h);
}

static inline XXH3SharedConfig *xxh3_alloc_seed_cfg(napi_env env,
                                                    napi_callback_info info,
                                                    uint32_t cfg_magic) {
   size_t argc = 1;
   napi_value arg = NULL;
   uint64_t seed = 0;
   XXH3SharedConfig *cfg = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected seed argument");
      return NULL;
   }
   if (!addon_parse_seed64(env, arg, &seed)) return NULL;

   /* Lazy: secret is only derived on first >240B input or createHasher() */
   cfg = (XXH3SharedConfig *)malloc(sizeof(XXH3SharedConfig) +
                                    XXH3_SECRET_DEFAULT_SIZE);
   if (cfg == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   cfg->header.magic = cfg_magic;
   cfg->refcount = 1;
   cfg->mode = XXH3_MODE_SEED;
   cfg->secret_ready = 0;
   cfg->seed = seed;
   cfg->secret_len = XXH3_SECRET_DEFAULT_SIZE;
   return cfg;
}

static inline XXH3SharedConfig *xxh3_alloc_secret_cfg(napi_env env,
                                                      napi_callback_info info,
                                                      uint32_t cfg_magic) {
   size_t argc = 2;
   napi_value args[2];
   BinarySlice secret;
   uint64_t seed = 0;
   int has_seed = 0;
   XXH3SharedConfig *cfg = NULL;

   if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected secret argument");
      return NULL;
   }
   if (!addon_extract_binary_input(env, args[0], &secret)) return NULL;
   if (secret.len < XXH3_SECRET_SIZE_MIN) {
      napi_throw_range_error(env, NULL,
                             "Secret must be at least 136 bytes long");
      return NULL;
   }
   if (argc >= 2) {
      napi_valuetype vt;
      if (napi_typeof(env, args[1], &vt) != napi_ok) return NULL;
      if (vt != napi_undefined) {
         if (!addon_parse_seed64(env, args[1], &seed)) return NULL;
         has_seed = 1;
      }
   }

   cfg = (XXH3SharedConfig *)malloc(sizeof(XXH3SharedConfig) + secret.len);
   if (cfg == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   cfg->header.magic = cfg_magic;
   cfg->refcount = 1;
   cfg->mode = has_seed ? XXH3_MODE_SECRET_SEED : XXH3_MODE_SECRET;
   cfg->secret_ready = 1;
   cfg->seed = seed;
   cfg->secret_len = secret.len;
   memcpy(cfg->secret, secret.ptr, secret.len);
   return cfg;
}

static inline XXH_errorcode xxh3_shared_reset_state(XXH3_state_t *state,
                                                    XXH3SharedConfig *cfg,
                                                    int is_128) {
   if (cfg == NULL) {
      return is_128 ? XXH3_128bits_reset(state) : XXH3_64bits_reset(state);
   }
   if (cfg->mode == XXH3_MODE_SECRET) {
      return is_128 ? XXH3_128bits_reset_withSecret(state, cfg->secret,
                                                    cfg->secret_len)
                    : XXH3_64bits_reset_withSecret(state, cfg->secret,
                                                   cfg->secret_len);
   }
   xxh3_shared_ensure_secret(cfg);
   return is_128 ? XXH3_128bits_reset_withSecretandSeed(
                       state, cfg->secret, cfg->secret_len, cfg->seed)
                 : XXH3_64bits_reset_withSecretandSeed(
                       state, cfg->secret, cfg->secret_len, cfg->seed);
}

static inline napi_value xxh3_shared_create_hasher(napi_env env,
                                                   XXH3SharedConfig *cfg,
                                                   uint32_t magic, int is_128) {
   AddonGlobals *globals = NULL;
   XXH3SharedHasher *h = NULL;
   napi_value obj = NULL;
   napi_ref ctor_ref;

   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   ctor_ref = is_128 ? globals->hasher_ctor_xxh128 : globals->hasher_ctor_xxh3;

   h = (XXH3SharedHasher *)malloc(sizeof(XXH3SharedHasher));
   if (h == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   h->header.magic = magic;
   h->state = XXH3_createState();
   if (h->state == NULL) {
      free(h);
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   if (xxh3_shared_reset_state(h->state, cfg, is_128) != XXH_OK) {
      XXH3_freeState(h->state);
      free(h);
      napi_throw_error(env, NULL,
                       is_128 ? "xxHash128 init failed" : "xxHash3 init failed");
      return NULL;
   }
   h->cfg = cfg;
   if (cfg != NULL) cfg->refcount++;

   obj = addon_new_hasher_object(env, ctor_ref, h, xxh3_shared_hasher_finalizer);
   if (obj == NULL) {
      XXH3_freeState(h->state);
      xxh3_shared_cfg_unref(h->cfg);
      free(h);
   }
   return obj;
}

static inline napi_value xxh3_shared_clone_hasher(napi_env env,
                                                  napi_callback_info info,
                                                  uint32_t magic, int is_128) {
   napi_value jsthis = NULL;
   XXH3SharedHasher *src = NULL;
   XXH3SharedHasher *dst = NULL;
   AddonGlobals *globals = NULL;
   napi_value obj = NULL;
   napi_ref ctor_ref;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, magic, (void **)&src)) return NULL;
   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   ctor_ref = is_128 ? globals->hasher_ctor_xxh128 : globals->hasher_ctor_xxh3;

   dst = (XXH3SharedHasher *)malloc(sizeof(XXH3SharedHasher));
   if (dst == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   dst->header.magic = magic;
   dst->state = XXH3_createState();
   if (dst->state == NULL) {
      free(dst);
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   XXH3_copyState(dst->state, src->state);
   dst->cfg = src->cfg;
   if (dst->cfg != NULL) dst->cfg->refcount++;

   obj = addon_new_hasher_object(env, ctor_ref, dst,
                                 xxh3_shared_hasher_finalizer);
   if (obj == NULL) {
      XXH3_freeState(dst->state);
      xxh3_shared_cfg_unref(dst->cfg);
      free(dst);
   }
   return obj;
}

#endif /* XXHASH_ADDON_XXH3_SHARED_H_ */
