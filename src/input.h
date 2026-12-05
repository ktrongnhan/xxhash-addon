#ifndef XXHASH_ADDON_INPUT_H_
#define XXHASH_ADDON_INPUT_H_

#include "common.h"

/*
 * Native stack buffer for short UTF-8 strings (JS routes <= 48 UTF-16 units
 * here; 48 * 3 = 144 worst-case UTF-8 bytes, well within 192 bytes).
 */
#define INPUT_STACK_CAP 192
/* +4 bytes for worst-case multi-byte UTF-8 truncation margin, +1 for NUL */
#define INPUT_STACK_BUF_SIZE (INPUT_STACK_CAP + 5)

typedef struct {
   const void *ptr;
   size_t len;
   char *heap_buf; /* non-NULL only if raw binding receives > INPUT_STACK_CAP string */
   char stack_buf[INPUT_STACK_BUF_SIZE];
} InputSlice;

typedef struct {
   const void *ptr;
   size_t len;
} BinarySlice;

/* Returns element byte shift (0..3), or -1 if unknown / unwritten by runtime */
static inline int addon_typedarray_shift(napi_typedarray_type t) {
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
      /* Forward-compat: Float16Array enum value 11 when built w/ older headers */
      return (int)t == 11 ? 1 : -1;
   }
}

/* Cold-path helpers implemented in src/input.c */
int addon_check_typedarray_not_detached(napi_env env, napi_value ta);
int addon_get_typedarray_byte_length(napi_env env, napi_value ta,
                                     size_t *out_byte_len);
int addon_extract_long_string(napi_env env, napi_value str_val, size_t written,
                              InputSlice *slice);
int addon_extract_other_binary(napi_env env, napi_value arg,
                               const void **out_ptr, size_t *out_len);

/*
 * Optional prefix slice length (used by JS reused string scratch buffer so
 * medium strings avoid Buffer.subarray() and Buffer.from() allocations).
 */
static inline int addon_apply_slice_len(napi_env env, napi_value len_val,
                                        InputSlice *slice) {
   napi_valuetype vt;
   double d;
   uint64_t u;
   if (napi_typeof(env, len_val, &vt) != napi_ok) return 0;
   if (vt == napi_undefined) return 1;
   if (vt != napi_number) {
      napi_throw_type_error(env, NULL, "Slice length must be a number");
      return 0;
   }
   if (napi_get_value_double(env, len_val, &d) != napi_ok) return 0;
   if (!(d >= 0.0 && d <= 9007199254740991.0)) {
      napi_throw_range_error(env, NULL,
                             "Slice length must be a non-negative integer");
      return 0;
   }
   u = (uint64_t)d;
   if ((double)u != d || u > (uint64_t)slice->len) {
      napi_throw_range_error(env, NULL, "Slice length exceeds input length");
      return 0;
   }
   slice->len = (size_t)u;
   return 1;
}

/*
 * Fast-path HashInput extractor (Uint8Array/Buffer/TypedArray, string,
 * ArrayBuffer, DataView, SharedArrayBuffer).
 * Returns 1 on success, 0 on error (with JS TypeError thrown).
 */
static inline int addon_extract_hash_input(napi_env env, napi_value arg,
                                           InputSlice *slice) {
   /* Initialize to sentinel -1 so Node 24.0-24.13.0 Float16Array is detected */
   napi_typedarray_type ta_type = (napi_typedarray_type)-1;
   size_t elem_len = 0;
   void *data = NULL;
   size_t written = 0;

   slice->heap_buf = NULL;

   /* Fast path 1: Buffer / Uint8Array / any TypedArray (1 N-API call!) */
   if (napi_get_typedarray_info(env, arg, &ta_type, &elem_len, &data, NULL,
                                NULL) == napi_ok) {
      size_t byte_len;
      if (ta_type == napi_uint8_array) {
         byte_len = elem_len;
      } else {
         int shift = addon_typedarray_shift(ta_type);
         if (shift >= 0) {
            byte_len = elem_len << (size_t)shift;
         } else if (!addon_get_typedarray_byte_length(env, arg, &byte_len)) {
            return 0;
         }
      }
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

   /* Fast path 2: UTF-8 string <= INPUT_STACK_CAP bytes on stack (0 malloc!) */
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

/*
 * BinaryInput-only extractor (rejects strings — used for withSecret).
 */
static inline int addon_extract_binary_input(napi_env env, napi_value arg,
                                             BinarySlice *slice) {
   napi_typedarray_type ta_type = (napi_typedarray_type)-1;
   size_t elem_len = 0;
   void *data = NULL;

   if (napi_get_typedarray_info(env, arg, &ta_type, &elem_len, &data, NULL,
                                NULL) == napi_ok) {
      size_t byte_len;
      if (ta_type == napi_uint8_array) {
         byte_len = elem_len;
      } else {
         int shift = addon_typedarray_shift(ta_type);
         if (shift >= 0) {
            byte_len = elem_len << (size_t)shift;
         } else if (!addon_get_typedarray_byte_length(env, arg, &byte_len)) {
            return 0;
         }
      }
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
