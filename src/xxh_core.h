#ifndef XXH_CORE_H_
#define XXH_CORE_H_

#ifndef NAPI_VERSION
#define NAPI_VERSION 8
#endif

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>

#define XXH_INLINE_ALL
#define XXH_STATIC_LINKING_ONLY
#include "xxhash.h"

#ifdef XXHASH_DISPATCH
#define XXH_DISPATCH_DISABLE_REPLACE
#include "xxh_x86dispatch.h"
#endif

#if defined(__GNUC__) || defined(__clang__)
#define ADDON_LIKELY(x)   __builtin_expect(!!(x), 1)
#define ADDON_UNLIKELY(x) __builtin_expect(!!(x), 0)
#define ADDON_NOINLINE    __attribute__((noinline))
#elif defined(_MSC_VER)
#define ADDON_LIKELY(x)   (x)
#define ADDON_UNLIKELY(x) (x)
#define ADDON_NOINLINE    __declspec(noinline)
#else
#define ADDON_LIKELY(x)   (x)
#define ADDON_UNLIKELY(x) (x)
#define ADDON_NOINLINE
#endif

#define ADDON_XXH3_STATE_ALIGN   64u
#define ADDON_XXH32_STATE_AB_SZ  sizeof(XXH32_state_t)
#define ADDON_XXH64_STATE_AB_SZ  sizeof(XXH64_state_t)
#define ADDON_XXH3_STATE_AB_SZ   (sizeof(XXH3_state_t) + ADDON_XXH3_STATE_ALIGN)

extern const char ADDON_HEX_LUT[513];

void addon_init_x86_dispatch(void);

static inline void addon_encode_hex(const uint8_t *src, size_t nbytes, char *dst) {
  size_t i;
  for (i = 0; i < nbytes; i++) {
    memcpy(dst + i * 2u, ADDON_HEX_LUT + (size_t)src[i] * 2u, 2u);
  }
}

static inline XXH3_state_t *addon_align_xxh3_state(void *raw) {
  uintptr_t addr = (uintptr_t)raw;
  uintptr_t aligned = (addr + (uintptr_t)(ADDON_XXH3_STATE_ALIGN - 1u)) &
                      ~(uintptr_t)(ADDON_XXH3_STATE_ALIGN - 1u);
  return (XXH3_state_t *)aligned;
}

/* ── One-shot hash helpers: hybrid inline (<= 240 B) + x86 AVX2/AVX-512 dispatch ── */

static inline uint32_t addon_xxh32_hash(const void *data, size_t len, uint32_t seed) {
  return XXH32(data, len, seed);
}

static inline uint64_t addon_xxh64_hash(const void *data, size_t len, uint64_t seed) {
  return XXH64(data, len, seed);
}

static inline uint64_t addon_xxh3_64_default(const void *data, size_t len) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_64bits(data, len);
  }
  return XXH3_64bits_dispatch(data, len);
#else
  return XXH3_64bits(data, len);
#endif
}

static inline uint64_t addon_xxh3_64_seed(const void *data, size_t len, uint64_t seed) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_64bits_withSeed(data, len, seed);
  }
  return XXH3_64bits_withSeed_dispatch(data, len, seed);
#else
  return XXH3_64bits_withSeed(data, len, seed);
#endif
}

static inline uint64_t addon_xxh3_64_secret(const void *data, size_t len,
                                            const void *secret, size_t secret_len) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_64bits_withSecret(data, len, secret, secret_len);
  }
  return XXH3_64bits_withSecret_dispatch(data, len, secret, secret_len);
#else
  return XXH3_64bits_withSecret(data, len, secret, secret_len);
#endif
}

static inline uint64_t addon_xxh3_64_secret_and_seed(const void *data, size_t len,
                                                     const void *secret,
                                                     size_t secret_len,
                                                     uint64_t seed) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_64bits_withSeed(data, len, seed);
  }
  return XXH3_64bits_withSecret_dispatch(data, len, secret, secret_len);
#else
  return XXH3_64bits_withSecretandSeed(data, len, secret, secret_len, seed);
#endif
}

static inline XXH128_hash_t addon_xxh3_128_default(const void *data, size_t len) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_128bits(data, len);
  }
  return XXH3_128bits_dispatch(data, len);
#else
  return XXH3_128bits(data, len);
#endif
}

static inline XXH128_hash_t addon_xxh3_128_seed(const void *data, size_t len, uint64_t seed) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_128bits_withSeed(data, len, seed);
  }
  return XXH3_128bits_withSeed_dispatch(data, len, seed);
#else
  return XXH3_128bits_withSeed(data, len, seed);
#endif
}

static inline XXH128_hash_t addon_xxh3_128_secret(const void *data, size_t len,
                                                  const void *secret, size_t secret_len) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_128bits_withSecret(data, len, secret, secret_len);
  }
  return XXH3_128bits_withSecret_dispatch(data, len, secret, secret_len);
#else
  return XXH3_128bits_withSecret(data, len, secret, secret_len);
#endif
}

static inline XXH128_hash_t addon_xxh3_128_secret_and_seed(const void *data, size_t len,
                                                           const void *secret,
                                                           size_t secret_len,
                                                           uint64_t seed) {
#ifdef XXHASH_DISPATCH
  if (len <= XXH3_MIDSIZE_MAX) {
    return XXH3_128bits_withSeed(data, len, seed);
  }
  return XXH3_128bits_withSecret_dispatch(data, len, secret, secret_len);
#else
  return XXH3_128bits_withSecretandSeed(data, len, secret, secret_len, seed);
#endif
}

/* ── Streaming update helpers ── */

static inline void addon_xxh3_64_update(XXH3_state_t *st, const void *data, size_t len) {
  if (len == 0u) {
    return;
  }
  if (ADDON_LIKELY(len <= (size_t)(XXH3_INTERNALBUFFER_SIZE - st->bufferedSize))) {
    memcpy(st->buffer + st->bufferedSize, data, len);
    st->bufferedSize += (XXH32_hash_t)len;
    st->totalLen += len;
    return;
  }
#ifdef XXHASH_DISPATCH
  (void)XXH3_64bits_update_dispatch(st, data, len);
#else
  (void)XXH3_64bits_update(st, data, len);
#endif
}

static inline void addon_xxh3_128_update(XXH3_state_t *st, const void *data, size_t len) {
  if (len == 0u) {
    return;
  }
  if (ADDON_LIKELY(len <= (size_t)(XXH3_INTERNALBUFFER_SIZE - st->bufferedSize))) {
    memcpy(st->buffer + st->bufferedSize, data, len);
    st->bufferedSize += (XXH32_hash_t)len;
    st->totalLen += len;
    return;
  }
#ifdef XXHASH_DISPATCH
  (void)XXH3_128bits_update_dispatch(st, data, len);
#else
  (void)XXH3_128bits_update(st, data, len);
#endif
}

#endif /* XXH_CORE_H_ */
