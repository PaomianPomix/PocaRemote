#!/usr/bin/env bash
# Build Sunshine with ninja. Env mirrors the configure step so any cmake
# re-run triggered by ninja stays on the injected version.
set +e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOGS="$ROOT/tools/msys2_logs"
cd "$ROOT/host/Sunshine" || exit 1
mkdir -p "$LOGS"
export CC=gcc CXX=g++ COMMIT=00a29943a3a38b4c8f0e6c35806d12111b142cd0 BRANCH=master BUILD_VERSION=2026.1119.1
export PATH="$PATH:/c/Program Files/nodejs"
ninja -C cmake-build-win64 -j20 > "$LOGS/build.log" 2>&1
echo "BUILD_RC=$?"
echo '--- build.log tail ---'
tail -n 60 "$LOGS/build.log" | tr -d '\r'
