#include "common.h"

#ifdef XXHASH_DISPATCH
#include "xxh_x86dispatch.h"
#endif

#define HEX_ROW(h)                                                             \
   h "0" h "1" h "2" h "3" h "4" h "5" h "6" h "7" h "8" h "9" h "a" h "b" h   \
     "c" h "d" h "e" h "f"

const char addon_hex_pairs[513] =
    HEX_ROW("0") HEX_ROW("1") HEX_ROW("2") HEX_ROW("3") HEX_ROW("4")
    HEX_ROW("5") HEX_ROW("6") HEX_ROW("7") HEX_ROW("8") HEX_ROW("9")
    HEX_ROW("a") HEX_ROW("b") HEX_ROW("c") HEX_ROW("d") HEX_ROW("e")
    HEX_ROW("f");

#undef HEX_ROW

static void delete_ref_if_set(napi_env env, napi_ref ref) {
   if (ref != NULL) {
      napi_delete_reference(env, ref);
   }
}

static void addon_globals_finalizer(napi_env env, void *data, void *hint) {
   AddonGlobals *g = (AddonGlobals *)data;
   (void)hint;
   if (g == NULL) return;
   delete_ref_if_set(env, g->sab_byte_length_getter);
   delete_ref_if_set(env, g->uint8_array_ctor);
   delete_ref_if_set(env, g->hasher_ctor_xxh32);
   delete_ref_if_set(env, g->hasher_ctor_xxh64);
   delete_ref_if_set(env, g->hasher_ctor_xxh3);
   delete_ref_if_set(env, g->hasher_ctor_xxh128);
   free(g);
}

napi_value addon_hasher_ctor(napi_env env, napi_callback_info info) {
   AddonGlobals *globals = NULL;
   napi_value jsthis = NULL;
   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL || !globals->constructing_hasher) {
      napi_throw_type_error(
          env, NULL,
          "Hasher cannot be constructed directly; use createHasher()");
      return NULL;
   }
   if (napi_get_cb_info(env, info, NULL, NULL, &jsthis, NULL) != napi_ok) {
      return NULL;
   }
   return jsthis;
}

napi_value addon_new_hasher_object(napi_env env, napi_ref ctor_ref,
                                   void *native_obj, napi_finalize finalizer) {
   AddonGlobals *globals = NULL;
   napi_value ctor = NULL;
   napi_value obj = NULL;

   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL) {
      return NULL;
   }
   if (napi_get_reference_value(env, ctor_ref, &ctor) != napi_ok) {
      return NULL;
   }

   globals->constructing_hasher = 1;
   if (napi_new_instance(env, ctor, 0, NULL, &obj) != napi_ok) {
      globals->constructing_hasher = 0;
      return NULL;
   }
   globals->constructing_hasher = 0;

   if (napi_wrap(env, obj, native_obj, finalizer, NULL, NULL) != napi_ok) {
      return NULL;
   }
   return obj;
}

int addon_register_algorithm(napi_env env, napi_value exports,
                             const char *algo_name, const char *class_name,
                             uint32_t byte_length, napi_ref *out_ctor_ref,
                             napi_callback cb_hash, napi_callback cb_hex,
                             napi_callback cb_into, napi_callback cb_create,
                             napi_callback cb_bound_hash,
                             napi_callback cb_bound_hex,
                             napi_callback cb_bound_into,
                             napi_callback cb_bound_create,
                             napi_callback cb_with_seed,
                             napi_callback cb_with_secret,
                             napi_callback cb_update, napi_callback cb_digest,
                             napi_callback cb_digest_hex,
                             napi_callback cb_digest_into,
                             napi_callback cb_reset, napi_callback cb_clone) {
   napi_value byte_len_val = NULL;
   napi_value ctor = NULL;
   napi_value ns = NULL;
   napi_property_descriptor hasher_props[7];
   napi_property_descriptor ns_props[11];
   size_t ns_count = 0;

   if (napi_create_uint32(env, byte_length, &byte_len_val) != napi_ok) return 0;

   memset(hasher_props, 0, sizeof(hasher_props));
   hasher_props[0].utf8name = "byteLength";
   hasher_props[0].value = byte_len_val;
   hasher_props[0].attributes = napi_enumerable;
   hasher_props[1].utf8name = "update";
   hasher_props[1].method = cb_update;
   hasher_props[1].attributes = napi_default_method;
   hasher_props[2].utf8name = "digest";
   hasher_props[2].method = cb_digest;
   hasher_props[2].attributes = napi_default_method;
   hasher_props[3].utf8name = "digestHex";
   hasher_props[3].method = cb_digest_hex;
   hasher_props[3].attributes = napi_default_method;
   hasher_props[4].utf8name = "digestInto";
   hasher_props[4].method = cb_digest_into;
   hasher_props[4].attributes = napi_default_method;
   hasher_props[5].utf8name = "reset";
   hasher_props[5].method = cb_reset;
   hasher_props[5].attributes = napi_default_method;
   hasher_props[6].utf8name = "clone";
   hasher_props[6].method = cb_clone;
   hasher_props[6].attributes = napi_default_method;

   if (napi_define_class(env, class_name, NAPI_AUTO_LENGTH, addon_hasher_ctor,
                         NULL, 7, hasher_props, &ctor) != napi_ok) {
      return 0;
   }
   if (napi_create_reference(env, ctor, 1, out_ctor_ref) != napi_ok) return 0;
   if (napi_create_object(env, &ns) != napi_ok) return 0;

   memset(ns_props, 0, sizeof(ns_props));
   ns_props[ns_count].utf8name = "hash";
   ns_props[ns_count].method = cb_hash;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "hashHex";
   ns_props[ns_count].method = cb_hex;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "hashInto";
   ns_props[ns_count].method = cb_into;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "createHasher";
   ns_props[ns_count].method = cb_create;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "boundHash";
   ns_props[ns_count].method = cb_bound_hash;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "boundHashHex";
   ns_props[ns_count].method = cb_bound_hex;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "boundHashInto";
   ns_props[ns_count].method = cb_bound_into;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "boundCreateHasher";
   ns_props[ns_count].method = cb_bound_create;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   ns_props[ns_count].utf8name = "withSeed";
   ns_props[ns_count].method = cb_with_seed;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   if (cb_with_secret != NULL) {
      ns_props[ns_count].utf8name = "withSecret";
      ns_props[ns_count].method = cb_with_secret;
      ns_props[ns_count++].attributes = napi_default_jsproperty;
   }

   ns_props[ns_count].utf8name = "Hasher";
   ns_props[ns_count].value = ctor;
   ns_props[ns_count++].attributes = napi_default_jsproperty;

   if (napi_define_properties(env, ns, ns_count, ns_props) != napi_ok) return 0;
   if (napi_set_named_property(env, exports, algo_name, ns) != napi_ok) return 0;
   return 1;
}

napi_value addon_create_bound_cfg(napi_env env, void *cfg, uint32_t *refcount,
                                  napi_finalize finalizer) {
   napi_value obj = NULL;
   if (napi_create_object(env, &obj) != napi_ok) return NULL;
   /* Use napi_wrap (RefTracker-backed) so Node cleans up on both GC and env teardown */
   if (napi_wrap(env, obj, cfg, finalizer, NULL, NULL) != napi_ok) {
      return NULL;
   }
   (*refcount)++;
   return obj;
}

/* Cache Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength').get */
static void cache_sab_brand_getter(napi_env env, napi_value global_obj,
                                   AddonGlobals *globals) {
   napi_value sab_ctor = NULL;
   napi_value sab_proto = NULL;
   napi_value obj_ctor = NULL;
   napi_value get_desc = NULL;
   napi_value key_str = NULL;
   napi_value args[2];
   napi_value desc = NULL;
   napi_value getter = NULL;
   napi_valuetype vt;

   if (napi_get_named_property(env, global_obj, "SharedArrayBuffer",
                               &sab_ctor) != napi_ok ||
       napi_typeof(env, sab_ctor, &vt) != napi_ok || vt != napi_function) {
      return;
   }
   if (napi_get_named_property(env, sab_ctor, "prototype", &sab_proto) !=
           napi_ok ||
       napi_get_named_property(env, global_obj, "Object", &obj_ctor) !=
           napi_ok ||
       napi_get_named_property(env, obj_ctor, "getOwnPropertyDescriptor",
                               &get_desc) != napi_ok ||
       napi_create_string_utf8(env, "byteLength", NAPI_AUTO_LENGTH, &key_str) !=
           napi_ok) {
      return;
   }
   args[0] = sab_proto;
   args[1] = key_str;
   if (napi_call_function(env, obj_ctor, get_desc, 2, args, &desc) != napi_ok ||
       napi_typeof(env, desc, &vt) != napi_ok || vt != napi_object) {
      return;
   }
   if (napi_get_named_property(env, desc, "get", &getter) == napi_ok &&
       napi_typeof(env, getter, &vt) == napi_ok && vt == napi_function) {
      (void)napi_create_reference(env, getter, 1,
                                  &globals->sab_byte_length_getter);
   }
}

static napi_value init_all(napi_env env, napi_value exports) {
   AddonGlobals *globals = NULL;
   napi_value global_obj = NULL;
   napi_value u8_ctor = NULL;
   napi_valuetype vt;

#ifdef XXHASH_DISPATCH
   (void)XXH_featureTest();
#endif

   globals = (AddonGlobals *)calloc(1, sizeof(AddonGlobals));
   if (globals == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }
   if (napi_set_instance_data(env, globals, addon_globals_finalizer, NULL) !=
       napi_ok) {
      free(globals);
      return NULL;
   }

   if (napi_get_global(env, &global_obj) != napi_ok) return NULL;

   if (napi_get_named_property(env, global_obj, "Uint8Array", &u8_ctor) ==
           napi_ok &&
       napi_typeof(env, u8_ctor, &vt) == napi_ok && vt == napi_function) {
      if (napi_create_reference(env, u8_ctor, 1, &globals->uint8_array_ctor) !=
          napi_ok) {
         return NULL;
      }
   }

   cache_sab_brand_getter(env, global_obj, globals);

   if (!init_xxh32(env, exports, globals) ||
       !init_xxh64(env, exports, globals) ||
       !init_xxh3(env, exports, globals) ||
       !init_xxh128(env, exports, globals)) {
      return NULL;
   }

   return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_all)
