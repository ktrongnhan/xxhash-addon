#ifndef XXHASH_ADDON_V8_ENV_STATE_H
#define XXHASH_ADDON_V8_ENV_STATE_H

#include <node.h>
#include <v8-version.h>
#include <v8.h>

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <new>

#include "common/xxh_common.h"

namespace xxhash_v8 {

XXH_FORCE_INLINE v8::Local<v8::External> MakeExternal(
    v8::Isolate* isolate, void* ptr) {
#if V8_MAJOR_VERSION >= 14
  return v8::External::New(isolate, ptr, v8::kExternalPointerTypeTagDefault);
#else
  return v8::External::New(isolate, ptr);
#endif
}

XXH_FORCE_INLINE void* UnwrapExternalPtr(v8::Value* val) {
#if V8_MAJOR_VERSION >= 14
  return v8::External::Cast(val)->Value(v8::kExternalPointerTypeTagDefault);
#else
  return v8::External::Cast(val)->Value();
#endif
}

struct EnvState;

struct WeakCtxHolder {
  EnvState* env;
  BoundContext* ctx;
  v8::Global<v8::External> weak;
};

struct WeakHasherHolder {
  EnvState* env;
  HasherImpl* hasher;
  v8::Global<v8::External> weak;
};

static constexpr size_t kUtf8ScratchInit = 4096u;
static constexpr size_t kUtf8ScratchMax = 192u * 1024u;

struct EnvState {
  v8::Isolate* isolate = nullptr;

  /* Reusable scratch for V8 ArrayBufferView::GetContents (eliminates stack canaries) */
  alignas(64) uint8_t view_scratch[64] = {};

  /* Backing pointer of the JS BigUint64Array(2) for zero-HandleScope 128-bit returns */
  uint64_t* xxh128_out = nullptr;
  v8::Global<v8::BigUint64Array> xxh128_out_ref;

  /* Pinned JS 8 KB Buffer output slab for hashBytes / digestBytes */
  uint8_t* bytes_pool_ptr = nullptr;
  size_t bytes_pool_cap = 0;
  v8::Global<v8::Uint8Array> bytes_pool_ref;

  /* Growable UTF-8 scratch buffer (4 KB -> 192 KB) for slow-path strings */
  uint8_t* utf8_scratch = nullptr;
  size_t utf8_scratch_cap = 0;

  /* Intrusive lists of all live native allocations for LSan-clean teardown */
  BoundContext* ctx_head = nullptr;
  HasherImpl* hasher_head = nullptr;

  /* Cached v8::External wrapping `this` EnvState */
  v8::Global<v8::External> self_external;

  bool cleaning_up = false;

  uint8_t* EnsureUtf8Scratch(size_t needed) {
    if (ADDON_LIKELY(needed <= utf8_scratch_cap)) {
      return utf8_scratch;
    }
    if (needed > kUtf8ScratchMax) {
      return nullptr;
    }
    size_t next_cap = utf8_scratch_cap ? utf8_scratch_cap : kUtf8ScratchInit;
    while (next_cap < needed) {
      next_cap *= 2u;
    }
    if (next_cap > kUtf8ScratchMax) {
      next_cap = kUtf8ScratchMax;
    }
    uint8_t* next_buf = static_cast<uint8_t*>(std::realloc(utf8_scratch, next_cap));
    if (ADDON_UNLIKELY(next_buf == nullptr)) {
      return nullptr;
    }
    utf8_scratch = next_buf;
    utf8_scratch_cap = next_cap;
    return utf8_scratch;
  }

  void TrackBoundContext(BoundContext* ctx) {
    ctx->env_state = this;
    ctx->env_prev = nullptr;
    ctx->env_next = ctx_head;
    if (ctx_head != nullptr) {
      ctx_head->env_prev = ctx;
    }
    ctx_head = ctx;
  }

  void UnlinkBoundContext(BoundContext* ctx) {
    if (ctx->env_prev != nullptr) {
      ctx->env_prev->env_next = ctx->env_next;
    } else if (ctx_head == ctx) {
      ctx_head = ctx->env_next;
    }
    if (ctx->env_next != nullptr) {
      ctx->env_next->env_prev = ctx->env_prev;
    }
    ctx->env_prev = nullptr;
    ctx->env_next = nullptr;
  }

  void ReleaseBoundContext(BoundContext* ctx) {
    if (ctx == nullptr) return;
    if (ctx->refcount > 1u) {
      ctx->refcount--;
      return;
    }
    UnlinkBoundContext(ctx);
    if (ctx->weak_handle != nullptr) {
      auto* holder = static_cast<WeakCtxHolder*>(ctx->weak_handle);
      ctx->weak_handle = nullptr;
      holder->weak.Reset();
      delete holder;
    }
    addon_free_aligned64(ctx);
  }

  void TrackHasher(HasherImpl* h) {
    h->env_state = this;
    h->env_prev = nullptr;
    h->env_next = hasher_head;
    if (hasher_head != nullptr) {
      hasher_head->env_prev = h;
    }
    hasher_head = h;
  }

  void UnlinkHasher(HasherImpl* h) {
    if (h->env_prev != nullptr) {
      h->env_prev->env_next = h->env_next;
    } else if (hasher_head == h) {
      hasher_head = h->env_next;
    }
    if (h->env_next != nullptr) {
      h->env_next->env_prev = h->env_prev;
    }
    h->env_prev = nullptr;
    h->env_next = nullptr;
  }

  void DestroyHasher(HasherImpl* h) {
    if (h == nullptr || h->freed) return;
    h->freed = 1;
    UnlinkHasher(h);
    BoundContext* ctx = h->ctx;
    h->ctx = nullptr;
    if (h->weak_handle != nullptr) {
      auto* holder = static_cast<WeakHasherHolder*>(h->weak_handle);
      h->weak_handle = nullptr;
      holder->weak.Reset();
      delete holder;
    }
    addon_free_aligned64(h);
    if (ctx != nullptr) {
      ReleaseBoundContext(ctx);
    }
  }

  static EnvState* Create() {
    void* mem = addon_alloc_aligned64(sizeof(EnvState));
    return mem != nullptr ? new (mem) EnvState() : nullptr;
  }

  static void WeakCtxCallback(const v8::WeakCallbackInfo<WeakCtxHolder>& info) {
    WeakCtxHolder* holder = info.GetParameter();
    EnvState* env = holder->env;
    BoundContext* ctx = holder->ctx;
    holder->weak.Reset();
    ctx->weak_handle = nullptr;
    holder->~WeakCtxHolder();
    std::free(holder);
    if (!env->cleaning_up) {
      env->ReleaseBoundContext(ctx);
    }
  }

  static void WeakHasherCallback(const v8::WeakCallbackInfo<WeakHasherHolder>& info) {
    WeakHasherHolder* holder = info.GetParameter();
    EnvState* env = holder->env;
    HasherImpl* h = holder->hasher;
    holder->weak.Reset();
    h->weak_handle = nullptr;
    holder->~WeakHasherHolder();
    std::free(holder);
    if (!env->cleaning_up) {
      env->DestroyHasher(h);
    }
  }

  v8::Local<v8::External> WrapBoundContext(BoundContext* ctx) {
    v8::Local<v8::External> ext = MakeExternal(isolate, ctx);
    void* mem = std::malloc(sizeof(WeakCtxHolder));
    if (ADDON_LIKELY(mem != nullptr)) {
      auto* holder = new (mem) WeakCtxHolder{this, ctx, v8::Global<v8::External>(isolate, ext)};
      holder->weak.SetWeak(holder, WeakCtxCallback, v8::WeakCallbackType::kParameter);
      ctx->weak_handle = holder;
    }
    return ext;
  }

  v8::Local<v8::External> WrapHasher(HasherImpl* h) {
    v8::Local<v8::External> ext = MakeExternal(isolate, h);
    void* mem = std::malloc(sizeof(WeakHasherHolder));
    if (ADDON_LIKELY(mem != nullptr)) {
      auto* holder = new (mem) WeakHasherHolder{this, h, v8::Global<v8::External>(isolate, ext)};
      holder->weak.SetWeak(holder, WeakHasherCallback, v8::WeakCallbackType::kParameter);
      h->weak_handle = holder;
    }
    return ext;
  }

  static void CleanupHook(void* arg) {
    auto* env = static_cast<EnvState*>(arg);
    env->cleaning_up = true;

    while (env->hasher_head != nullptr) {
      HasherImpl* h = env->hasher_head;
      env->hasher_head = h->env_next;
      if (h->weak_handle != nullptr) {
        auto* holder = static_cast<WeakHasherHolder*>(h->weak_handle);
        h->weak_handle = nullptr;
        holder->weak.Reset();
        holder->~WeakHasherHolder();
        std::free(holder);
      }
      addon_free_aligned64(h);
    }

    while (env->ctx_head != nullptr) {
      BoundContext* ctx = env->ctx_head;
      env->ctx_head = ctx->env_next;
      if (ctx->weak_handle != nullptr) {
        auto* holder = static_cast<WeakCtxHolder*>(ctx->weak_handle);
        ctx->weak_handle = nullptr;
        holder->weak.Reset();
        holder->~WeakCtxHolder();
        std::free(holder);
      }
      addon_free_aligned64(ctx);
    }

    std::free(env->utf8_scratch);
    env->utf8_scratch = nullptr;
    env->utf8_scratch_cap = 0;

    env->xxh128_out = nullptr;
    env->xxh128_out_ref.Reset();
    env->bytes_pool_ptr = nullptr;
    env->bytes_pool_cap = 0;
    env->bytes_pool_ref.Reset();
    env->self_external.Reset();

    env->~EnvState();
    addon_free_aligned64(env);
  }
};

/* Exported builder functions wired in addon_v8.cc */
v8::Local<v8::Object> CreateAlgoBundle(
    v8::Isolate* isolate,
    v8::Local<v8::Context> context,
    EnvState* env,
    AddonAlgo algo,
    AddonMode mode,
    v8::Local<v8::Value> data_val);

void BindSeed(const v8::FunctionCallbackInfo<v8::Value>& info);
void BindSecret(const v8::FunctionCallbackInfo<v8::Value>& info);
void BindSecretAndSeed(const v8::FunctionCallbackInfo<v8::Value>& info);

v8::Local<v8::Object> CreateHasherOps(
    v8::Isolate* isolate,
    v8::Local<v8::Context> context,
    EnvState* env,
    v8::Local<v8::External> env_ext);

void CreateHasherDefault(const v8::FunctionCallbackInfo<v8::Value>& info);
void CreateHasherBound(const v8::FunctionCallbackInfo<v8::Value>& info);

}  // namespace xxhash_v8

#endif /* XXHASH_ADDON_V8_ENV_STATE_H */
