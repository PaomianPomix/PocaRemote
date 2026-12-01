#!/usr/bin/env bash
# Prepend TUNA (Tsinghua) mirror to the pacman mirrorlists used by this build.
# The stock primary servers (mirror.msys2.org / repo.msys2.org) stall <1B/s and
# return 503 from this network; TUNA measured ~6MB/s. Guard checks line 1 so a
# rerun is idempotent (TUNA already appears deeper in the shipped Tier 1 list,
# so a plain grep -q tuna would false-positive).
set -e
TUNA_MINGW='https://mirrors.tuna.tsinghua.edu.cn/msys2/mingw/$repo/'
TUNA_MSYS='https://mirrors.tuna.tsinghua.edu.cn/msys2/msys/$arch/'
head -n 1 /etc/pacman.d/mirrorlist.mingw | grep -q mirrors.tuna || \
  sed -i "1i Server = $TUNA_MINGW" /etc/pacman.d/mirrorlist.mingw
head -n 1 /etc/pacman.d/mirrorlist.msys | grep -q mirrors.tuna || \
  sed -i "1i Server = $TUNA_MSYS" /etc/pacman.d/mirrorlist.msys
echo '--- mirrorlist.mingw head ---'
head -n 4 /etc/pacman.d/mirrorlist.mingw | tr -d '\r'
echo '--- mirrorlist.msys head ---'
head -n 4 /etc/pacman.d/mirrorlist.msys | tr -d '\r'
echo MIRROR_SWITCH_OK
