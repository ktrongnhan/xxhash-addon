#ifndef XXHASH_ADDON_INPUT_H_
#define XXHASH_ADDON_INPUT_H_

#include "common.h"

#define INPUT_STACK_CAP 384
/* +4 bytes for worst-case multi-byte UTF-8 truncation margin, +1 for NUL */
#define INPUT_STACK_BUF_SIZE (INPUT_STACK_CAP + 5)

typedef struct {
   const void *ptr;
   size_t len;
   char *heap_buf; /* non-NULL only when UTF-8 string > INPUT_STACK_CAP */
   char stack_buf[INPUT_STACK_BUF_SIZE];
} InputSlice;

typedef struct {
   const void *ptr;
   size_t len;
} BinarySlice;

static inline size_t addon_typedarray_shift(napi_typedarray_type t) {
   switch (t) {
   case napi_int8_array:
   case napi_uint8_array:
   case napi_uint8_clamped_array:
      return 0;
   case napi_int16_array:
   case napi_uint16_array:
#ifdef NODE_API_HAS_FLOAT16_ARRAY
   case napi_float16_array:
#endif
      return 1;
   case napi_int32_array:
   case napi_uint32_array:
   case napi_float32_array:
      return 2;
   case napi_float64_array:
   case napi_bigint64_array:
   case napi_biguint64_array:
      return 3;
   default:
      /* Forward-compat: Float16Array enum value 11 on Node 24+ when built w/ older headers */
      return (int)t == 11 ? 1 : 0;
   }
}

/* Cold-path helpers implemented in src/input.c */
int addon_check_typedarray_not_detached(napi_env env, napi_value ta);
int addon_extract_long_string(napi_env env, napi_value str_val, size_t written,
                              InputSlice *slice);
int addon_extract_other_binary(napi_env env, napi_value arg,
                               const void **out_ptr, size_t *out_len);

/*
 * Fast-path HashInput extractor (Uint8Array/Buffer/TypedArray, string,
 * ArrayBuffer, DataView, SharedArrayBuffer).
 * Returns 1 on success, 0 on error (with JS TypeError thrown).
 */
static inline int addon_extract_hash_input(napi_env env, napi_value arg,
                                           InputSlice *slice) {
   napi_typedarray_type ta_type;
   size_t elem_len = 0;
   void *data = NULL;
   size_t written = 0;

   slice->heap_buf = NULL;

   /* Fast path 1: Buffer / Uint8Array / any TypedArray (1 N-API call!) */
   if (napi_get_typedarray_info(env, arg, &ta_type, &elem_len, &data, NULL,
                                NULL) == napi_ok) {
      size_t byte_len = (ta_type == napi_uint8_array)
                            ? elem_len
                            : (elem_len << addon_typedarray_shift(ta_type));
      if (byte_len == 0) {
         if (!addon_check_typedarray_not_detached(env, arg)) return 0;
         slice->ptr = "";
         slice->len = 0;
         return 1;
      }
      slice->ptr = data;
      slice->len = byte_len;
      return 1;
   }

   /* Fast path 2: UTF-8 string <= 1024 bytes on stack (0 malloc!) */
   if (napi_get_value_string_utf8(env, arg, slice->stack_buf,
                                  INPUT_STACK_BUF_SIZE, &written) == napi_ok) {
      if (written <= INPUT_STACK_CAP) {
         slice->ptr = written ? slice->stack_buf : "";
         slice->len = written;
         return 1;
      }
      return addon_extract_long_string(env, arg, written, slice);
   }

   /* Cold path: ArrayBuffer, DataView, bare SharedArrayBuffer, or TypeError */
   return addon_extract_other_binary(env, arg, &slice->ptr, &slice->len);
}

static inline void addon_release_input(InputSlice *slice) {
   if (slice->heap_buf != NULL) {
      free(slice->heap_buf);
      slice->heap_buf = NULL;
   }
}

/* Binary-only extractor for withSecret(secret) — rejects strings */
static inline int addon_extract_binary_input(napi_env env, napi_value arg,
                                             BinarySlice *slice) {
   napi_typedarray_type ta_type;
   size_t elem_len = 0;
   void *data = NULL;

   if (napi_get_typedarray_info(env, arg, &ta_type, &elem_len, &data, NULL,
                                NULL) == napi_ok) {
      size_t byte_len = (ta_type == napi_uint8_array)
                            ? elem_len
                            : (elem_len << addon_typedarray_shift(ta_type));
      if (byte_len == 0) {
         if (!addon_check_typedarray_not_detached(env, arg)) return 0;
         slice->ptr = "";
         slice->len = 0;
         return 1;
      }
      slice->ptr = data;
      slice->len = byte_len;
      return 1;
   }

   return addon_extract_other_binary(env, arg, &slice->ptr, &slice->len);
}

#endif /* XXHASH_ADDON_INPUT_H_ */
