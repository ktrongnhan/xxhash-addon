#include "input.h"
#include "xxh_include.h"

enum {
   XXH128_MODE_DEFAULT = 0,
   XXH128_MODE_SEED = 1,
   XXH128_MODE_SECRET = 2,
   XXH128_MODE_SECRET_SEED = 3
};

#ifdef _MSC_VER
#pragma warning(push)
#pragma warning(disable : 4200)
#endif
typedef struct {
   uint32_t refcount;
   uint8_t mode;
   XXH64_hash_t seed;
   size_t secret_len;
   uint8_t secret[];
} XXH128Config;
#ifdef _MSC_VER
#pragma warning(pop)
#endif

typedef struct {
   XXH3_state_t *state;
   XXH128Config *cfg; /* NULL for default seed 0 */
} XXH128Hasher;

static void xxh128_cfg_unref(XXH128Config *cfg) {
   if (cfg != NULL && --cfg->refcount == 0) {
      free(cfg);
   }
}

static void xxh128_cfg_finalizer(napi_env env, void *data, void *hint) {
   (void)env;
   (void)hint;
   xxh128_cfg_unref((XXH128Config *)data);
}

static void xxh128_hasher_finalizer(napi_env env, void *data, void *hint) {
   XXH128Hasher *h = (XXH128Hasher *)data;
   (void)env;
   (void)hint;
   if (h->state != NULL) XXH3_freeState(h->state);
   xxh128_cfg_unref(h->cfg);
   free(h);
}

static inline XXH128_hash_t xxh128_compute(const void *ptr, size_t len,
                                           int mode, const XXH128Config *cfg) {
   if (mode == XXH128_MODE_DEFAULT) {
      return XXH3_128bits(ptr, len);
   }
   if (mode == XXH128_MODE_SECRET) {
      return XXH3_128bits_withSecret(ptr, len, cfg->secret, cfg->secret_len);
   }
   if (len <= XXH3_MIDSIZE_MAX) {
      return XXH3_128bits_withSeed(ptr, len, cfg->seed);
   }
   return XXH3_128bits_withSecret(ptr, len, cfg->secret, cfg->secret_len);
}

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

static inline napi_value xxh128_one_int(napi_env env, napi_callback_info info,
                                        int mode) {
   size_t argc = 1;
   napi_value arg = NULL;
   void *data = NULL;
   InputSlice slice;
   XXH128_hash_t sum;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL,
                        mode != XXH128_MODE_DEFAULT ? &data : NULL) !=
       napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   sum = xxh128_compute(slice.ptr, slice.len, mode, (const XXH128Config *)data);
   addon_release_input(&slice);

   return xxh128_make_bigint(env, sum);
}

static inline napi_value xxh128_one_hex(napi_env env, napi_callback_info info,
                                        int mode) {
   size_t argc = 1;
   napi_value arg = NULL;
   void *data = NULL;
   InputSlice slice;
   XXH128_hash_t sum;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL,
                        mode != XXH128_MODE_DEFAULT ? &data : NULL) !=
       napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   sum = xxh128_compute(slice.ptr, slice.len, mode, (const XXH128Config *)data);
   addon_release_input(&slice);

   XXH128_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh128_one_into(napi_env env, napi_callback_info info,
                                         int mode) {
   size_t argc = 3;
   napi_value args[3];
   void *data = NULL;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH128_hash_t sum;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL,
                        mode != XXH128_MODE_DEFAULT ? &data : NULL) !=
       napi_ok) {
      return NULL;
   }
   if (argc < 2) {
      napi_throw_type_error(env, NULL, "Expected input and output arguments");
      return NULL;
   }
   if (!addon_extract_into_target(env, args[1], argc >= 3, args[2],
                                  sizeof(canonical.digest), &out_ptr)) {
      return NULL;
   }
   if (!addon_extract_hash_input(env, args[0], &slice)) return NULL;

   sum = xxh128_compute(slice.ptr, slice.len, mode, (const XXH128Config *)data);
   addon_release_input(&slice);

   XXH128_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[1];
}

static napi_value xxh128_default_hash(napi_env env, napi_callback_info info) {
   return xxh128_one_int(env, info, XXH128_MODE_DEFAULT);
}
static napi_value xxh128_default_hex(napi_env env, napi_callback_info info) {
   return xxh128_one_hex(env, info, XXH128_MODE_DEFAULT);
}
static napi_value xxh128_default_into(napi_env env, napi_callback_info info) {
   return xxh128_one_into(env, info, XXH128_MODE_DEFAULT);
}

static napi_value xxh128_seeded_hash(napi_env env, napi_callback_info info) {
   return xxh128_one_int(env, info, XXH128_MODE_SEED);
}
static napi_value xxh128_seeded_hex(napi_env env, napi_callback_info info) {
   return xxh128_one_hex(env, info, XXH128_MODE_SEED);
}
static napi_value xxh128_seeded_into(napi_env env, napi_callback_info info) {
   return xxh128_one_into(env, info, XXH128_MODE_SEED);
}

static napi_value xxh128_secret_hash(napi_env env, napi_callback_info info) {
   return xxh128_one_int(env, info, XXH128_MODE_SECRET);
}
static napi_value xxh128_secret_hex(napi_env env, napi_callback_info info) {
   return xxh128_one_hex(env, info, XXH128_MODE_SECRET);
}
static napi_value xxh128_secret_into(napi_env env, napi_callback_info info) {
   return xxh128_one_into(env, info, XXH128_MODE_SECRET);
}

/* ── Streaming Hasher methods ── */

static inline XXH_errorcode xxh128_reset_state(XXH3_state_t *state,
                                               const XXH128Config *cfg) {
   if (cfg == NULL) {
      return XXH3_128bits_reset(state);
   }
   if (cfg->mode == XXH128_MODE_SECRET) {
      return XXH3_128bits_reset_withSecret(state, cfg->secret, cfg->secret_len);
   }
   return XXH3_128bits_reset_withSecretandSeed(state, cfg->secret,
                                               cfg->secret_len, cfg->seed);
}

static napi_value xxh128_hasher_ctor(napi_env env, napi_callback_info info) {
   AddonGlobals *globals = NULL;
   napi_value jsthis = NULL;
   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL || !globals->constructing_hasher) {
      napi_throw_type_error(env, NULL,
                            "Hasher cannot be constructed directly; use "
                            "createHasher()");
      return NULL;
   }
   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   return jsthis;
}

static napi_value xxh128_hasher_update(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   napi_value jsthis = NULL;
   XXH128Hasher *h = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, &arg, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH128_HASHER_TAG, (void **)&h)) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   XXH3_128bits_update(h->state, slice.ptr, slice.len);
   addon_release_input(&slice);
   return jsthis;
}

static napi_value xxh128_hasher_digest(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH128Hasher *h = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH128_HASHER_TAG, (void **)&h)) {
      return NULL;
   }
   return xxh128_make_bigint(env, XXH3_128bits_digest(h->state));
}

static napi_value xxh128_hasher_digest_hex(napi_env env,
                                           napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH128Hasher *h = NULL;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH128_HASHER_TAG, (void **)&h)) {
      return NULL;
   }
   XXH128_canonicalFromHash(&canonical, XXH3_128bits_digest(h->state));
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static napi_value xxh128_hasher_digest_into(napi_env env,
                                            napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   napi_value jsthis = NULL;
   XXH128Hasher *h = NULL;
   uint8_t *out_ptr = NULL;
   XXH128_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH128_HASHER_TAG, (void **)&h)) {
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
   XXH128_canonicalFromHash(&canonical, XXH3_128bits_digest(h->state));
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[0];
}

static napi_value xxh128_hasher_reset(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH128Hasher *h = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH128_HASHER_TAG, (void **)&h)) {
      return NULL;
   }
   if (xxh128_reset_state(h->state, h->cfg) != XXH_OK) {
      napi_throw_error(env, NULL, "xxHash128 reset failed");
      return NULL;
   }
   return jsthis;
}

static napi_value xxh128_hasher_clone(napi_env env, napi_callback_info info) {
   napi_value jsthis = NULL;
   XXH128Hasher *src = NULL;
   XXH128Hasher *dst = NULL;
   AddonGlobals *globals = NULL;
   napi_value obj = NULL;

   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH128_HASHER_TAG, (void **)&src)) {
      return NULL;
   }
   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   dst = (XXH128Hasher *)malloc(sizeof(XXH128Hasher));
   if (dst == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   dst->state = XXH3_createState();
   if (dst->state == NULL) {
      free(dst);
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   XXH3_copyState(dst->state, src->state);
   dst->cfg = src->cfg;
   if (dst->cfg != NULL) dst->cfg->refcount++;

   obj = addon_new_hasher_object(env, globals->hasher_ctor_xxh128, dst,
                                 xxh128_hasher_finalizer, &XXH128_HASHER_TAG);
   if (obj == NULL) {
      XXH3_freeState(dst->state);
      xxh128_cfg_unref(dst->cfg);
      free(dst);
   }
   return obj;
}

static napi_value xxh128_create_hasher_impl(napi_env env, XXH128Config *cfg) {
   AddonGlobals *globals = NULL;
   XXH128Hasher *h = NULL;
   napi_value obj = NULL;

   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   h = (XXH128Hasher *)malloc(sizeof(XXH128Hasher));
   if (h == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   h->state = XXH3_createState();
   if (h->state == NULL) {
      free(h);
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   if (xxh128_reset_state(h->state, cfg) != XXH_OK) {
      XXH3_freeState(h->state);
      free(h);
      napi_throw_error(env, NULL, "xxHash128 init failed");
      return NULL;
   }
   h->cfg = cfg;
   if (cfg != NULL) cfg->refcount++;

   obj = addon_new_hasher_object(env, globals->hasher_ctor_xxh128, h,
                                 xxh128_hasher_finalizer, &XXH128_HASHER_TAG);
   if (obj == NULL) {
      XXH3_freeState(h->state);
      xxh128_cfg_unref(h->cfg);
      free(h);
   }
   return obj;
}

static napi_value xxh128_default_create_hasher(napi_env env,
                                               napi_callback_info info) {
   (void)info;
   return xxh128_create_hasher_impl(env, NULL);
}

static napi_value xxh128_cfg_create_hasher(napi_env env,
                                           napi_callback_info info) {
   void *data = NULL;
   if (napi_get_cb_info(env, info, NULL, NULL, NULL, &data) != napi_ok) {
      return NULL;
   }
   return xxh128_create_hasher_impl(env, (XXH128Config *)data);
}

/* ── withSeed / withSecret factories ── */

static napi_value xxh128_build_bound(napi_env env, XXH128Config *cfg) {
   napi_value out = NULL;
   napi_value fn_hash = NULL;
   napi_value fn_hex = NULL;
   napi_value fn_into = NULL;
   napi_value fn_create = NULL;
   napi_callback cb_hash =
       cfg->mode == XXH128_MODE_SECRET ? xxh128_secret_hash : xxh128_seeded_hash;
   napi_callback cb_hex =
       cfg->mode == XXH128_MODE_SECRET ? xxh128_secret_hex : xxh128_seeded_hex;
   napi_callback cb_into =
       cfg->mode == XXH128_MODE_SECRET ? xxh128_secret_into : xxh128_seeded_into;

   if (napi_create_object(env, &out) != napi_ok) goto fail;

   fn_hash = addon_create_fn(env, "hash", cb_hash, cfg, xxh128_cfg_finalizer);
   if (fn_hash == NULL) goto fail;
   cfg->refcount++;

   fn_hex = addon_create_fn(env, "hashHex", cb_hex, cfg, xxh128_cfg_finalizer);
   if (fn_hex == NULL) goto fail;
   cfg->refcount++;

   fn_into =
       addon_create_fn(env, "hashInto", cb_into, cfg, xxh128_cfg_finalizer);
   if (fn_into == NULL) goto fail;
   cfg->refcount++;

   fn_create = addon_create_fn(env, "createHasher", xxh128_cfg_create_hasher,
                               cfg, xxh128_cfg_finalizer);
   if (fn_create == NULL) goto fail;
   cfg->refcount++;

   if (napi_set_named_property(env, out, "hash", fn_hash) != napi_ok ||
       napi_set_named_property(env, out, "hashHex", fn_hex) != napi_ok ||
       napi_set_named_property(env, out, "hashInto", fn_into) != napi_ok ||
       napi_set_named_property(env, out, "createHasher", fn_create) !=
           napi_ok) {
      goto fail;
   }

   xxh128_cfg_unref(cfg);
   return out;

fail:
   xxh128_cfg_unref(cfg);
   return NULL;
}

static napi_value xxh128_with_seed(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   uint64_t seed = 0;
   XXH128Config *cfg = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected seed argument");
      return NULL;
   }
   if (!addon_parse_seed64(env, arg, &seed)) return NULL;

   cfg = (XXH128Config *)malloc(sizeof(XXH128Config) + XXH3_SECRET_DEFAULT_SIZE);
   if (cfg == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   cfg->refcount = 1;
   cfg->mode = XXH128_MODE_SEED;
   cfg->seed = seed;
   cfg->secret_len = XXH3_SECRET_DEFAULT_SIZE;
   XXH3_generateSecret_fromSeed(cfg->secret, seed);

   return xxh128_build_bound(env, cfg);
}

static napi_value xxh128_with_secret(napi_env env, napi_callback_info info) {
   size_t argc = 2;
   napi_value args[2];
   BinarySlice secret;
   uint64_t seed = 0;
   int has_seed = 0;
   XXH128Config *cfg = NULL;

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

   cfg = (XXH128Config *)malloc(sizeof(XXH128Config) + secret.len);
   if (cfg == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   cfg->refcount = 1;
   cfg->mode = has_seed ? XXH128_MODE_SECRET_SEED : XXH128_MODE_SECRET;
   cfg->seed = seed;
   cfg->secret_len = secret.len;
   memcpy(cfg->secret, secret.ptr, secret.len);

   return xxh128_build_bound(env, cfg);
}

/* ── Module init ── */

int init_xxh128(napi_env env, napi_value exports, AddonGlobals *globals) {
   napi_value byte_len_val = NULL;
   napi_value ctor = NULL;
   napi_value ns = NULL;
   napi_property_descriptor hasher_props[7];
   napi_property_descriptor ns_props[7];

   if (napi_create_uint32(env, 16, &byte_len_val) != napi_ok) return 0;

   memset(hasher_props, 0, sizeof(hasher_props));
   hasher_props[0].utf8name = "byteLength";
   hasher_props[0].value = byte_len_val;
   hasher_props[0].attributes = napi_enumerable;
   hasher_props[1].utf8name = "update";
   hasher_props[1].method = xxh128_hasher_update;
   hasher_props[1].attributes = napi_default_method;
   hasher_props[2].utf8name = "digest";
   hasher_props[2].method = xxh128_hasher_digest;
   hasher_props[2].attributes = napi_default_method;
   hasher_props[3].utf8name = "digestHex";
   hasher_props[3].method = xxh128_hasher_digest_hex;
   hasher_props[3].attributes = napi_default_method;
   hasher_props[4].utf8name = "digestInto";
   hasher_props[4].method = xxh128_hasher_digest_into;
   hasher_props[4].attributes = napi_default_method;
   hasher_props[5].utf8name = "reset";
   hasher_props[5].method = xxh128_hasher_reset;
   hasher_props[5].attributes = napi_default_method;
   hasher_props[6].utf8name = "clone";
   hasher_props[6].method = xxh128_hasher_clone;
   hasher_props[6].attributes = napi_default_method;

   if (napi_define_class(env, "XXH128Hasher", NAPI_AUTO_LENGTH,
                         xxh128_hasher_ctor, NULL, 7, hasher_props,
                         &ctor) != napi_ok) {
      return 0;
   }
   if (napi_create_reference(env, ctor, 1, &globals->hasher_ctor_xxh128) !=
       napi_ok) {
      return 0;
   }

   if (napi_create_object(env, &ns) != napi_ok) return 0;

   memset(ns_props, 0, sizeof(ns_props));
   ns_props[0].utf8name = "hash";
   ns_props[0].method = xxh128_default_hash;
   ns_props[0].attributes = napi_default_jsproperty;
   ns_props[1].utf8name = "hashHex";
   ns_props[1].method = xxh128_default_hex;
   ns_props[1].attributes = napi_default_jsproperty;
   ns_props[2].utf8name = "hashInto";
   ns_props[2].method = xxh128_default_into;
   ns_props[2].attributes = napi_default_jsproperty;
   ns_props[3].utf8name = "createHasher";
   ns_props[3].method = xxh128_default_create_hasher;
   ns_props[3].attributes = napi_default_jsproperty;
   ns_props[4].utf8name = "withSeed";
   ns_props[4].method = xxh128_with_seed;
   ns_props[4].attributes = napi_default_jsproperty;
   ns_props[5].utf8name = "withSecret";
   ns_props[5].method = xxh128_with_secret;
   ns_props[5].attributes = napi_default_jsproperty;
   ns_props[6].utf8name = "Hasher";
   ns_props[6].value = ctor;
   ns_props[6].attributes = napi_default_jsproperty;

   if (napi_define_properties(env, ns, 7, ns_props) != napi_ok) return 0;
   if (napi_set_named_property(env, exports, "xxh128", ns) != napi_ok) return 0;
   return 1;
}
