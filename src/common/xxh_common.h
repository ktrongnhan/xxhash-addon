#ifndef XXHASH_ADDON_COMMON_H
#define XXHASH_ADDON_COMMON_H

#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#define ADDON_HAS_NEON 1
#elif defined(__SSE2__) || defined(_M_X64) || (defined(_M_IX86_FP) && _M_IX86_FP >= 2)
#include <emmintrin.h>
#define ADDON_HAS_SSE2 1
#endif

#ifdef XXHASH_DISPATCH
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <pthread.h>
#endif
#endif

#define XXH_INLINE_ALL
#define XXH_STATIC_LINKING_ONLY
#ifdef XXHASH_DISPATCH
#define XXH_DISPATCH_DISABLE_REPLACE
#include "xxh_x86dispatch.h"
#else
#include "xxhash.h"
#endif

#if defined(__GNUC__) || defined(__clang__)
#define ADDON_LIKELY(x) __builtin_expect(!!(x), 1)
#define ADDON_UNLIKELY(x) __builtin_expect(!!(x), 0)
#define ADDON_NOINLINE __attribute__((noinline))
#define ADDON_UNUSED __attribute__((unused))
#elif defined(_MSC_VER)
#define ADDON_LIKELY(x) (x)
#define ADDON_UNLIKELY(x) (x)
#define ADDON_NOINLINE __declspec(noinline)
#define ADDON_UNUSED
#else
#define ADDON_LIKELY(x) (x)
#define ADDON_UNLIKELY(x) (x)
#define ADDON_NOINLINE
#define ADDON_UNUSED
#endif

#ifdef __cplusplus
extern "C" {
#endif

extern const char addon_hex_pairs[513];

#ifdef __cplusplus
}
#endif

typedef enum AddonAlgo {
  ADDON_ALGO_XXH32 = 0,
  ADDON_ALGO_XXH64 = 1,
  ADDON_ALGO_XXH3 = 2,
  ADDON_ALGO_XXH128 = 3
} AddonAlgo;

typedef enum AddonMode {
  ADDON_MODE_DEFAULT = 0,
  ADDON_MODE_SEED = 1,
  ADDON_MODE_SECRET = 2,
  ADDON_MODE_SECRET_AND_SEED = 3
} AddonMode;

typedef struct BoundContext {
  uint32_t refcount;
  uint8_t algo;
  uint8_t mode;
  uint32_t seed32;
  uint64_t seed64;
  size_t secret_len;
  uint8_t *secret_bytes; /* 64-byte-aligned trailing storage, or NULL */
  void *env_state;
  void *weak_handle;
  struct BoundContext *env_prev;
  struct BoundContext *env_next;
} BoundContext;

typedef struct HasherImpl {
  union {
    XXH3_state_t s3;
    XXH64_state_t s64;
    XXH32_state_t s32;
  } state; /* offset 0 -> guaranteed 64-byte aligned via addon_alloc_aligned64 */
  uint8_t algo;
  uint8_t mode;
  uint8_t freed;
  BoundContext *ctx;
  void *env_state;
  void *weak_handle;
  struct HasherImpl *env_prev;
  struct HasherImpl *env_next;
} HasherImpl;

/* Portable 64-byte-aligned allocator (C99-pedantic, MSVC/Clang/GCC/ASan safe) */
XXH_FORCE_INLINE void *addon_alloc_aligned64(size_t size) {
  void *raw = malloc(size + 64u + sizeof(void *));
  uintptr_t aligned;
  if (ADDON_UNLIKELY(raw == NULL)) return NULL;
  aligned = ((uintptr_t)raw + sizeof(void *) + (uintptr_t)63u) & ~(uintptr_t)63u;
  ((void **)aligned)[-1] = raw;
  return (void *)aligned;
}

XXH_FORCE_INLINE void addon_free_aligned64(void *ptr) {
  if (ptr != NULL) {
    free(((void **)ptr)[-1]);
  }
}

/* BoundContext lifecycle (owner tracks intrusive env list separately) */
static ADDON_UNUSED BoundContext *addon_bound_context_create(
    uint8_t algo,
    uint8_t mode,
    uint32_t seed32,
    uint64_t seed64,
    const uint8_t *secret,
    size_t secret_len) {
  size_t alloc_secret_len = 0;
  size_t header_padded;
  BoundContext *ctx;

  if (mode == ADDON_MODE_SECRET || mode == ADDON_MODE_SECRET_AND_SEED) {
    alloc_secret_len = secret_len;
  } else if (mode == ADDON_MODE_SEED &&
             (algo == ADDON_ALGO_XXH3 || algo == ADDON_ALGO_XXH128) &&
             seed64 != 0) {
    alloc_secret_len = XXH3_SECRET_DEFAULT_SIZE;
  }

  header_padded = (sizeof(BoundContext) + 63u) & ~(size_t)63u;
  ctx = (BoundContext *)addon_alloc_aligned64(header_padded + alloc_secret_len);
  if (ADDON_UNLIKELY(ctx == NULL)) return NULL;

  ctx->refcount = 1;
  ctx->algo = algo;
  ctx->mode = mode;
  ctx->seed32 = seed32;
  ctx->seed64 = seed64;
  ctx->secret_len = alloc_secret_len;
  ctx->env_state = NULL;
  ctx->weak_handle = NULL;
  ctx->env_prev = NULL;
  ctx->env_next = NULL;

  if (alloc_secret_len > 0) {
    ctx->secret_bytes = (uint8_t *)ctx + header_padded;
    if (mode == ADDON_MODE_SECRET || mode == ADDON_MODE_SECRET_AND_SEED) {
      memcpy(ctx->secret_bytes, secret, secret_len);
    } else {
      XXH3_generateSecret_fromSeed(ctx->secret_bytes, seed64);
    }
  } else {
    ctx->secret_bytes = NULL;
  }

  return ctx;
}

/* =========================================================================
 * Thread-safe eager x86 dispatch initialization
 * Eliminates MSVC XXH_DISPATCH_MAYBE_NULL worker_threads race/NULL-deref.
 * ========================================================================= */
#ifdef XXHASH_DISPATCH
static void addon_init_x86_dispatch_impl(void) {
  uint8_t dummy[256];
  XXH3_state_t *st;
  memset(dummy, 0, sizeof(dummy));
  (void)XXH3_64bits_dispatch(dummy, sizeof(dummy));
  (void)XXH3_64bits_withSeed_dispatch(dummy, sizeof(dummy), 1);
  (void)XXH3_64bits_withSecret_dispatch(dummy, sizeof(dummy), dummy, sizeof(dummy));
  (void)XXH3_128bits_dispatch(dummy, sizeof(dummy));
  (void)XXH3_128bits_withSeed_dispatch(dummy, sizeof(dummy), 1);
  (void)XXH3_128bits_withSecret_dispatch(dummy, sizeof(dummy), dummy, sizeof(dummy));
  st = (XXH3_state_t *)addon_alloc_aligned64(sizeof(XXH3_state_t));
  if (st != NULL) {
    XXH3_64bits_reset(st);
    (void)XXH3_64bits_update_dispatch(st, dummy, sizeof(dummy));
    XXH3_128bits_reset(st);
    (void)XXH3_128bits_update_dispatch(st, dummy, sizeof(dummy));
    addon_free_aligned64(st);
  }
}

#ifdef _WIN32
static INIT_ONCE g_addon_dispatch_once = INIT_ONCE_STATIC_INIT;
static BOOL CALLBACK addon_init_x86_dispatch_win(
    PINIT_ONCE init_once, PVOID param, PVOID *context) {
  (void)init_once;
  (void)param;
  (void)context;
  addon_init_x86_dispatch_impl();
  return TRUE;
}
static ADDON_UNUSED void addon_init_x86_dispatch(void) {
  InitOnceExecuteOnce(&g_addon_dispatch_once, addon_init_x86_dispatch_win, NULL, NULL);
}
#else
static pthread_once_t g_addon_dispatch_once = PTHREAD_ONCE_INIT;
static ADDON_UNUSED void addon_init_x86_dispatch(void) {
  pthread_once(&g_addon_dispatch_once, addon_init_x86_dispatch_impl);
}
#endif
#else
static ADDON_UNUSED void addon_init_x86_dispatch(void) {}
#endif

/* =========================================================================
 * Hybrid XXH3 / XXH128 one-shot & streaming wrappers:
 * - <= 240 B: inlined directly (zero cross-TU dispatch overhead on x86)
 * - > 240 B: runtime AVX2 / AVX-512 dispatch on x86, inlined NEON on ARM64
 * - withSeed > 240 B: uses pre-derived 192B secret (zero per-call derivation)
 * ========================================================================= */
XXH_FORCE_INLINE XXH64_hash_t addon_xxh3_64_default(const void *data, size_t len) {
#ifdef XXHASH_DISPATCH
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_64bits(data, len);
  }
  return XXH3_64bits_dispatch(data, len);
#else
  return XXH3_64bits(data, len);
#endif
}

XXH_FORCE_INLINE XXH64_hash_t addon_xxh3_64_seed(
    const void *data, size_t len, const BoundContext *ctx) {
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_64bits_withSeed(data, len, ctx->seed64);
  }
  if (ADDON_UNLIKELY(ctx->seed64 == 0)) {
#ifdef XXHASH_DISPATCH
    return XXH3_64bits_dispatch(data, len);
#else
    return XXH3_64bits(data, len);
#endif
  }
#ifdef XXHASH_DISPATCH
  return XXH3_64bits_withSecret_dispatch(data, len, ctx->secret_bytes, XXH3_SECRET_DEFAULT_SIZE);
#else
  return XXH3_64bits_withSecret(data, len, ctx->secret_bytes, XXH3_SECRET_DEFAULT_SIZE);
#endif
}

XXH_FORCE_INLINE XXH64_hash_t addon_xxh3_64_secret(
    const void *data, size_t len, const BoundContext *ctx) {
#ifdef XXHASH_DISPATCH
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_64bits_withSecret(data, len, ctx->secret_bytes, ctx->secret_len);
  }
  return XXH3_64bits_withSecret_dispatch(data, len, ctx->secret_bytes, ctx->secret_len);
#else
  return XXH3_64bits_withSecret(data, len, ctx->secret_bytes, ctx->secret_len);
#endif
}

XXH_FORCE_INLINE XXH64_hash_t addon_xxh3_64_secret_and_seed(
    const void *data, size_t len, const BoundContext *ctx) {
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_64bits_withSeed(data, len, ctx->seed64);
  }
#ifdef XXHASH_DISPATCH
  return XXH3_64bits_withSecret_dispatch(data, len, ctx->secret_bytes, ctx->secret_len);
#else
  return XXH3_64bits_withSecret(data, len, ctx->secret_bytes, ctx->secret_len);
#endif
}

XXH_FORCE_INLINE XXH128_hash_t addon_xxh3_128_default(const void *data, size_t len) {
#ifdef XXHASH_DISPATCH
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_128bits(data, len);
  }
  return XXH3_128bits_dispatch(data, len);
#else
  return XXH3_128bits(data, len);
#endif
}

XXH_FORCE_INLINE XXH128_hash_t addon_xxh3_128_seed(
    const void *data, size_t len, const BoundContext *ctx) {
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_128bits_withSeed(data, len, ctx->seed64);
  }
  if (ADDON_UNLIKELY(ctx->seed64 == 0)) {
#ifdef XXHASH_DISPATCH
    return XXH3_128bits_dispatch(data, len);
#else
    return XXH3_128bits(data, len);
#endif
  }
#ifdef XXHASH_DISPATCH
  return XXH3_128bits_withSecret_dispatch(data, len, ctx->secret_bytes, XXH3_SECRET_DEFAULT_SIZE);
#else
  return XXH3_128bits_withSecret(data, len, ctx->secret_bytes, XXH3_SECRET_DEFAULT_SIZE);
#endif
}

XXH_FORCE_INLINE XXH128_hash_t addon_xxh3_128_secret(
    const void *data, size_t len, const BoundContext *ctx) {
#ifdef XXHASH_DISPATCH
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_128bits_withSecret(data, len, ctx->secret_bytes, ctx->secret_len);
  }
  return XXH3_128bits_withSecret_dispatch(data, len, ctx->secret_bytes, ctx->secret_len);
#else
  return XXH3_128bits_withSecret(data, len, ctx->secret_bytes, ctx->secret_len);
#endif
}

XXH_FORCE_INLINE XXH128_hash_t addon_xxh3_128_secret_and_seed(
    const void *data, size_t len, const BoundContext *ctx) {
  if (ADDON_LIKELY(len <= XXH3_MIDSIZE_MAX)) {
    return XXH3_128bits_withSeed(data, len, ctx->seed64);
  }
#ifdef XXHASH_DISPATCH
  return XXH3_128bits_withSecret_dispatch(data, len, ctx->secret_bytes, ctx->secret_len);
#else
  return XXH3_128bits_withSecret(data, len, ctx->secret_bytes, ctx->secret_len);
#endif
}

/* =========================================================================
 * Register-staged streaming update for XXH32 & XXH64
 * Copies acc[4] to locals before calling XXH*_consumeLong so compilers prove
 * non-aliasing with input and eliminate all inner-loop stores.
 * ========================================================================= */
static ADDON_NOINLINE void addon_xxh32_update(
    XXH32_state_t *st, const void *data, size_t len) {
  const xxh_u8 *p = (const xxh_u8 *)data;
  const xxh_u8 *const bEnd = p + len;
  xxh_u32 acc[4];

  st->total_len_32 += (XXH32_hash_t)len;
  st->large_len |= (XXH32_hash_t)((len >= 16u) | (st->total_len_32 >= 16u));

  if (len < sizeof(st->buffer) - st->bufferedSize) {
    memcpy(st->buffer + st->bufferedSize, p, len);
    st->bufferedSize += (XXH32_hash_t)len;
    return;
  }

  acc[0] = st->acc[0];
  acc[1] = st->acc[1];
  acc[2] = st->acc[2];
  acc[3] = st->acc[3];

  if (st->bufferedSize) {
    size_t fill = sizeof(st->buffer) - st->bufferedSize;
    memcpy(st->buffer + st->bufferedSize, p, fill);
    p += fill;
    (void)XXH32_consumeLong(acc, st->buffer, sizeof(st->buffer), XXH_aligned);
    st->bufferedSize = 0;
  }

  if ((size_t)(bEnd - p) >= sizeof(st->buffer)) {
    p = XXH32_consumeLong(acc, p, (size_t)(bEnd - p), XXH_unaligned);
  }

  st->acc[0] = acc[0];
  st->acc[1] = acc[1];
  st->acc[2] = acc[2];
  st->acc[3] = acc[3];

  if (p < bEnd) {
    memcpy(st->buffer, p, (size_t)(bEnd - p));
    st->bufferedSize = (unsigned)(bEnd - p);
  }
}

static ADDON_NOINLINE void addon_xxh64_update(
    XXH64_state_t *st, const void *data, size_t len) {
  const xxh_u8 *p = (const xxh_u8 *)data;
  const xxh_u8 *const bEnd = p + len;
  xxh_u64 acc[4];

  st->total_len += len;
  if (len < sizeof(st->buffer) - st->bufferedSize) {
    memcpy(st->buffer + st->bufferedSize, p, len);
    st->bufferedSize += (XXH32_hash_t)len;
    return;
  }

  acc[0] = st->acc[0];
  acc[1] = st->acc[1];
  acc[2] = st->acc[2];
  acc[3] = st->acc[3];

  if (st->bufferedSize) {
    size_t fill = sizeof(st->buffer) - st->bufferedSize;
    memcpy(st->buffer + st->bufferedSize, p, fill);
    p += fill;
    (void)XXH64_consumeLong(acc, st->buffer, sizeof(st->buffer), XXH_aligned);
    st->bufferedSize = 0;
  }

  if ((size_t)(bEnd - p) >= sizeof(st->buffer)) {
    p = XXH64_consumeLong(acc, p, (size_t)(bEnd - p), XXH_unaligned);
  }

  st->acc[0] = acc[0];
  st->acc[1] = acc[1];
  st->acc[2] = acc[2];
  st->acc[3] = acc[3];

  if (p < bEnd) {
    memcpy(st->buffer, p, (size_t)(bEnd - p));
    st->bufferedSize = (unsigned)(bEnd - p);
  }
}

XXH_FORCE_INLINE void addon_xxh3_64_update(
    XXH3_state_t *st, const void *data, size_t len) {
#ifdef XXHASH_DISPATCH
  XXH3_64bits_update_dispatch(st, data, len);
#else
  XXH3_64bits_update(st, data, len);
#endif
}

XXH_FORCE_INLINE void addon_xxh3_128_update(
    XXH3_state_t *st, const void *data, size_t len) {
#ifdef XXHASH_DISPATCH
  XXH3_128bits_update_dispatch(st, data, len);
#else
  XXH3_128bits_update(st, data, len);
#endif
}

XXH_FORCE_INLINE void addon_hasher_reset(HasherImpl *h) {
  const BoundContext *ctx = h->ctx;
  switch (h->algo) {
    case ADDON_ALGO_XXH32:
      XXH32_reset(&h->state.s32, ctx ? ctx->seed32 : 0u);
      return;
    case ADDON_ALGO_XXH64:
      XXH64_reset(&h->state.s64, ctx ? ctx->seed64 : 0u);
      return;
    case ADDON_ALGO_XXH3:
    case ADDON_ALGO_XXH128:
      switch (h->mode) {
        case ADDON_MODE_DEFAULT:
          XXH3_64bits_reset(&h->state.s3);
          return;
        case ADDON_MODE_SEED:
          if (ctx->seed64 == 0) {
            XXH3_64bits_reset(&h->state.s3);
          } else {
            XXH3_64bits_reset_withSecretandSeed(
                &h->state.s3, ctx->secret_bytes, XXH3_SECRET_DEFAULT_SIZE, ctx->seed64);
          }
          return;
        case ADDON_MODE_SECRET:
          XXH3_64bits_reset_withSecret(&h->state.s3, ctx->secret_bytes, ctx->secret_len);
          return;
        case ADDON_MODE_SECRET_AND_SEED:
          XXH3_64bits_reset_withSecretandSeed(
              &h->state.s3, ctx->secret_bytes, ctx->secret_len, ctx->seed64);
          return;
      }
      return;
  }
}

XXH_FORCE_INLINE void addon_hasher_update(
    HasherImpl *h, const void *data, size_t len) {
  if (ADDON_UNLIKELY(len == 0)) return;
  switch (h->algo) {
    case ADDON_ALGO_XXH32:
      addon_xxh32_update(&h->state.s32, data, len);
      return;
    case ADDON_ALGO_XXH64:
      addon_xxh64_update(&h->state.s64, data, len);
      return;
    case ADDON_ALGO_XXH3:
      addon_xxh3_64_update(&h->state.s3, data, len);
      return;
    case ADDON_ALGO_XXH128:
      addon_xxh3_128_update(&h->state.s3, data, len);
      return;
  }
}

XXH_FORCE_INLINE void addon_hasher_copy_state(
    HasherImpl *dst, const HasherImpl *src) {
  dst->algo = src->algo;
  dst->mode = src->mode;
  dst->freed = 0;
  dst->ctx = src->ctx;
  switch (src->algo) {
    case ADDON_ALGO_XXH32:
      XXH32_copyState(&dst->state.s32, &src->state.s32);
      return;
    case ADDON_ALGO_XXH64:
      XXH64_copyState(&dst->state.s64, &src->state.s64);
      return;
    case ADDON_ALGO_XXH3:
    case ADDON_ALGO_XXH128:
      XXH3_copyState(&dst->state.s3, &src->state.s3);
      return;
  }
}

/* =========================================================================
 * Canonical byte & lowercase hex encoding
 * ========================================================================= */
XXH_FORCE_INLINE void addon_encode_hex(
    char *dst, const uint8_t *src, size_t byte_len) {
  size_t i;
  for (i = 0; i < byte_len; i++) {
    memcpy(dst + i * 2u, addon_hex_pairs + (size_t)src[i] * 2u, 2u);
  }
}

XXH_FORCE_INLINE void addon_write_canonical32(uint8_t *dst, XXH32_hash_t h) {
  XXH32_canonical_t c;
  XXH32_canonicalFromHash(&c, h);
  memcpy(dst, c.digest, 4u);
}

XXH_FORCE_INLINE void addon_write_canonical64(uint8_t *dst, XXH64_hash_t h) {
  XXH64_canonical_t c;
  XXH64_canonicalFromHash(&c, h);
  memcpy(dst, c.digest, 8u);
}

XXH_FORCE_INLINE void addon_write_canonical128(uint8_t *dst, XXH128_hash_t h) {
  XXH128_canonical_t c;
  XXH128_canonicalFromHash(&c, h);
  memcpy(dst, c.digest, 16u);
}

XXH_FORCE_INLINE void addon_write_hex32(char *dst, XXH32_hash_t h) {
  XXH32_canonical_t c;
  XXH32_canonicalFromHash(&c, h);
  addon_encode_hex(dst, c.digest, 4u);
}

XXH_FORCE_INLINE void addon_write_hex64(char *dst, XXH64_hash_t h) {
  XXH64_canonical_t c;
  XXH64_canonicalFromHash(&c, h);
  addon_encode_hex(dst, c.digest, 8u);
}

XXH_FORCE_INLINE void addon_write_hex128(char *dst, XXH128_hash_t h) {
  XXH128_canonical_t c;
  XXH128_canonicalFromHash(&c, h);
  addon_encode_hex(dst, c.digest, 16u);
}

XXH_FORCE_INLINE size_t addon_algo_byte_length(uint8_t algo) {
  switch (algo) {
    case ADDON_ALGO_XXH32:
      return 4u;
    case ADDON_ALGO_XXH64:
    case ADDON_ALGO_XXH3:
      return 8u;
    case ADDON_ALGO_XXH128:
      return 16u;
    default:
      return 0u;
  }
}

/* =========================================================================
 * SIMD ASCII check + Latin1 -> UTF-8 helper (for zero-copy FastOneByteString)
 * ========================================================================= */
XXH_FORCE_INLINE int addon_is_ascii(const uint8_t *p, size_t len) {
#if defined(ADDON_HAS_NEON)
  if (len >= 64u) {
    uint8x16_t acc = vdupq_n_u8(0);
    while (len >= 64u) {
      uint8x16_t v0 = vld1q_u8(p);
      uint8x16_t v1 = vld1q_u8(p + 16u);
      uint8x16_t v2 = vld1q_u8(p + 32u);
      uint8x16_t v3 = vld1q_u8(p + 48u);
      acc = vorrq_u8(acc, vorrq_u8(vorrq_u8(v0, v1), vorrq_u8(v2, v3)));
      p += 64u;
      len -= 64u;
    }
    if (ADDON_UNLIKELY((vmaxvq_u8(acc) & 0x80u) != 0)) return 0;
  }
  while (len >= 16u) {
    if (ADDON_UNLIKELY((vmaxvq_u8(vld1q_u8(p)) & 0x80u) != 0)) return 0;
    p += 16u;
    len -= 16u;
  }
#elif defined(ADDON_HAS_SSE2)
  if (len >= 64u) {
    __m128i acc = _mm_setzero_si128();
    while (len >= 64u) {
      __m128i v0 = _mm_loadu_si128((const __m128i *)(const void *)p);
      __m128i v1 = _mm_loadu_si128((const __m128i *)(const void *)(p + 16u));
      __m128i v2 = _mm_loadu_si128((const __m128i *)(const void *)(p + 32u));
      __m128i v3 = _mm_loadu_si128((const __m128i *)(const void *)(p + 48u));
      acc = _mm_or_si128(acc, _mm_or_si128(_mm_or_si128(v0, v1), _mm_or_si128(v2, v3)));
      p += 64u;
      len -= 64u;
    }
    if (ADDON_UNLIKELY(_mm_movemask_epi8(acc) != 0)) return 0;
  }
  while (len >= 16u) {
    __m128i v = _mm_loadu_si128((const __m128i *)(const void *)p);
    if (ADDON_UNLIKELY(_mm_movemask_epi8(v) != 0)) return 0;
    p += 16u;
    len -= 16u;
  }
#endif
  while (len >= 8u) {
    uint64_t w;
    memcpy(&w, p, 8u);
    if (ADDON_UNLIKELY((w & 0x8080808080808080ULL) != 0)) return 0;
    p += 8u;
    len -= 8u;
  }
  while (len > 0u) {
    if (ADDON_UNLIKELY((*p & 0x80u) != 0)) return 0;
    p++;
    len--;
  }
  return 1;
}

XXH_FORCE_INLINE size_t addon_latin1_to_utf8(
    const uint8_t *src, size_t len, uint8_t *dst) {
  size_t i = 0;
  size_t out = 0;
#if defined(ADDON_HAS_NEON)
  while (i + 16u <= len) {
    uint8x16_t v = vld1q_u8(src + i);
    if ((vmaxvq_u8(v) & 0x80u) == 0u) {
      vst1q_u8(dst + out, v);
      out += 16u;
      i += 16u;
    } else if (vminvq_u8(v) >= 0x80u) {
      uint8x16_t hi = vorrq_u8(vshrq_n_u8(v, 6), vdupq_n_u8(0xC0u));
      uint8x16_t lo = vorrq_u8(vandq_u8(v, vdupq_n_u8(0x3Fu)), vdupq_n_u8(0x80u));
      uint8x16x2_t pair;
      pair.val[0] = hi;
      pair.val[1] = lo;
      vst2q_u8(dst + out, pair);
      out += 32u;
      i += 16u;
    } else {
      size_t end = i + 16u;
      for (; i < end; i++) {
        uint8_t c = src[i];
        if (c < 0x80u) {
          dst[out++] = c;
        } else {
          dst[out++] = (uint8_t)(0xC0u | (c >> 6));
          dst[out++] = (uint8_t)(0x80u | (c & 0x3Fu));
        }
      }
    }
  }
#elif defined(ADDON_HAS_SSE2)
  while (i + 16u <= len) {
    __m128i v = _mm_loadu_si128((const __m128i *)(const void *)(src + i));
    int mask = _mm_movemask_epi8(v);
    if (mask == 0) {
      _mm_storeu_si128((__m128i *)(void *)(dst + out), v);
      out += 16u;
      i += 16u;
    } else if (mask == 0xFFFF) {
      __m128i hi = _mm_or_si128(
          _mm_and_si128(_mm_srli_epi16(v, 6), _mm_set1_epi8(0x03)),
          _mm_set1_epi8((char)0xC0));
      __m128i lo = _mm_or_si128(
          _mm_and_si128(v, _mm_set1_epi8(0x3F)),
          _mm_set1_epi8((char)0x80));
      _mm_storeu_si128((__m128i *)(void *)(dst + out), _mm_unpacklo_epi8(hi, lo));
      _mm_storeu_si128((__m128i *)(void *)(dst + out + 16u), _mm_unpackhi_epi8(hi, lo));
      out += 32u;
      i += 16u;
    } else {
      size_t end = i + 16u;
      for (; i < end; i++) {
        uint8_t c = src[i];
        if (c < 0x80u) {
          dst[out++] = c;
        } else {
          dst[out++] = (uint8_t)(0xC0u | (c >> 6));
          dst[out++] = (uint8_t)(0x80u | (c & 0x3Fu));
        }
      }
    }
  }
#endif
  for (; i < len; i++) {
    uint8_t c = src[i];
    if (c < 0x80u) {
      dst[out++] = c;
    } else {
      dst[out++] = (uint8_t)(0xC0u | (c >> 6));
      dst[out++] = (uint8_t)(0x80u | (c & 0x3Fu));
    }
  }
  return out;
}

/* Exact UTF-16 -> UTF-8 with WHATWG / V8 kReplaceInvalidUtf8 surrogate handling.
 * Caller must guarantee dst has capacity >= len * 3 bytes. */
XXH_FORCE_INLINE size_t addon_utf16_scalar_step(
    const uint16_t *src, size_t len, size_t *io_i, uint8_t *dst, size_t out) {
  size_t i = *io_i;
  uint16_t u = src[i];
  if (u < 0x0080u) {
    dst[out++] = (uint8_t)u;
    *io_i = i + 1u;
  } else if (u < 0x0800u) {
    dst[out++] = (uint8_t)(0xC0u | (u >> 6));
    dst[out++] = (uint8_t)(0x80u | (u & 0x3Fu));
    *io_i = i + 1u;
  } else if ((u & 0xF800u) == 0xD800u) {
    if (u <= 0xDBFFu && i + 1u < len) {
      uint16_t lo = src[i + 1u];
      if (lo >= 0xDC00u && lo <= 0xDFFFu) {
        uint32_t cp = 0x10000u + (((uint32_t)(u - 0xD800u) << 10) | (uint32_t)(lo - 0xDC00u));
        dst[out++] = (uint8_t)(0xF0u | (cp >> 18));
        dst[out++] = (uint8_t)(0x80u | ((cp >> 12) & 0x3Fu));
        dst[out++] = (uint8_t)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[out++] = (uint8_t)(0x80u | (cp & 0x3Fu));
        *io_i = i + 2u;
        return out;
      }
    }
    /* Lone or reversed surrogate -> U+FFFD (EF BF BD) */
    dst[out++] = 0xEFu;
    dst[out++] = 0xBFu;
    dst[out++] = 0xBDu;
    *io_i = i + 1u;
  } else {
    dst[out++] = (uint8_t)(0xE0u | (u >> 12));
    dst[out++] = (uint8_t)(0x80u | ((u >> 6) & 0x3Fu));
    dst[out++] = (uint8_t)(0x80u | (u & 0x3Fu));
    *io_i = i + 1u;
  }
  return out;
}

XXH_FORCE_INLINE size_t addon_utf16_to_utf8(
    const uint16_t *src, size_t len, uint8_t *dst) {
  size_t i = 0;
  size_t out = 0;
#if defined(ADDON_HAS_NEON)
  while (i + 8u <= len) {
    uint16x8_t v = vld1q_u16(src + i);
    uint16_t max_u = vmaxvq_u16(v);
    if (max_u < 0x0080u) {
      vst1_u8(dst + out, vmovn_u16(v));
      out += 8u;
      i += 8u;
    } else {
      uint16_t min_u = vminvq_u16(v);
      if (min_u >= 0x0800u &&
          vmaxvq_u16(vceqq_u16(vandq_u16(v, vdupq_n_u16(0xF800u)), vdupq_n_u16(0xD800u))) == 0u) {
        uint8x8x3_t tri;
        tri.val[0] = vorr_u8(vmovn_u16(vshrq_n_u16(v, 12)), vdup_n_u8(0xE0u));
        tri.val[1] = vorr_u8(vand_u8(vmovn_u16(vshrq_n_u16(v, 6)), vdup_n_u8(0x3Fu)), vdup_n_u8(0x80u));
        tri.val[2] = vorr_u8(vand_u8(vmovn_u16(v), vdup_n_u8(0x3Fu)), vdup_n_u8(0x80u));
        vst3_u8(dst + out, tri);
        out += 24u;
        i += 8u;
      } else if (min_u >= 0x0080u && max_u < 0x0800u) {
        uint8x8x2_t pair;
        pair.val[0] = vorr_u8(vmovn_u16(vshrq_n_u16(v, 6)), vdup_n_u8(0xC0u));
        pair.val[1] = vorr_u8(vand_u8(vmovn_u16(v), vdup_n_u8(0x3Fu)), vdup_n_u8(0x80u));
        vst2_u8(dst + out, pair);
        out += 16u;
        i += 8u;
      } else {
        size_t end = i + 8u;
        while (i < end) {
          out = addon_utf16_scalar_step(src, len, &i, dst, out);
        }
      }
    }
  }
#elif defined(ADDON_HAS_SSE2)
  while (i + 8u <= len) {
    __m128i v = _mm_loadu_si128((const __m128i *)(const void *)(src + i));
    __m128i hi_ascii = _mm_and_si128(v, _mm_set1_epi16((short)0xFF80));
    int ascii_mask = _mm_movemask_epi8(_mm_cmpeq_epi16(hi_ascii, _mm_setzero_si128()));
    if (ascii_mask == 0xFFFF) {
      __m128i packed = _mm_packus_epi16(v, v);
      _mm_storel_epi64((__m128i *)(void *)(dst + out), packed);
      out += 8u;
      i += 8u;
    } else {
      __m128i top5 = _mm_and_si128(v, _mm_set1_epi16((short)0xF800));
      int lt800_mask = _mm_movemask_epi8(_mm_cmpeq_epi16(top5, _mm_setzero_si128()));
      if (lt800_mask == 0 &&
          _mm_movemask_epi8(_mm_cmpeq_epi16(top5, _mm_set1_epi16((short)0xD800))) == 0) {
        size_t k;
        for (k = 0; k < 8u; k++) {
          uint16_t u = src[i + k];
          dst[out + k * 3u + 0u] = (uint8_t)(0xE0u | (u >> 12));
          dst[out + k * 3u + 1u] = (uint8_t)(0x80u | ((u >> 6) & 0x3Fu));
          dst[out + k * 3u + 2u] = (uint8_t)(0x80u | (u & 0x3Fu));
        }
        out += 24u;
        i += 8u;
      } else if (lt800_mask == 0xFFFF && ascii_mask == 0) {
        __m128i b0 = _mm_or_si128(_mm_srli_epi16(v, 6), _mm_set1_epi16(0x00C0));
        __m128i b1 = _mm_or_si128(_mm_and_si128(v, _mm_set1_epi16(0x003F)), _mm_set1_epi16(0x0080));
        __m128i out16 = _mm_or_si128(b0, _mm_slli_epi16(b1, 8));
        _mm_storeu_si128((__m128i *)(void *)(dst + out), out16);
        out += 16u;
        i += 8u;
      } else {
        size_t end = i + 8u;
        while (i < end) {
          out = addon_utf16_scalar_step(src, len, &i, dst, out);
        }
      }
    }
  }
#endif
  while (i < len) {
    out = addon_utf16_scalar_step(src, len, &i, dst, out);
  }
  return out;
}

#endif /* XXHASH_ADDON_COMMON_H */
