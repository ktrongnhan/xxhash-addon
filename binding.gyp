{
  "target_defaults": {
    "include_dirs": [
      "xxHash",
      "src"
    ],
    "sources": [
      "src/addon.c",
      "src/input.c",
      "src/xxh32.c",
      "src/xxh64.c",
      "src/xxh3.c",
      "src/xxh128.c"
    ]
  },
  "targets": [
    {
      "target_name": "addon",
      "conditions": [
        [
          "target_arch=='x64' or target_arch=='ia32'",
          {
            "sources": ["xxHash/xxh_x86dispatch.c"],
            "defines": ["XXHASH_DISPATCH=1"]
          }
        ],
        [
          "(OS!='win' and '<!(echo $DEBUG)'=='1') or (OS=='win' and '<!(echo %DEBUG%)'=='1')",
          {
            # Sanitizer build: same as release (-O3 + defines) but with
            # ASan, UBSan, and debug symbols. Tests the actual code users get.
            "cflags": [
              "-g",
              "-O3",
              "-std=c99",
              "-pedantic",
              "-Wall",
              "-Wextra",
              "-Werror",
              "-Wstrict-prototypes",
              "-fsanitize=address",
              "-fsanitize=undefined",
              "-fno-sanitize-recover=all",
            ],
            "ldflags": [
              "-fsanitize=address",
              "-fsanitize=undefined",
            ],
            "defines": [
              "XXH3_STREAM_USE_STACK=1",
            ],
            "xcode_settings": {
              "MACOSX_DEPLOYMENT_TARGET": "<!(echo ${MACOSX_DEPLOYMENT_TARGET:-11.0})",
              "GCC_OPTIMIZATION_LEVEL": "3",
              "OTHER_CFLAGS": [
                "-g",
                "-O3",
                "-std=c99",
                "-pedantic",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-Wstrict-prototypes",
                "-fsanitize=address",
                "-fsanitize=undefined",
                "-fno-sanitize-recover=all",
              ],
              "OTHER_LDFLAGS": [
                "-fsanitize=address",
                "-fsanitize=undefined"
              ]
            },
            "msvs_settings": {
              "VCCLCompilerTool": {
                "BasicRuntimeChecks": 3, # /RTC1
                "MinimalRebuild": "false",
                "OmitFramePointers": "false",
                "Optimization": 2, # /O2, max speed (match release)
                "WarningLevel": 4, # /W4, max level of warning
              }
            }
          },
          {
            "cflags": [
              "-O3",
              "-std=c99",
            ],
            "defines": [
              "XXH3_STREAM_USE_STACK=1",
            ],
            "msvs_settings": {
              "VCCLCompilerTool": {
                "Optimization": 2, # /O2, max speed
              },
              "VCLinkerTool": {
                "AdditionalOptions": ["/Brepro"]
              }
            },
            "xcode_settings": {
              "MACOSX_DEPLOYMENT_TARGET": "<!(echo ${MACOSX_DEPLOYMENT_TARGET:-11.0})",
              "GCC_OPTIMIZATION_LEVEL": "3", # stop gyp from defaulting to -Os
              "OTHER_CFLAGS": [
                "-O3",
                "-std=c99",
              ]
            }
          }
        ]
      ]
    }
  ]
}
