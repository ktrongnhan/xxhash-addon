{
  "variables": {
    "is_debug%": "<!(node -e \"process.stdout.write(process.env.DEBUG === '1' ? 'yes' : 'no')\")",
    "is_clang%": "<!(node -e \"const p = require('path'); process.stdout.write(p.basename(process.env.CC || '').startsWith('clang') ? 'yes' : 'no')\")",
    "use_clang_cl%": "<!(node -e \"process.stdout.write(process.env.USE_CLANG_CL === '1' ? 'yes' : 'no')\")",
    "use_lld%": "<!(node -e \"process.stdout.write(process.env.USE_LLD === '1' ? 'yes' : 'no')\")",
    "macos_target%": "<!(node -e \"process.stdout.write(process.env.MACOSX_DEPLOYMENT_TARGET || (process.arch === 'arm64' ? '11.0' : '10.15'))\")"
  },
  "targets": [
    {
      "target_name": "addon",
      "include_dirs": [
        "xxHash",
        "src"
      ],
      "sources": [
        "src/addon.c",
        "src/algo_ops.c",
        "src/input.c"
      ],
      "defines": [
        "NAPI_VERSION=8",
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
          "OS=='linux' and use_lld=='yes'",
          {
            "ldflags": [
              "-fuse-ld=lld"
            ]
          }
        ],
        [
          "OS=='mac'",
          {
            "xcode_settings": {
              "MACOSX_DEPLOYMENT_TARGET": "<(macos_target)",
              "GCC_C_LANGUAGE_STANDARD": "c99",
              "GCC_OPTIMIZATION_LEVEL": "3",
              "GCC_SYMBOLS_PRIVATE_EXTERN": "YES",
              "OTHER_LDFLAGS": [
                "-Wl,-dead_strip_dylibs"
              ]
            }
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
        ],
        [
          "is_debug=='yes'",
          {
            "conditions": [
              [
                "OS=='linux'",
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
                    "-fsanitize=undefined",
                    "-Wl,--as-needed"
                  ]
                }
              ],
              [
                "OS=='mac'",
                {
                  "xcode_settings": {
                    "OTHER_CFLAGS": [
                      "-g",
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
                  }
                }
              ],
              [
                "OS=='win'",
                {
                  "msvs_settings": {
                    "VCCLCompilerTool": {
                      "Optimization": 0,
                      "BasicRuntimeChecks": 3,
                      "OmitFramePointers": "false",
                      "WarningLevel": 4
                    }
                  }
                }
              ]
            ]
          },
          {
            "conditions": [
              [
                "OS=='linux'",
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
                    "-flto",
                    "-Wl,--as-needed"
                  ],
                  "conditions": [
                    [
                      "target_arch=='arm64' and is_clang=='yes'",
                      {
                        "cflags": [
                          "-fno-slp-vectorize"
                        ],
                        "conditions": [
                          [
                            "use_lld=='yes'",
                            {
                              "ldflags": [
                                "-Wl,-mllvm,-vectorize-slp=false"
                              ]
                            },
                            {
                              "ldflags": [
                                "-Wl,-plugin-opt=-vectorize-slp=false"
                              ]
                            }
                          ]
                        ]
                      }
                    ]
                  ]
                }
              ],
              [
                "OS=='mac'",
                {
                  "xcode_settings": {
                    "OTHER_CFLAGS": [
                      "-flto"
                    ],
                    "OTHER_LDFLAGS": [
                      "-flto"
                    ]
                  },
                  "conditions": [
                    [
                      "target_arch=='arm64'",
                      {
                        "xcode_settings": {
                          "OTHER_CFLAGS": [
                            "-fno-slp-vectorize"
                          ],
                          "OTHER_LDFLAGS": [
                            "-Wl,-mllvm,-vectorize-slp=false"
                          ]
                        }
                      }
                    ]
                  ]
                }
              ],
              [
                "OS=='win'",
                {
                  "msvs_settings": {
                    "VCCLCompilerTool": {
                      "Optimization": 2,
                      "RuntimeLibrary": 0,
                      "AdditionalOptions": [
                        "/Brepro"
                      ],
                      "AdditionalOptions!": [
                        "-fprofile-use=$(SolutionDir)node.profdata"
                      ]
                    },
                    "VCLinkerTool": {
                      "GenerateDebugInformation": "false",
                      "AdditionalOptions": [
                        "/Brepro"
                      ],
                      "AdditionalOptions!": [
                        "-fprofile-use=$(SolutionDir)node.profdata"
                      ]
                    }
                  },
                  "conditions": [
                    [
                      "use_clang_cl=='yes'",
                      {
                        "msvs_settings": {
                          "VCCLCompilerTool": {
                            "WholeProgramOptimization": "false",
                            "AdditionalOptions": [
                              "/clang:-O3"
                            ]
                          },
                          "VCLinkerTool": {
                            "LinkTimeCodeGeneration": 0
                          }
                        },
                        "conditions": [
                          [
                            "target_arch=='arm64'",
                            {
                              "msvs_settings": {
                                "VCCLCompilerTool": {
                                  "AdditionalOptions": [
                                    "/clang:-fno-slp-vectorize"
                                  ]
                                }
                              }
                            }
                          ]
                        ]
                      },
                      {
                        "msvs_settings": {
                          "VCCLCompilerTool": {
                            "EnableIntrinsicFunctions": "true",
                            "FavorSizeOrSpeed": 1,
                            "InlineFunctionExpansion": 2,
                            "WholeProgramOptimization": "true",
                            "AdditionalOptions": [
                              "/Ob3"
                            ]
                          },
                          "VCLinkerTool": {
                            "LinkTimeCodeGeneration": 1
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
      ]
    }
  ]
}
