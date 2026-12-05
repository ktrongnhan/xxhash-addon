'use strict';

const PLATFORMS = [
  {
    target: 'linux-x64-gnu',
    name: '@xxhash-addon/linux-x64-gnu',
    os: ['linux'],
    cpu: ['x64'],
    libc: ['glibc'],
  },
  {
    target: 'linux-x64-musl',
    name: '@xxhash-addon/linux-x64-musl',
    os: ['linux'],
    cpu: ['x64'],
    libc: ['musl'],
  },
  {
    target: 'linux-arm64-gnu',
    name: '@xxhash-addon/linux-arm64-gnu',
    os: ['linux'],
    cpu: ['arm64'],
    libc: ['glibc'],
  },
  {
    target: 'linux-arm64-musl',
    name: '@xxhash-addon/linux-arm64-musl',
    os: ['linux'],
    cpu: ['arm64'],
    libc: ['musl'],
  },
  {
    target: 'darwin-arm64',
    name: '@xxhash-addon/darwin-arm64',
    os: ['darwin'],
    cpu: ['arm64'],
  },
  {
    target: 'darwin-x64',
    name: '@xxhash-addon/darwin-x64',
    os: ['darwin'],
    cpu: ['x64'],
  },
  {
    target: 'win32-x64-msvc',
    name: '@xxhash-addon/win32-x64-msvc',
    os: ['win32'],
    cpu: ['x64'],
  },
  {
    target: 'win32-arm64-msvc',
    name: '@xxhash-addon/win32-arm64-msvc',
    os: ['win32'],
    cpu: ['arm64'],
  },
];

module.exports = { PLATFORMS };
