#ifndef XXHASH_ADDON_XXH_INCLUDE_H_
#define XXHASH_ADDON_XXH_INCLUDE_H_

#define XXH_INLINE_ALL
#define XXH_STATIC_LINKING_ONLY

#if defined(__clang__)
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#elif defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#endif

#include "xxhash.h"
#ifdef XXHASH_DISPATCH
#include "xxh_x86dispatch.h"
#endif

#if defined(__clang__)
#pragma clang diagnostic pop
#elif defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

#endif /* XXHASH_ADDON_XXH_INCLUDE_H_ */
