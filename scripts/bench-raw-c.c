#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#define XXH_INLINE_ALL
#define XXH_STATIC_LINKING_ONLY
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <time.h>
#endif

#include "xxhash.h"
#ifdef XXHASH_DISPATCH
#include "xxh_x86dispatch.h"
#endif

static volatile uint64_t g_sink = 0;

static double now_ns(void) {
#ifdef _WIN32
   static double inv_freq_ns = 0.0;
   LARGE_INTEGER counter;
   if (inv_freq_ns == 0.0) {
      LARGE_INTEGER freq;
      QueryPerformanceFrequency(&freq);
      inv_freq_ns = 1e9 / (double)freq.QuadPart;
   }
   QueryPerformanceCounter(&counter);
   return (double)counter.QuadPart * inv_freq_ns;
#else
   struct timespec ts;
   clock_gettime(CLOCK_MONOTONIC, &ts);
   return (double)ts.tv_sec * 1e9 + (double)ts.tv_nsec;
#endif
}

static int cmp_double(const void *a, const void *b) {
   double da = *(const double *)a;
   double db = *(const double *)b;
   return (da > db) - (da < db);
}

/* Prevent compiler from hoisting XXH_PUREF calls out of tight loops */
static uint64_t run_one(const uint8_t *p, size_t size, int algo, int seeded,
                        const uint8_t *derived_secret) {
   if (algo == 0) {
      return XXH32(p, size, seeded ? 42U : 0U);
   }
   if (algo == 1) {
      return XXH64(p, size, seeded ? 42ULL : 0ULL);
   }
   if (algo == 2) {
      if (!seeded) return XXH3_64bits(p, size);
      if (seeded == 1) return XXH3_64bits_withSeed(p, size, 42ULL);
      return (size <= XXH3_MIDSIZE_MAX)
                 ? XXH3_64bits_withSeed(p, size, 42ULL)
                 : XXH3_64bits_withSecret(p, size, derived_secret,
                                          XXH3_SECRET_DEFAULT_SIZE);
   }
   {
      XXH128_hash_t h = XXH3_128bits(p, size);
      return h.low64 ^ h.high64;
   }
}

static double bench_loop(size_t size, int algo, int seeded, const uint8_t *buf,
                         const uint8_t *derived_secret) {
   uint64_t iters = 16;
   double samples[7];
   int trial;

   for (;;) {
      double t0 = now_ns();
      uint64_t acc = 0;
      uint64_t i;
      for (i = 0; i < iters; i++) {
         /* Vary offset across 16 alignments so compiler cannot hoist pure calls */
         const uint8_t *p = buf + (i & 15);
         acc ^= run_one(p, size, algo, seeded, derived_secret);
      }
      g_sink ^= acc;
      double elapsed = now_ns() - t0;
      if (elapsed >= 5e6) {
         iters = (uint64_t)((double)iters * (25e6 / elapsed));
         if (iters < 16) iters = 16;
         break;
      }
      iters *= 4;
   }

   for (trial = 0; trial < 7; trial++) {
      double t0 = now_ns();
      uint64_t acc = 0;
      uint64_t i;
      for (i = 0; i < iters; i++) {
         const uint8_t *p = buf + (i & 15);
         acc ^= run_one(p, size, algo, seeded, derived_secret);
      }
      g_sink ^= acc;
      samples[trial] = (now_ns() - t0) / (double)iters;
   }

   qsort(samples, 7, sizeof(double), cmp_double);
   return samples[3];
}

int main(void) {
   static const size_t sizes[] = {0,    16,   32,    64,    240,    256,
                                  1024, 4096, 16384, 65536, 262144, 1048576};
   const size_t n_sizes = sizeof(sizes) / sizeof(sizes[0]);
   const size_t max_size = sizes[n_sizes - 1];
   uint8_t *buf = (uint8_t *)malloc(max_size + 16);
   uint8_t derived_secret[XXH3_SECRET_DEFAULT_SIZE];
   size_t i;

   if (buf == NULL) return 1;
   for (i = 0; i < max_size + 16; i++) buf[i] = (uint8_t)(i * 31 + 17);
   XXH3_generateSecret_fromSeed(derived_secret, 42ULL);

#ifdef XXHASH_DISPATCH
   (void)XXH_featureTest();
#endif

   printf("size,xxh32_ns,xxh64_ns,xxh3_ns,xxh3_seed_naive_ns,xxh3_seed_opt_ns,xxh128_ns\n");
   for (i = 0; i < n_sizes; i++) {
      size_t s = sizes[i];
      double t32 = bench_loop(s, 0, 0, buf, derived_secret);
      double t64 = bench_loop(s, 1, 0, buf, derived_secret);
      double t3 = bench_loop(s, 2, 0, buf, derived_secret);
      double t3s_naive = bench_loop(s, 2, 1, buf, derived_secret);
      double t3s_opt = bench_loop(s, 2, 2, buf, derived_secret);
      double t128 = bench_loop(s, 3, 0, buf, derived_secret);
      printf("%zu,%.3f,%.3f,%.3f,%.3f,%.3f,%.3f\n", s, t32, t64, t3, t3s_naive,
             t3s_opt, t128);
   }

   free(buf);
   return 0;
}
