#include "input.h"

#ifdef XXHASH_DISPATCH
#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

static INIT_ONCE g_dispatch_once = INIT_ONCE_STATIC_INIT;

static BOOL CALLBACK init_dispatch_cb(PINIT_ONCE once, PVOID param, PVOID *ctx) {
  unsigned char dummy[256];
  (void)once;
  (void)param;
  (void)ctx;
  memset(dummy, 0, sizeof(dummy));
  (void)XXH3_64bits_dispatch(dummy, sizeof(dummy));
  return TRUE;
}

void addon_init_x86_dispatch(void) {
  (void)InitOnceExecuteOnce(&g_dispatch_once, init_dispatch_cb, NULL, NULL);
}
#elif !defined(__GNUC__) && !defined(__clang__)
#include <pthread.h>

static pthread_once_t g_dispatch_once = PTHREAD_ONCE_INIT;

static void init_dispatch_cb(void) {
  unsigned char dummy[256];
  memset(dummy, 0, sizeof(dummy));
  (void)XXH3_64bits_dispatch(dummy, sizeof(dummy));
}

void addon_init_x86_dispatch(void) {
  (void)pthread_once(&g_dispatch_once, init_dispatch_cb);
}
#else
/* GCC and Clang on POSIX run XXH_setDispatch via __attribute__((constructor)) at dlopen time. */
void addon_init_x86_dispatch(void) {}
#endif
#else
void addon_init_x86_dispatch(void) {}
#endif

static napi_value addon_init(napi_env env, napi_value exports) {
  addon_init_x86_dispatch();
  if (addon_env_state_init(env) == NULL) {
    return NULL;
  }
  if (!addon_register_algo_ops(env, exports)) {
    napi_throw_error(env, NULL, "Failed to register xxhash-addon native operations");
    return NULL;
  }
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, addon_init)
