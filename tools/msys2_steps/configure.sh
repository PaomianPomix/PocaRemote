#!/usr/bin/env bash
# Configure Sunshine for Windows x64 (UCRT64) - matches official CI env vars
# and the publisher identity requested for this PocaRemote build.
set +e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOGS="$ROOT/tools/msys2_logs"
cd "$ROOT/host/Sunshine" || exit 1
mkdir -p "$LOGS"

export CC=gcc CXX=g++ COMMIT=00a29943a3a38b4c8f0e6c35806d12111b142cd0 BRANCH=master BUILD_VERSION=2026.1119.1
export PATH="$PATH:/c/Program Files/nodejs"

echo '--- toolchain versions ---'
gcc --version | head -n 1
cmake --version | head -n 1
ninja --version
git --version
echo '--- node/npm reachable in MSYS2 shell ---'
node --version
npm --version
echo '--- race check: src/poca ---'
if [ -d src/poca ]; then echo POCA_PRESENT; ls src/poca | head -n 10; else echo POCA_ABSENT; fi
echo '--- git status (short) ---'
git status --short | head -n 10

cmake -B cmake-build-win64 -G Ninja -S . \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_WERROR=OFF \
  -DDOTNET_EXECUTABLE="${DOTNET_EXECUTABLE:-$ROOT/tools/dotnet-sdk/dotnet.exe}" \
  -DSUNSHINE_PUBLISHER_NAME=PocaRemote \
  -DSUNSHINE_PUBLISHER_WEBSITE=https://github.com/PocaRemote \
  -DSUNSHINE_PUBLISHER_ISSUE_URL=https://github.com/PocaRemote/issues \
  -DBUILD_DOCS=OFF \
  > "$LOGS/configure.log" 2>&1
echo "CONFIGURE_RC=$?"
echo '--- configure.log tail ---'
tail -n 45 "$LOGS/configure.log" | tr -d '\r'
