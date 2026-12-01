#!/usr/bin/env bash
# Install Sunshine Windows build dependencies (mirrors .github/workflows/ci-windows.yml
# ucrt64 matrix + docs/building.md; doxygen/graphviz omitted because BUILD_DOCS=OFF)
set +e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOGS="$ROOT/tools/msys2_logs"
mkdir -p "$LOGS"
pkgs=(
  git
  mingw-w64-ucrt-x86_64-boost
  mingw-w64-ucrt-x86_64-cmake
  mingw-w64-ucrt-x86_64-cppwinrt
  mingw-w64-ucrt-x86_64-curl-winssl
  mingw-w64-ucrt-x86_64-gcc
  mingw-w64-ucrt-x86_64-miniupnpc
  mingw-w64-ucrt-x86_64-nlohmann-json
  mingw-w64-ucrt-x86_64-onevpl
  mingw-w64-ucrt-x86_64-openssl
  mingw-w64-ucrt-x86_64-opus
  mingw-w64-ucrt-x86_64-toolchain
  mingw-w64-ucrt-x86_64-qt6-static
  mingw-w64-ucrt-x86_64-MinHook
  mingw-w64-ucrt-x86_64-nsis
)
pacman -S --needed --noconfirm "${pkgs[@]}" > "$LOGS/pacman_deps.log" 2>&1
echo "PACMAN_DEPS_RC=$?"
echo "--- deps log tail ---"
tail -n 40 "$LOGS/pacman_deps.log" | tr -d '\r'
