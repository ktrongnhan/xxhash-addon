#include "input.h"

int addon_check_typedarray_not_detached(napi_env env, napi_value ta) {
   napi_value backing = NULL;
   bool detached = false;
   if (napi_get_typedarray_info(env, ta, NULL, NULL, NULL, &backing, NULL) ==
           napi_ok &&
       napi_is_detached_arraybuffer(env, backing, &detached) == napi_ok &&
       detached) {
      napi_throw_type_error(env, NULL, "Cannot hash a detached ArrayBuffer");
      return 0;
   }
   return 1;
}

/*
 * Fallback for TypedArrays whose napi_typedarray_type is unknown or unwritten
 * (e.g. Float16Array on Node 24.0.0-24.13.0). Calls V8's brand-checked
 * %TypedArray%.prototype.byteLength getter so no user JS executes.
 */
int addon_get_typedarray_byte_length(napi_env env, napi_value ta,
                                     size_t *out_byte_len) {
   AddonGlobals *globals = NULL;
   napi_value getter = NULL;
   napi_value len_val = NULL;
   int64_t len64 = 0;

   if (napi_get_instance_data(env, (void **)&globals) != napi_ok ||
       globals == NULL || globals->ta_byte_length_getter == NULL) {
      napi_throw_type_error(env, NULL, "Unsupported TypedArray type");
      return 0;
   }
   if (napi_get_reference_value(env, globals->ta_byte_length_getter, &getter) !=
       napi_ok) {
      return 0;
   }
   if (napi_call_function(env, ta, getter, 0, NULL, &len_val) != napi_ok) {
      return 0;
   }
   if (napi_get_value_int64(env, len_val, &len64) != napi_ok || len64 < 0) {
      napi_throw_type_error(env, NULL, "Unsupported TypedArray type");
      return 0;
   }
   *out_byte_len = (size_t)len64;
   return 1;
}

int addon_extract_long_string(napi_env env, napi_value str_val, size_t written,
                              InputSlice *slice) {
   size_t full_len = 0;
   char *buf;
   if (napi_get_value_string_utf8(env, str_val, NULL, 0, &full_len) !=
       napi_ok) {
      return 0;
   }
   if (full_len == written) {
      slice->ptr = slice->stack_buf;
      slice->len = full_len;
      return 1;
   }
   buf = (char *)malloc(full_len + 1);
   if (buf == NULL) {
      napi_throw_error(env, NULL, "Out of memory");
      return 0;
   }
   if (napi_get_value_string_utf8(env, str_val, buf, full_len + 1, &written) !=
       napi_ok) {
      free(buf);
      return 0;
   }
   slice->heap_buf = buf;
   slice->ptr = buf;
   slice->len = written;
   return 1;
}

int addon_extract_other_binary(napi_env env, napi_value arg,
                               const void **out_ptr, size_t *out_len) {
   void *data = NULL;
   size_t byte_len = 0;
   napi_value backing = NULL;
   AddonGlobals *globals = NULL;

   /* ArrayBuffer */
   if (napi_get_arraybuffer_info(env, arg, &data, &byte_len) == napi_ok) {
      if (byte_len == 0) {
         bool detached = false;
         if (napi_is_detached_arraybuffer(env, arg, &detached) == napi_ok &&
             detached) {
            napi_throw_type_error(env, NULL,
                                  "Cannot hash a detached ArrayBuffer");
            return 0;
         }
         *out_ptr = "";
         *out_len = 0;
         return 1;
      }
      *out_ptr = data;
      *out_len = byte_len;
      return 1;
   }

   /* DataView (also handles DataView over SharedArrayBuffer) */
   if (napi_get_dataview_info(env, arg, &byte_len, &data, &backing, NULL) ==
       napi_ok) {
      if (byte_len == 0) {
         bool detached = false;
         if (napi_is_detached_arraybuffer(env, backing, &detached) == napi_ok &&
             detached) {
            napi_throw_type_error(env, NULL,
                                  "Cannot hash a detached ArrayBuffer");
            return 0;
         }
         *out_ptr = "";
         *out_len = 0;
         return 1;
      }
      *out_ptr = data;
      *out_len = byte_len;
      return 1;
   }

   /*
    * Bare SharedArrayBuffer (N-API v8 portable): use the genuine V8 brand-check
    * getter SharedArrayBuffer.prototype.byteLength so fake objects inheriting
    * SharedArrayBuffer.prototype are rejected and no user JS executes.
    */
   if (napi_get_instance_data(env, (void **)&globals) == napi_ok &&
       globals != NULL && globals->sab_byte_length_getter != NULL &&
       globals->uint8_array_ctor != NULL) {
      napi_value getter = NULL;
      napi_value ignored_len = NULL;
      napi_status brand_status;
      if (napi_get_reference_value(env, globals->sab_byte_length_getter,
                                   &getter) == napi_ok) {
         brand_status =
             napi_call_function(env, arg, getter, 0, NULL, &ignored_len);
         if (brand_status == napi_ok) {
            napi_value u8_ctor = NULL;
            napi_value view = NULL;
            napi_typedarray_type ta_type = (napi_typedarray_type)-1;
            if (napi_get_reference_value(env, globals->uint8_array_ctor,
                                         &u8_ctor) == napi_ok &&
                napi_new_instance(env, u8_ctor, 1, &arg, &view) == napi_ok &&
                napi_get_typedarray_info(env, view, &ta_type, &byte_len, &data,
                                         NULL, NULL) == napi_ok) {
               *out_ptr = byte_len ? data : "";
               *out_len = byte_len;
               return 1;
            }
            return 0;
         }
         /* Clear TypeError thrown by the brand check on non-SharedArrayBuffer */
         if (brand_status == napi_pending_exception) {
            napi_value exc = NULL;
            napi_get_and_clear_last_exception(env, &exc);
         }
      }
   }

   napi_throw_type_error(
       env, NULL,
       "Input must be a Buffer, TypedArray, DataView, ArrayBuffer, "
       "SharedArrayBuffer, or string");
   return 0;
}
