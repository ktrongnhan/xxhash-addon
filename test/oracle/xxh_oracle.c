/*
 * Standalone scalar reference oracle compiled directly from unmodified
 * upstream xxHash/xxhash.c (XXH_VECTOR=0, no SIMD, no addon code).
 *
 * Line-based protocol on stdin -> one lowercase canonical hex digest per line:
 *   <algo> <mode> <seed_hex> <secret_spec> <data_spec>
 *
 *   algo:        xxh32 | xxh64 | xxh3 | xxh128
 *   mode:        default | seed | secret | secret_and_seed
 *   seed_hex:    unsigned 64-bit hex (e.g. 0, 9e3779b185ebca8d)
 *   secret_spec: - | hex:<hexbytes> | gen:<seed_hex>:<len>
 *   data_spec:   hex:<hexbytes> | gen:<seed_hex>:<len>
 *
 * Generator matches upstream XSUM_fillTestBuffer(buf, len) when seed=2654435761:
 *   byteGen = seed;
 *   for (i = 0; i < len; i++) {
 *     buf[i] = (uint8_t)(byteGen >> 56);
 *     byteGen *= 11400714785074694797ULL;
 *   }
 */
#define XXH_STATIC_LINKING_ONLY
#define XXH_VECTOR 0 /* XXH_SCALAR: pure portable reference */
#include "xxhash.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define ORACLE_PRIME64 11400714785074694797ULL

static void fill_generated(uint8_t *buf, size_t len, uint64_t seed) {
  uint64_t byte_gen = seed;
  size_t i;
  for (i = 0; i < len; i++) {
    buf[i] = (uint8_t)(byte_gen >> 56);
    byte_gen *= ORACLE_PRIME64;
  }
}

static int hex_nibble(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int parse_u64_hex(const char *s, uint64_t *out) {
  uint64_t val = 0;
  if (!s || !*s) return 0;
  if (s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) s += 2;
  if (!*s) return 0;
  while (*s) {
    int n = hex_nibble(*s++);
    if (n < 0) return 0;
    val = (val << 4) | (uint64_t)n;
  }
  *out = val;
  return 1;
}

static int parse_buf_spec(const char *spec, uint8_t **out_buf, size_t *out_len) {
  *out_buf = NULL;
  *out_len = 0;
  if (strcmp(spec, "-") == 0) {
    return 1;
  }
  if (strncmp(spec, "hex:", 4) == 0) {
    const char *hex = spec + 4;
    size_t hex_len = strlen(hex);
    size_t byte_len;
    uint8_t *buf;
    size_t i;
    if ((hex_len & 1u) != 0u) return 0;
    byte_len = hex_len / 2u;
    buf = (uint8_t *)malloc(byte_len > 0 ? byte_len : 1u);
    if (!buf) return 0;
    for (i = 0; i < byte_len; i++) {
      int hi = hex_nibble(hex[i * 2u]);
      int lo = hex_nibble(hex[i * 2u + 1u]);
      if (hi < 0 || lo < 0) {
        free(buf);
        return 0;
      }
      buf[i] = (uint8_t)((hi << 4) | lo);
    }
    *out_buf = buf;
    *out_len = byte_len;
    return 1;
  }
  if (strncmp(spec, "gen:", 4) == 0) {
    const char *p = spec + 4;
    const char *colon = strchr(p, ':');
    char seed_str[32];
    size_t seed_str_len;
    uint64_t gen_seed = 0;
    unsigned long long len_ull = 0;
    char *endptr = NULL;
    uint8_t *buf;
    if (!colon) return 0;
    seed_str_len = (size_t)(colon - p);
    if (seed_str_len == 0 || seed_str_len >= sizeof(seed_str)) return 0;
    memcpy(seed_str, p, seed_str_len);
    seed_str[seed_str_len] = '\0';
    if (!parse_u64_hex(seed_str, &gen_seed)) return 0;
    len_ull = strtoull(colon + 1, &endptr, 10);
    if (!endptr || *endptr != '\0') return 0;
    buf = (uint8_t *)malloc(len_ull > 0 ? (size_t)len_ull : 1u);
    if (!buf) return 0;
    fill_generated(buf, (size_t)len_ull, gen_seed);
    *out_buf = buf;
    *out_len = (size_t)len_ull;
    return 1;
  }
  return 0;
}

static void print_hex(const unsigned char *bytes, size_t n) {
  static const char lut[] = "0123456789abcdef";
  char out[64];
  size_t i;
  for (i = 0; i < n; i++) {
    out[i * 2u] = lut[bytes[i] >> 4];
    out[i * 2u + 1u] = lut[bytes[i] & 0x0fu];
  }
  out[n * 2u] = '\n';
  fwrite(out, 1u, n * 2u + 1u, stdout);
}

static char *read_line_dyn(FILE *fp, char **buf, size_t *cap) {
  size_t len = 0;
  int ch;
  if (*buf == NULL) {
    *cap = 4096u;
    *buf = (char *)malloc(*cap);
    if (!*buf) return NULL;
  }
  while ((ch = fgetc(fp)) != EOF) {
    if (len + 2u >= *cap) {
      size_t new_cap = (*cap) * 2u;
      char *next = (char *)realloc(*buf, new_cap);
      if (!next) return NULL;
      *buf = next;
      *cap = new_cap;
    }
    if (ch == '\n') break;
    if (ch == '\r') continue;
    (*buf)[len++] = (char)ch;
  }
  if (ch == EOF && len == 0) return NULL;
  (*buf)[len] = '\0';
  return *buf;
}

int main(void) {
  char *line = NULL;
  size_t cap = 0;

  while (read_line_dyn(stdin, &line, &cap) != NULL) {
    char *algo;
    char *mode;
    char *seed_str;
    char *secret_spec;
    char *data_spec;
    uint64_t seed = 0;
    uint8_t *secret = NULL;
    size_t secret_len = 0;
    uint8_t *data = NULL;
    size_t data_len = 0;

    if (line[0] == '\0') continue;

    algo = strtok(line, " ");
    mode = strtok(NULL, " ");
    seed_str = strtok(NULL, " ");
    secret_spec = strtok(NULL, " ");
    data_spec = strtok(NULL, " ");
    if (!algo || !mode || !seed_str || !secret_spec || !data_spec) {
      fprintf(stderr, "Malformed oracle command\n");
      free(line);
      return 2;
    }

    if (!parse_u64_hex(seed_str, &seed) ||
        !parse_buf_spec(secret_spec, &secret, &secret_len) ||
        !parse_buf_spec(data_spec, &data, &data_len)) {
      fprintf(stderr, "Invalid oracle arguments\n");
      free(secret);
      free(data);
      free(line);
      return 3;
    }

    if (strcmp(algo, "xxh32") == 0) {
      XXH32_hash_t h = XXH32(data, data_len, (XXH32_hash_t)seed);
      XXH32_canonical_t c;
      XXH32_canonicalFromHash(&c, h);
      print_hex(c.digest, sizeof(c.digest));
    } else if (strcmp(algo, "xxh64") == 0) {
      XXH64_hash_t h = XXH64(data, data_len, seed);
      XXH64_canonical_t c;
      XXH64_canonicalFromHash(&c, h);
      print_hex(c.digest, sizeof(c.digest));
    } else if (strcmp(algo, "xxh3") == 0) {
      XXH64_hash_t h;
      XXH64_canonical_t c;
      if (strcmp(mode, "default") == 0) {
        h = XXH3_64bits(data, data_len);
      } else if (strcmp(mode, "seed") == 0) {
        h = XXH3_64bits_withSeed(data, data_len, seed);
      } else if (strcmp(mode, "secret") == 0) {
        h = XXH3_64bits_withSecret(data, data_len, secret, secret_len);
      } else if (strcmp(mode, "secret_and_seed") == 0) {
        h = XXH3_64bits_withSecretandSeed(data, data_len, secret, secret_len, seed);
      } else {
        fprintf(stderr, "Unknown xxh3 mode: %s\n", mode);
        free(secret);
        free(data);
        free(line);
        return 4;
      }
      XXH64_canonicalFromHash(&c, h);
      print_hex(c.digest, sizeof(c.digest));
    } else if (strcmp(algo, "xxh128") == 0) {
      XXH128_hash_t h;
      XXH128_canonical_t c;
      if (strcmp(mode, "default") == 0) {
        h = XXH3_128bits(data, data_len);
      } else if (strcmp(mode, "seed") == 0) {
        h = XXH3_128bits_withSeed(data, data_len, seed);
      } else if (strcmp(mode, "secret") == 0) {
        h = XXH3_128bits_withSecret(data, data_len, secret, secret_len);
      } else if (strcmp(mode, "secret_and_seed") == 0) {
        h = XXH3_128bits_withSecretandSeed(data, data_len, secret, secret_len, seed);
      } else {
        fprintf(stderr, "Unknown xxh128 mode: %s\n", mode);
        free(secret);
        free(data);
        free(line);
        return 4;
      }
      XXH128_canonicalFromHash(&c, h);
      print_hex(c.digest, sizeof(c.digest));
    } else {
      fprintf(stderr, "Unknown algo: %s\n", algo);
      free(secret);
      free(data);
      free(line);
      return 5;
    }

    free(secret);
    free(data);
  }

  free(line);
  return 0;
}
