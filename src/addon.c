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

const napi_type_tag XXH32_HASHER_TAG = {0x9d73a8b24c1f4011ULL,
                                        0x5e21c094a3f87101ULL};
const napi_type_tag XXH64_HASHER_TAG = {0x9d73a8b24c1f4012ULL,
                                        0x5e21c094a3f87102ULL};
const napi_type_tag XXH3_HASHER_TAG = {0x9d73a8b24c1f4013ULL,
                                       0x5e21c094a3f87103ULL};
const napi_type_tag XXH128_HASHER_TAG = {0x9d73a8b24c1f4014ULL,
                                         0x5e21c094a3f87104ULL};

static void delete_ref_if_set(napi_env env, napi_ref ref) {
   if (ref != NULL) {
      napi_delete_reference(env, ref);
   }
}

static void addon_globals_finalizer(napi_env env, void *data, void *hint) {
   AddonGlobals *g = (AddonGlobals *)data;
   (void)hint;
   if (g == NULL) return;
   delete_ref_if_set(env, g->shared_array_buffer_ctor);
   delete_ref_if_set(env, g->uint8_array_ctor);
   delete_ref_if_set(env, g->hasher_ctor_xxh32);
   delete_ref_if_set(env, g->hasher_ctor_xxh64);
   delete_ref_if_set(env, g->hasher_ctor_xxh3);
   delete_ref_if_set(env, g->hasher_ctor_xxh128);
   free(g);
}

napi_value addon_new_hasher_object(napi_env env, napi_ref ctor_ref,
                                   void *native_obj, napi_finalize finalizer,
                                   const napi_type_tag *tag) {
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

   if (napi_type_tag_object(env, obj, tag) != napi_ok) {
      return NULL;
   }
   if (napi_wrap(env, obj, native_obj, finalizer, NULL, NULL) != napi_ok) {
      return NULL;
   }
   return obj;
}

static napi_value init_all(napi_env env, napi_value exports) {
   AddonGlobals *globals = NULL;
   napi_value global_obj = NULL;
   napi_value sab_ctor = NULL;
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

   if (napi_get_named_property(env, global_obj, "SharedArrayBuffer",
                               &sab_ctor) == napi_ok &&
       napi_typeof(env, sab_ctor, &vt) == napi_ok && vt == napi_function) {
      if (napi_create_reference(env, sab_ctor, 1,
                                &globals->shared_array_buffer_ctor) !=
          napi_ok) {
         return NULL;
      }
   }

   if (!init_xxh32(env, exports, globals) ||
       !init_xxh64(env, exports, globals) ||
       !init_xxh3(env, exports, globals) ||
       !init_xxh128(env, exports, globals)) {
      return NULL;
   }

   return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_all)
