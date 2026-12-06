{
  "variables": {
    "debug_build%": "<!(node -e \"process.stdout.write(process.env.DEBUG === '1' ? 'yes' : 'no')\")",
    "use_clang_cl%": "<!(node -e \"process.stdout.write(process.env.USE_CLANG_CL === '1' ? 'yes' : 'no')\")",
    "build_v8%": "<!(node -e \"process.stdout.write(process.env.BUILD_V8 === '0' ? 'no' : 'yes')\")",
    "build_napi%": "<!(node -e \"process.stdout.write(process.env.BUILD_NAPI === '0' ? 'no' : 'yes')\")",
    "v8_headers_dir%": "<!(node -e \"process.stdout.write(process.env.XXHASH_V8_HEADERS_DIR || ('.v8-headers/' + process.version))\")",
    "macosx_deployment_target%": "<!(node -e \"process.stdout.write(process.env.MACOSX_DEPLOYMENT_TARGET || '11.0')\")"
  },
  "target_defaults": {
    "include_dirs": [
      "xxHash",
      "src"
    ],
    "defines": [
      "XXH3_STREAM_USE_STACK=1"
    ],
    "conditions": [
      [
        "target_arch=='x64' or target_arch=='ia32'",
        {
          "sources": [
            "xxHash/xxh_x86dispatch.c"
          ],
          "defines": [
            "XXHASH_DISPATCH=1"
          ]
        }
      ],
      [
        "OS=='linux'",
        {
          "ldflags": [
            "-Wl,--as-needed"
          ]
        }
      ],
      [
        "OS=='win' and use_clang_cl=='yes'",
        {
          "msbuild_toolset": "ClangCL",
          "configurations": {
            "Release": {
              "msbuild_toolset": "ClangCL"
            },
            "Debug": {
              "msbuild_toolset": "ClangCL"
            }
          }
        }
      ]
    ]
  },
  "targets": [],
  "conditions": [
    [
      "build_napi=='yes'",
      {
        "targets": [
          {
            "target_name": "addon-napi",
            "defines": [
              "NAPI_VERSION=8"
            ],
            "sources": [
              "src/common/hex_lut.c",
              "src/napi/napi_input.c",
              "src/napi/napi_addon.c"
            ],
            "conditions": [
              [
                "debug_build=='yes'",
                {
                  "cflags": [
                    "-g",
                    "-O3",
                    "-fvisibility=hidden",
                    "-pedantic",
                    "-Wall",
                    "-Wextra",
                    "-Werror",
                    "-fsanitize=address",
                    "-fsanitize=undefined",
                    "-fno-sanitize-recover=all"
                  ],
                  "cflags_c": [
                    "-std=c99",
                    "-Wstrict-prototypes"
                  ],
                  "ldflags": [
                    "-fsanitize=address",
                    "-fsanitize=undefined"
                  ],
                  "xcode_settings": {
                    "MACOSX_DEPLOYMENT_TARGET": "<(macosx_deployment_target)",
                    "GCC_C_LANGUAGE_STANDARD": "c99",
                    "GCC_OPTIMIZATION_LEVEL": "3",
                    "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
                    "OTHER_CFLAGS": [
                      "-g",
                      "-O3",
                      "-fvisibility=hidden",
                      "-pedantic",
                      "-Wall",
                      "-Wextra",
                      "-Werror",
                      "-Wstrict-prototypes",
                      "-fsanitize=address",
                      "-fsanitize=undefined",
                      "-fno-sanitize-recover=all"
                    ],
                    "OTHER_LDFLAGS": [
                      "-fsanitize=address",
                      "-fsanitize=undefined"
                    ]
                  },
                  "msvs_settings": {
                    "VCCLCompilerTool": {
                      "BasicRuntimeChecks": 3,
                      "MinimalRebuild": "false",
                      "OmitFramePointers": "false",
                      "Optimization": 0,
                      "WarningLevel": 4
                    }
                  }
                },
                {
                  "cflags": [
                    "-O3",
                    "-fvisibility=hidden",
                    "-flto"
                  ],
                  "cflags_c": [
                    "-std=c99"
                  ],
                  "ldflags": [
                    "-flto"
                  ],
                  "xcode_settings": {
                    "MACOSX_DEPLOYMENT_TARGET": "<(macosx_deployment_target)",
                    "GCC_C_LANGUAGE_STANDARD": "c99",
                    "GCC_OPTIMIZATION_LEVEL": "3",
                    "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
                    "OTHER_CFLAGS": [
                      "-O3",
                      "-fvisibility=hidden",
                      "-flto"
                    ],
                    "OTHER_LDFLAGS": [
                      "-flto"
                    ]
                  },
                  "conditions": [
                    [
                      "OS=='win' and use_clang_cl=='yes'",
                      {
                        "msvs_settings": {
                          "VCCLCompilerTool": {
                            "Optimization": 2,
                            "WholeProgramOptimization": "false",
                            "AdditionalOptions": [
                              "/clang:-O3"
                            ],
                            "AdditionalOptions!": [
                              "-fprofile-use=$(SolutionDir)node.profdata"
                            ]
                          },
                          "VCLinkerTool": {
                            "AdditionalOptions": [
                              "/Brepro"
                            ],
                            "AdditionalOptions!": [
                              "-fprofile-use=$(SolutionDir)node.profdata"
                            ]
                          }
                        }
                      }
                    ],
                    [
                      "OS=='win' and use_clang_cl!='yes'",
                      {
                        "msvs_settings": {
                          "VCCLCompilerTool": {
                            "Optimization": 2,
                            "IntrinsicFunctions": "true",
                            "FavorSizeOrSpeed": 1,
                            "WholeProgramOptimization": "true",
                            "AdditionalOptions": [
                              "/Ob3"
                            ]
                          },
                          "VCLinkerTool": {
                            "LinkTimeCodeGeneration": 1,
                            "AdditionalOptions": [
                              "/Brepro"
                            ]
                          }
                        }
                      }
                    ]
                  ]
                }
              ]
            ]
          }
        ]
      }
    ],
    [
      "build_v8=='yes'",
      {
        "targets": [
          {
            "target_name": "addon-v8",
            "include_dirs": [
              "<(v8_headers_dir)"
            ],
            "sources": [
              "src/common/hex_lut.c",
              "src/v8/oneshot.cc",
              "src/v8/hasher.cc",
              "src/v8/addon_v8.cc"
            ],
            "conditions": [
              [
                "debug_build=='yes'",
                {
                  "cflags": [
                    "-g",
                    "-O3",
                    "-fvisibility=hidden",
                    "-Wall",
                    "-Wextra",
                    "-Werror",
                    "-Wno-unused-parameter",
                    "-fsanitize=address",
                    "-fsanitize=undefined",
                    "-fno-sanitize-recover=all"
                  ],
                  "cflags_c": [
                    "-std=c99"
                  ],
                  "cflags_cc": [
                    "-fno-exceptions",
                    "-fno-rtti"
                  ],
                  "ldflags": [
                    "-fsanitize=address",
                    "-fsanitize=undefined"
                  ],
                  "xcode_settings": {
                    "MACOSX_DEPLOYMENT_TARGET": "<(macosx_deployment_target)",
                    "GCC_C_LANGUAGE_STANDARD": "c99",
                    "GCC_OPTIMIZATION_LEVEL": "3",
                    "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
                    "GCC_ENABLE_CPP_EXCEPTIONS": "NO",
                    "GCC_ENABLE_CPP_RTTI": "NO",
                    "OTHER_CFLAGS": [
                      "-g",
                      "-O3",
                      "-fvisibility=hidden",
                      "-Wall",
                      "-Wextra",
                      "-Werror",
                      "-Wno-unused-parameter",
                      "-fsanitize=address",
                      "-fsanitize=undefined",
                      "-fno-sanitize-recover=all"
                    ],
                    "OTHER_LDFLAGS": [
                      "-fsanitize=address",
                      "-fsanitize=undefined"
                    ]
                  },
                  "msvs_settings": {
                    "VCCLCompilerTool": {
                      "BasicRuntimeChecks": 3,
                      "ExceptionHandling": 0,
                      "RuntimeTypeInfo": "false",
                      "MinimalRebuild": "false",
                      "OmitFramePointers": "false",
                      "Optimization": 0,
                      "WarningLevel": 3
                    }
                  }
                },
                {
                  "cflags": [
                    "-O3",
                    "-fvisibility=hidden",
                    "-flto"
                  ],
                  "cflags_c": [
                    "-std=c99"
                  ],
                  "cflags_cc": [
                    "-fno-exceptions",
                    "-fno-rtti"
                  ],
                  "ldflags": [
                    "-flto"
                  ],
                  "xcode_settings": {
                    "MACOSX_DEPLOYMENT_TARGET": "<(macosx_deployment_target)",
                    "GCC_C_LANGUAGE_STANDARD": "c99",
                    "GCC_OPTIMIZATION_LEVEL": "3",
                    "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
                    "GCC_ENABLE_CPP_EXCEPTIONS": "NO",
                    "GCC_ENABLE_CPP_RTTI": "NO",
                    "OTHER_CFLAGS": [
                      "-O3",
                      "-fvisibility=hidden",
                      "-flto"
                    ],
                    "OTHER_LDFLAGS": [
                      "-flto"
                    ]
                  },
                  "conditions": [
                    [
                      "OS=='win' and use_clang_cl=='yes'",
                      {
                        "msvs_settings": {
                          "VCCLCompilerTool": {
                            "Optimization": 2,
                            "WholeProgramOptimization": "false",
                            "ExceptionHandling": 0,
                            "RuntimeTypeInfo": "false",
                            "AdditionalOptions": [
                              "/clang:-O3"
                            ],
                            "AdditionalOptions!": [
                              "-fprofile-use=$(SolutionDir)node.profdata"
                            ]
                          },
                          "VCLinkerTool": {
                            "AdditionalOptions": [
                              "/Brepro"
                            ],
                            "AdditionalOptions!": [
                              "-fprofile-use=$(SolutionDir)node.profdata"
                            ]
                          }
                        }
                      }
                    ],
                    [
                      "OS=='win' and use_clang_cl!='yes'",
                      {
                        "msvs_settings": {
                          "VCCLCompilerTool": {
                            "Optimization": 2,
                            "IntrinsicFunctions": "true",
                            "FavorSizeOrSpeed": 1,
                            "WholeProgramOptimization": "true",
                            "ExceptionHandling": 0,
                            "RuntimeTypeInfo": "false",
                            "AdditionalOptions": [
                              "/Ob3"
                            ]
                          },
                          "VCLinkerTool": {
                            "LinkTimeCodeGeneration": 1,
                            "AdditionalOptions": [
                              "/Brepro"
                            ]
                          }
                        }
                      }
                    ]
                  ]
                }
              ]
            ]
          }
        ]
      }
    ]
  ]
}
