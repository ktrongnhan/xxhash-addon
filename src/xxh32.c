#include "input.h"
#include "xxh_include.h"

typedef struct {
   uint32_t refcount;
   XXH32_hash_t seed;
} XXH32Config;

typedef struct {
   XXH32_state_t state;
   XXH32_hash_t seed;
} XXH32Hasher;

static void xxh32_cfg_unref(XXH32Config *cfg) {
   if (cfg != NULL && --cfg->refcount == 0) {
      free(cfg);
   }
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
   size_t argc = 1;
   napi_value arg = NULL;
   void *data = NULL;
   InputSlice slice;
   XXH32_hash_t seed;
   XXH32_hash_t sum;
   napi_value result = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, seeded ? &data : NULL) !=
       napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   seed = seeded ? ((XXH32Config *)data)->seed : 0;
   sum = XXH32(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   if (napi_create_uint32(env, sum, &result) != napi_ok) return NULL;
   return result;
}

static inline napi_value xxh32_one_hex(napi_env env, napi_callback_info info,
                                       int seeded) {
   size_t argc = 1;
   napi_value arg = NULL;
   void *data = NULL;
   InputSlice slice;
   XXH32_hash_t seed;
   XXH32_hash_t sum;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, seeded ? &data : NULL) !=
       napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected input argument");
      return NULL;
   }
   if (!addon_extract_hash_input(env, arg, &slice)) return NULL;

   seed = seeded ? ((XXH32Config *)data)->seed : 0;
   sum = XXH32(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   XXH32_canonicalFromHash(&canonical, sum);
   return addon_make_hex(env, canonical.digest, sizeof(canonical.digest));
}

static inline napi_value xxh32_one_into(napi_env env, napi_callback_info info,
                                        int seeded) {
   size_t argc = 3;
   napi_value args[3];
   void *data = NULL;
   uint8_t *out_ptr = NULL;
   InputSlice slice;
   XXH32_hash_t seed;
   XXH32_hash_t sum;
   XXH32_canonical_t canonical;

   if (napi_get_cb_info(env, info, &argc, args, NULL, seeded ? &data : NULL) !=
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

   seed = seeded ? ((XXH32Config *)data)->seed : 0;
   sum = XXH32(slice.ptr, slice.len, seed);
   addon_release_input(&slice);

   XXH32_canonicalFromHash(&canonical, sum);
   memcpy(out_ptr, canonical.digest, sizeof(canonical.digest));
   return args[1];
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

static napi_value xxh32_hasher_ctor(napi_env env, napi_callback_info info) {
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

static napi_value xxh32_hasher_update(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   napi_value jsthis = NULL;
   XXH32Hasher *h = NULL;
   InputSlice slice;

   if (napi_get_cb_info(env, info, &argc, &arg, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   if (!addon_unwrap_hasher(env, jsthis, &XXH32_HASHER_TAG, (void **)&h)) {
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
   if (!addon_unwrap_hasher(env, jsthis, &XXH32_HASHER_TAG, (void **)&h)) {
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
   if (!addon_unwrap_hasher(env, jsthis, &XXH32_HASHER_TAG, (void **)&h)) {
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
   if (!addon_unwrap_hasher(env, jsthis, &XXH32_HASHER_TAG, (void **)&h)) {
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
   if (!addon_unwrap_hasher(env, jsthis, &XXH32_HASHER_TAG, (void **)&h)) {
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
   if (!addon_unwrap_hasher(env, jsthis, &XXH32_HASHER_TAG, (void **)&src)) {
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
   dst->seed = src->seed;
   XXH32_copyState(&dst->state, &src->state);

   obj = addon_new_hasher_object(env, globals->hasher_ctor_xxh32, dst,
                                 xxh32_hasher_finalizer, &XXH32_HASHER_TAG);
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
   h->seed = seed;
   if (XXH32_reset(&h->state, seed) != XXH_OK) {
      free(h);
      napi_throw_error(env, NULL, "xxHash32 init failed");
      return NULL;
   }
   obj = addon_new_hasher_object(env, globals->hasher_ctor_xxh32, h,
                                 xxh32_hasher_finalizer, &XXH32_HASHER_TAG);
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
   void *data = NULL;
   if (napi_get_cb_info(env, info, NULL, NULL, NULL, &data) != napi_ok) {
      return NULL;
   }
   return xxh32_create_hasher_impl(env, ((XXH32Config *)data)->seed);
}

/* ── withSeed factory ── */

static napi_value xxh32_with_seed(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   uint32_t seed = 0;
   XXH32Config *cfg = NULL;
   napi_value out = NULL;
   napi_value fn_hash = NULL;
   napi_value fn_hex = NULL;
   napi_value fn_into = NULL;
   napi_value fn_create = NULL;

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
   cfg->refcount = 1;
   cfg->seed = seed;

   if (napi_create_object(env, &out) != napi_ok) goto fail;

   fn_hash = addon_create_fn(env, "hash", xxh32_seeded_hash, cfg,
                             xxh32_cfg_finalizer);
   if (fn_hash == NULL) goto fail;
   cfg->refcount++;

   fn_hex = addon_create_fn(env, "hashHex", xxh32_seeded_hex, cfg,
                            xxh32_cfg_finalizer);
   if (fn_hex == NULL) goto fail;
   cfg->refcount++;

   fn_into = addon_create_fn(env, "hashInto", xxh32_seeded_into, cfg,
                             xxh32_cfg_finalizer);
   if (fn_into == NULL) goto fail;
   cfg->refcount++;

   fn_create = addon_create_fn(env, "createHasher", xxh32_seeded_create_hasher,
                               cfg, xxh32_cfg_finalizer);
   if (fn_create == NULL) goto fail;
   cfg->refcount++;

   if (napi_set_named_property(env, out, "hash", fn_hash) != napi_ok ||
       napi_set_named_property(env, out, "hashHex", fn_hex) != napi_ok ||
       napi_set_named_property(env, out, "hashInto", fn_into) != napi_ok ||
       napi_set_named_property(env, out, "createHasher", fn_create) !=
           napi_ok) {
      goto fail;
   }

   xxh32_cfg_unref(cfg);
   return out;

fail:
   xxh32_cfg_unref(cfg);
   return NULL;
}

/* ── Module init ── */

int init_xxh32(napi_env env, napi_value exports, AddonGlobals *globals) {
   napi_value byte_len_val = NULL;
   napi_value ctor = NULL;
   napi_value ns = NULL;
   napi_property_descriptor hasher_props[7];
   napi_property_descriptor ns_props[6];

   if (napi_create_uint32(env, 4, &byte_len_val) != napi_ok) return 0;

   hasher_props[0].utf8name = "byteLength";
   hasher_props[0].name = NULL;
   hasher_props[0].method = NULL;
   hasher_props[0].getter = NULL;
   hasher_props[0].setter = NULL;
   hasher_props[0].value = byte_len_val;
   hasher_props[0].attributes = napi_enumerable;
   hasher_props[0].data = NULL;

   hasher_props[1].utf8name = "update";
   hasher_props[1].name = NULL;
   hasher_props[1].method = xxh32_hasher_update;
   hasher_props[1].getter = NULL;
   hasher_props[1].setter = NULL;
   hasher_props[1].value = NULL;
   hasher_props[1].attributes = napi_default_method;
   hasher_props[1].data = NULL;

   hasher_props[2].utf8name = "digest";
   hasher_props[2].name = NULL;
   hasher_props[2].method = xxh32_hasher_digest;
   hasher_props[2].getter = NULL;
   hasher_props[2].setter = NULL;
   hasher_props[2].value = NULL;
   hasher_props[2].attributes = napi_default_method;
   hasher_props[2].data = NULL;

   hasher_props[3].utf8name = "digestHex";
   hasher_props[3].name = NULL;
   hasher_props[3].method = xxh32_hasher_digest_hex;
   hasher_props[3].getter = NULL;
   hasher_props[3].setter = NULL;
   hasher_props[3].value = NULL;
   hasher_props[3].attributes = napi_default_method;
   hasher_props[3].data = NULL;

   hasher_props[4].utf8name = "digestInto";
   hasher_props[4].name = NULL;
   hasher_props[4].method = xxh32_hasher_digest_into;
   hasher_props[4].getter = NULL;
   hasher_props[4].setter = NULL;
   hasher_props[4].value = NULL;
   hasher_props[4].attributes = napi_default_method;
   hasher_props[4].data = NULL;

   hasher_props[5].utf8name = "reset";
   hasher_props[5].name = NULL;
   hasher_props[5].method = xxh32_hasher_reset;
   hasher_props[5].getter = NULL;
   hasher_props[5].setter = NULL;
   hasher_props[5].value = NULL;
   hasher_props[5].attributes = napi_default_method;
   hasher_props[5].data = NULL;

   hasher_props[6].utf8name = "clone";
   hasher_props[6].name = NULL;
   hasher_props[6].method = xxh32_hasher_clone;
   hasher_props[6].getter = NULL;
   hasher_props[6].setter = NULL;
   hasher_props[6].value = NULL;
   hasher_props[6].attributes = napi_default_method;
   hasher_props[6].data = NULL;

   if (napi_define_class(env, "XXH32Hasher", NAPI_AUTO_LENGTH,
                         xxh32_hasher_ctor, NULL, 7, hasher_props,
                         &ctor) != napi_ok) {
      return 0;
   }
   if (napi_create_reference(env, ctor, 1, &globals->hasher_ctor_xxh32) !=
       napi_ok) {
      return 0;
   }

   if (napi_create_object(env, &ns) != napi_ok) return 0;

   memset(ns_props, 0, sizeof(ns_props));
   ns_props[0].utf8name = "hash";
   ns_props[0].method = xxh32_default_hash;
   ns_props[0].attributes = napi_default_jsproperty;
   ns_props[1].utf8name = "hashHex";
   ns_props[1].method = xxh32_default_hex;
   ns_props[1].attributes = napi_default_jsproperty;
   ns_props[2].utf8name = "hashInto";
   ns_props[2].method = xxh32_default_into;
   ns_props[2].attributes = napi_default_jsproperty;
   ns_props[3].utf8name = "createHasher";
   ns_props[3].method = xxh32_default_create_hasher;
   ns_props[3].attributes = napi_default_jsproperty;
   ns_props[4].utf8name = "withSeed";
   ns_props[4].method = xxh32_with_seed;
   ns_props[4].attributes = napi_default_jsproperty;
   ns_props[5].utf8name = "Hasher";
   ns_props[5].value = ctor;
   ns_props[5].attributes = napi_default_jsproperty;

   if (napi_define_properties(env, ns, 6, ns_props) != napi_ok) return 0;
   if (napi_set_named_property(env, exports, "xxh32", ns) != napi_ok) return 0;
   return 1;
}
