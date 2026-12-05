#include "input.h"
#include "xxh_include.h"

/* 512-byte lookup table: 2 ASCII hex chars per byte (0x00 -> "00" ... 0xff -> "ff") */
const char addon_hex_pairs[513] =
    "000102030405060708090a0b0c0d0e0f"
    "101112131415161718191a1b1c1d1e1f"
    "202122232425262728292a2b2c2d2e2f"
    "303132333435363738393a3b3c3d3e3f"
    "404142434445464748494a4b4c4d4e4f"
    "505152535455565758595a5b5c5d5e5f"
    "606162636465666768696a6b6c6d6e6f"
    "707172737475767778797a7b7c7d7e7f"
    "808182838485868788898a8b8c8d8e8f"
    "909192939495969798999a9b9c9d9e9f"
    "a0a1a2a3a4a5a6a7a8a9aaabacadaeaf"
    "b0b1b2b3b4b5b6b7b8b9babbbcbdbebf"
    "c0c1c2c3c4c5c6c7c8c9cacbcccdcecf"
    "d0d1d2d3d4d5d6d7d8d9dadbdcdddedf"
    "e0e1e2e3e4e5e6e7e8e9eaebecedeeef"
    "f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff";

static void cleanup_globals(napi_env env, void *data, void *hint) {
   AddonGlobals *g = (AddonGlobals *)data;
   (void)hint;
   if (g == NULL) return;
   if (g->sab_byte_length_getter != NULL) {
      napi_delete_reference(env, g->sab_byte_length_getter);
   }
   if (g->ta_byte_length_getter != NULL) {
      napi_delete_reference(env, g->ta_byte_length_getter);
   }
   if (g->uint8_array_ctor != NULL) {
      napi_delete_reference(env, g->uint8_array_ctor);
   }
   free(g);
}

int addon_register_algorithm(napi_env env, napi_value exports,
                             const AlgoSpec *spec) {
   napi_value ns = NULL;
   napi_property_descriptor props[15];
   size_t count = 0;

   if (napi_create_object(env, &ns) != napi_ok) return 0;
   memset(props, 0, sizeof(props));

   props[count].utf8name = "hash";
   props[count].method = spec->hash;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "hashHex";
   props[count].method = spec->hash_hex;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "hashInto";
   props[count].method = spec->hash_into;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "hashSeeded";
   props[count].method = spec->hash_seeded;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "hashHexSeeded";
   props[count].method = spec->hash_hex_seeded;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "hashIntoSeeded";
   props[count].method = spec->hash_into_seeded;
   props[count++].attributes = napi_default_jsproperty;

   if (spec->hash_secret != NULL) {
      props[count].utf8name = "hashSecret";
      props[count].method = spec->hash_secret;
      props[count++].attributes = napi_default_jsproperty;

      props[count].utf8name = "hashHexSecret";
      props[count].method = spec->hash_hex_secret;
      props[count++].attributes = napi_default_jsproperty;

      props[count].utf8name = "hashIntoSecret";
      props[count].method = spec->hash_into_secret;
      props[count++].attributes = napi_default_jsproperty;
   }

   props[count].utf8name = "reset";
   props[count].method = spec->reset;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "update";
   props[count].method = spec->update;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "digest";
   props[count].method = spec->digest;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "digestHex";
   props[count].method = spec->digest_hex;
   props[count++].attributes = napi_default_jsproperty;

   props[count].utf8name = "digestInto";
   props[count].method = spec->digest_into;
   props[count++].attributes = napi_default_jsproperty;

   if (spec->clone_state != NULL) {
      props[count].utf8name = "cloneState";
      props[count].method = spec->clone_state;
      props[count++].attributes = napi_default_jsproperty;
   }

   if (napi_define_properties(env, ns, count, props) != napi_ok) return 0;
   if (napi_set_named_property(env, exports, spec->algo_name, ns) != napi_ok) {
      return 0;
   }
   return 1;
}

/* Validates any BinaryInput secret (>= 136 bytes) and returns a private Uint8Array copy */
static napi_value addon_copy_secret(napi_env env, napi_callback_info info) {
   size_t argc = 1;
   napi_value arg = NULL;
   BinarySlice secret;
   napi_value ab = NULL;
   void *dst = NULL;
   napi_value u8 = NULL;

   if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok) {
      return NULL;
   }
   if (argc < 1) {
      napi_throw_type_error(env, NULL, "Expected secret argument");
      return NULL;
   }
   if (!addon_extract_binary_input(env, arg, &secret)) return NULL;
   if (secret.len < XXH3_SECRET_SIZE_MIN) {
      napi_throw_range_error(env, NULL,
                             "Secret must be at least 136 bytes long");
      return NULL;
   }
   if (napi_create_arraybuffer(env, secret.len, &dst, &ab) != napi_ok) {
      return NULL;
   }
   memcpy(dst, secret.ptr, secret.len);
   if (napi_create_typedarray(env, napi_uint8_array, secret.len, ab, 0, &u8) !=
       napi_ok) {
      return NULL;
   }
   return u8;
}

/* Cache Object.getOwnPropertyDescriptor(proto, 'byteLength').get */
static void cache_byte_length_getter(napi_env env, napi_value obj_ctor,
                                     napi_value get_desc, napi_value proto,
                                     napi_ref *out_ref) {
   napi_value key_str = NULL;
   napi_value args[2];
   napi_value desc = NULL;
   napi_value getter = NULL;
   napi_valuetype vt;

   if (napi_create_string_latin1(env, "byteLength", NAPI_AUTO_LENGTH,
                                 &key_str) != napi_ok) {
      return;
   }
   args[0] = proto;
   args[1] = key_str;
   if (napi_call_function(env, obj_ctor, get_desc, 2, args, &desc) != napi_ok) {
      return;
   }
   if (napi_typeof(env, desc, &vt) != napi_ok || vt != napi_object) return;
   if (napi_get_named_property(env, desc, "get", &getter) != napi_ok) return;
   if (napi_typeof(env, getter, &vt) != napi_ok || vt != napi_function) return;
   napi_create_reference(env, getter, 1, out_ref);
}

static void cache_brand_getters(napi_env env, napi_value global_obj,
                                AddonGlobals *globals) {
   napi_value obj_ctor = NULL;
   napi_value get_desc = NULL;
   napi_value ctor = NULL;
   napi_value proto = NULL;
   napi_value ta_proto = NULL;
   napi_valuetype vt;

   if (napi_get_named_property(env, global_obj, "Object", &obj_ctor) !=
           napi_ok ||
       napi_get_named_property(env, obj_ctor, "getOwnPropertyDescriptor",
                               &get_desc) != napi_ok) {
      return;
   }

   /* SharedArrayBuffer.prototype.byteLength */
   if (napi_get_named_property(env, global_obj, "SharedArrayBuffer", &ctor) ==
           napi_ok &&
       napi_typeof(env, ctor, &vt) == napi_ok && vt == napi_function &&
       napi_get_named_property(env, ctor, "prototype", &proto) == napi_ok) {
      cache_byte_length_getter(env, obj_ctor, get_desc, proto,
                               &globals->sab_byte_length_getter);
   }

   /* %TypedArray%.prototype.byteLength (Object.getPrototypeOf(Uint8Array.prototype)) */
   if (napi_get_named_property(env, global_obj, "Uint8Array", &ctor) ==
           napi_ok &&
       napi_typeof(env, ctor, &vt) == napi_ok && vt == napi_function &&
       napi_get_named_property(env, ctor, "prototype", &proto) == napi_ok &&
       napi_get_prototype(env, proto, &ta_proto) == napi_ok) {
      cache_byte_length_getter(env, obj_ctor, get_desc, ta_proto,
                               &globals->ta_byte_length_getter);
   }
}

static int set_uint32_prop(napi_env env, napi_value obj, const char *name,
                           uint32_t value) {
   napi_value v = NULL;
   if (napi_create_uint32(env, value, &v) != napi_ok) return 0;
   return napi_set_named_property(env, obj, name, v) == napi_ok;
}

static napi_value init_addon(napi_env env, napi_value exports) {
   AddonGlobals *globals = NULL;
   napi_value global_obj = NULL;
   napi_value u8_ctor = NULL;
   napi_value copy_secret_fn = NULL;
   napi_valuetype vt;

   globals = (AddonGlobals *)calloc(1, sizeof(AddonGlobals));
   if (globals == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return NULL;
   }

   if (napi_get_global(env, &global_obj) != napi_ok) {
      free(globals);
      return NULL;
   }

   cache_brand_getters(env, global_obj, globals);

   if (napi_get_named_property(env, global_obj, "Uint8Array", &u8_ctor) ==
           napi_ok &&
       napi_typeof(env, u8_ctor, &vt) == napi_ok && vt == napi_function) {
      napi_create_reference(env, u8_ctor, 1, &globals->uint8_array_ctor);
   }

   if (napi_set_instance_data(env, globals, cleanup_globals, NULL) != napi_ok) {
      cleanup_globals(env, globals, NULL);
      return NULL;
   }

   if (!set_uint32_prop(env, exports, "stateSize32",
                        (uint32_t)sizeof(XXH32_state_t)) ||
       !set_uint32_prop(env, exports, "stateSize64",
                        (uint32_t)sizeof(XXH64_state_t)) ||
       !set_uint32_prop(env, exports, "stateSize3",
                        (uint32_t)(sizeof(XXH3_state_t) + 64u))) {
      return NULL;
   }

   if (napi_create_function(env, "copySecret", NAPI_AUTO_LENGTH,
                            addon_copy_secret, NULL,
                            &copy_secret_fn) != napi_ok ||
       napi_set_named_property(env, exports, "copySecret", copy_secret_fn) !=
           napi_ok) {
      return NULL;
   }

   if (!init_xxh32(env, exports)) return NULL;
   if (!init_xxh64(env, exports)) return NULL;
   if (!init_xxh3(env, exports)) return NULL;
   if (!init_xxh128(env, exports)) return NULL;

   return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_addon)
