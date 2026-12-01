#!/usr/bin/env bash
# MSYS2 first system update round (may terminate the shell - that is expected)
set +e
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOGS="$ROOT/tools/msys2_logs"
mkdir -p "$LOGS"
pacman -Syu --noconfirm > "$LOGS/pacman1.log" 2>&1
echo "PACMAN1_RC=$?"
echo "--- pacman1.log tail ---"
tail -n 30 "$LOGS/pacman1.log" | tr -d '\r'
