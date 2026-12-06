#include <node.h>
#include <v8.h>

#include "v8/fast_api_compat.h"

namespace xxhash_v8 {

namespace {

static void SetBytesPool(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  auto* env = static_cast<EnvState*>(UnwrapExternalPtr(*info.Data()));
  if (ADDON_UNLIKELY(info.Length() < 1 || !info[0]->IsUint8Array())) {
    ThrowTypeError(isolate, "Bytes pool must be a Uint8Array or Buffer");
    return;
  }
  v8::Local<v8::Uint8Array> u8 = info[0].As<v8::Uint8Array>();
  v8::Local<v8::ArrayBuffer> ab = u8->Buffer();
  if (ADDON_UNLIKELY(ab->WasDetached())) {
    ThrowTypeError(isolate, "Bytes pool ArrayBuffer is detached");
    return;
  }
  env->bytes_pool_ptr = static_cast<uint8_t*>(ab->Data()) + u8->ByteOffset();
  env->bytes_pool_cap = u8->ByteLength();
  env->bytes_pool_ref.Reset(isolate, u8);
}

static void SetStrScratchNoop(const v8::FunctionCallbackInfo<v8::Value>& /*info*/) {}

}  // namespace

static void InitModule(
    v8::Local<v8::Object> exports,
    v8::Local<v8::Value> /*module*/,
    v8::Local<v8::Context> context) {
  addon_init_x86_dispatch();

  v8::Isolate* isolate = v8::Isolate::GetCurrent();
  EnvState* env = EnvState::Create();
  if (ADDON_UNLIKELY(env == nullptr)) {
    ThrowRangeError(isolate, "Out of memory initializing xxhash-addon");
    return;
  }
  env->isolate = isolate;

  /* Shared 16-byte BigUint64Array(2) for zero-HandleScope V8 Fast API 128-bit returns */
  v8::Local<v8::ArrayBuffer> ab = v8::ArrayBuffer::New(isolate, 16u);
  v8::Local<v8::BigUint64Array> out128 = v8::BigUint64Array::New(ab, 0u, 2u);
  env->xxh128_out = static_cast<uint64_t*>(ab->Data());
  env->xxh128_out[0] = 0;
  env->xxh128_out[1] = 0;
  env->xxh128_out_ref.Reset(isolate, out128);

  v8::Local<v8::External> env_ext = MakeExternal(isolate, env);
  env->self_external.Reset(isolate, env_ext);

  node::AddEnvironmentCleanupHook(isolate, EnvState::CleanupHook, env);

  auto set = [&](const char* key, v8::Local<v8::Value> val) {
    exports->Set(context, MakeUtf8String(isolate, key), val).Check();
  };

  set("engine", MakeUtf8String(isolate, "v8"));
  set("u64ViaOut", v8::Boolean::New(isolate, ADDON_V8_U64_VIA_OUT != 0));
  set("xxh128Out", out128);
  set("setBytesPool",
      MakeFastFunction(isolate, context, SetBytesPool, nullptr, env_ext, 1));
  set("setStrScratch",
      MakeFastFunction(isolate, context, SetStrScratchNoop, nullptr, env_ext, 1));

  set("xxh32",
      CreateAlgoBundle(
          isolate, context, env, ADDON_ALGO_XXH32, ADDON_MODE_DEFAULT, env_ext));
  set("xxh64",
      CreateAlgoBundle(
          isolate, context, env, ADDON_ALGO_XXH64, ADDON_MODE_DEFAULT, env_ext));
  set("xxh3",
      CreateAlgoBundle(
          isolate, context, env, ADDON_ALGO_XXH3, ADDON_MODE_DEFAULT, env_ext));
  set("xxh128",
      CreateAlgoBundle(
          isolate, context, env, ADDON_ALGO_XXH128, ADDON_MODE_DEFAULT, env_ext));

  set("bindSeed",
      MakeFastFunction(isolate, context, BindSeed, nullptr, env_ext, 2));
  set("bindSecret",
      MakeFastFunction(isolate, context, BindSecret, nullptr, env_ext, 2));
  set("bindSecretAndSeed",
      MakeFastFunction(isolate, context, BindSecretAndSeed, nullptr, env_ext, 3));

  set("hasher", CreateHasherOps(isolate, context, env, env_ext));
}

}  // namespace xxhash_v8

extern "C" NODE_MODULE_EXPORT void NODE_MODULE_INITIALIZER(
    v8::Local<v8::Object> exports,
    v8::Local<v8::Value> module,
    v8::Local<v8::Context> context) {
  xxhash_v8::InitModule(exports, module, context);
}
