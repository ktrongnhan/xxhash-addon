/*
 * Raw C99 xxHash v0.8.4 ceiling benchmark (aligned heap buffer, -O3 -flto).
 * Compile: cc -O3 -std=c99 -flto -IxxHash scripts/bench-raw-c.c -o /tmp/bench-raw-c
 */
#define _POSIX_C_SOURCE 200809L

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define XXH_INLINE_ALL
#define XXH_STATIC_LINKING_ONLY
#include "xxhash.h"

static uint64_t now_ns(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

static volatile uint64_t g_sink = 0;

static void report(const char *label, double ns_per_op, size_t bytes) {
  if (bytes > 0) {
    double gbs = (double)bytes / ns_per_op;
    printf("%-34s %9.2f ns  (%6.2f GB/s)\n", label, ns_per_op, gbs);
  } else {
    printf("%-34s %9.2f ns\n", label, ns_per_op);
  }
}

static inline const uint8_t *pin_ptr(const uint8_t *p) {
#if defined(__GNUC__) || defined(__clang__)
  __asm__ volatile("" : "+r"(p) : : "memory");
#endif
  return p;
}

#define RUN_BENCH(LABEL, BYTES, EXPR)                                    \
  do {                                                                   \
    uint64_t iters = 64;                                                 \
    uint64_t t0, elapsed;                                                \
    uint64_t acc = 0;                                                    \
    for (;;) {                                                           \
      uint64_t i;                                                        \
      t0 = now_ns();                                                     \
      for (i = 0; i < iters; i++) {                                      \
        const uint8_t *p = pin_ptr(buf + ((i & 63u) * 64u));             \
        acc += (uint64_t)(EXPR);                                         \
      }                                                                  \
      elapsed = now_ns() - t0;                                           \
      if (elapsed >= 150000000ull || iters >= (1ull << 29)) break;       \
      iters *= 2;                                                        \
    }                                                                    \
    g_sink ^= acc;                                                       \
    report((LABEL), (double)elapsed / (double)iters, (BYTES));           \
  } while (0)

int main(void) {
  const size_t max_len = 1048576u;
  const size_t alloc_len = max_len + 4096u;
  void *raw = NULL;
  uint8_t *buf;
  size_t i;

  if (posix_memalign(&raw, 64u, alloc_len) != 0 || raw == NULL) {
    fprintf(stderr, "Allocation failed\n");
    return 1;
  }
  buf = (uint8_t *)raw;
  for (i = 0; i < alloc_len; i++) {
    buf[i] = (uint8_t)(i * 31u + 17u);
  }

  printf("=== Raw C99 xxHash v0.8.4 Ceiling (-O3 -flto) ===\n");
  RUN_BENCH("raw XXH32(32B)", 32u, XXH32(p, 32u, 0u));
  RUN_BENCH("raw XXH64(32B)", 32u, XXH64(p, 32u, 0u));
  RUN_BENCH("raw XXH3_64(32B)", 32u, XXH3_64bits(p, 32u));
  RUN_BENCH("raw XXH3_64(240B)", 240u, XXH3_64bits(p, 240u));
  RUN_BENCH("raw XXH3_64(1KB)", 1024u, XXH3_64bits(p, 1024u));
  RUN_BENCH("raw XXH3_64(64KB)", 65536u, XXH3_64bits(p, 65536u));
  RUN_BENCH("raw XXH3_64(1MB)", 1048576u, XXH3_64bits(p, 1048576u));
  RUN_BENCH("raw XXH3_128(32B)", 32u, XXH3_128bits(p, 32u).low64);
  RUN_BENCH("raw XXH3_128(64KB)", 65536u, XXH3_128bits(p, 65536u).low64);

  {
    XXH32_state_t st32;
    XXH64_state_t st64;
    XXH3_state_t *st3 = XXH3_createState();
    XXH32_reset(&st32, 0u);
    XXH64_reset(&st64, 0u);
    XXH3_64bits_reset(st3);
    RUN_BENCH("raw XXH32_update(64KB) upstream", 65536u, (XXH32_update(&st32, p, 65536u), st32.total_len_32));
    RUN_BENCH("raw XXH64_update(64KB) upstream", 65536u, (XXH64_update(&st64, p, 65536u), st64.total_len));
    RUN_BENCH("raw XXH3_update(64KB) upstream", 65536u, (XXH3_64bits_update(st3, p, 65536u), st3->totalLen));
    XXH3_freeState(st3);
  }

  free(raw);
  return 0;
}
