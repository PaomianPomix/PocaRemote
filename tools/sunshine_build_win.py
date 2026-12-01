#!/usr/bin/env python3
"""Build LizardByte Sunshine (upstream master 00a2994, 2026-11-19) from source
on the LOCAL Windows host via MSYS2/UCRT64 -- no remote servers, no WSL.

Windows twin of sunshine_build_wsl.py:

  - every MSYS2 command runs through
    C:\\msys64\\msys2_shell.cmd -defterm -here -no-start -ucrt64 -c "..."
    (AGENTS.md convention for this repo)
  - msys2_shell.cmd forwards -c arguments through cmd.exe FOR /F, so embedded
    double quotes / parentheses / percent / exclamation marks break it. The
    driver therefore writes each step as a bash script (LF endings) under
    tools/msys2_steps/ and only passes `bash <repo>/tools/msys2_steps/<x>.sh`
    through -c.
  - source tree: <repo>/host/Sunshine (shallow clone at pinned commit,
    full third-party submodules) -- built in place, build dir cmake-build-win64
    (AGENTS.md requires the cmake-build- prefix)
  - prebuilt FFmpeg: third-party/build-deps at HEAD d0ac5ef carries exact tag
    v2026.1017.131201, so cmake/dependencies/ffmpeg.cmake takes the TAG path:
    it wants ${CMAKE_BINARY_DIR}/_deps/ffmpeg-v2026.1017.131201/Windows-AMD64-ffmpeg.tar.gz
    (CMAKE_SYSTEM_PROCESSOR is AMD64 under MinGW, matching the LizardByte/build-deps
    release asset name). We pre-download that asset from the tag release and stage
    it there, so configure never downloads it.
  - version injected exactly like official CI (cmake/prep/build_version.cmake):
    env COMMIT=00a29943a3a38b4c8f0e6c35806d12111b142cd0 BRANCH=master
        BUILD_VERSION=2026.1119.1   -> PROJECT_VERSION / GITHUB_COMMIT
  - dependency list mirrors .github/workflows/ci-windows.yml (ucrt64 matrix) plus
    docs/building.md; doxygen/graphviz are skipped because BUILD_DOCS=OFF
  - DEVIATION from stock MSYS2: the primary pacman servers (mirror.msys2.org /
    repo.msys2.org) stall <1 byte/sec and 503 from this network, failing the
    dependency transaction. The driver prepends the TUNA mirror (measured
    ~6MB/s here) as Server line 1 of /etc/pacman.d/mirrorlist.mingw and
    mirrorlist.msys; official servers remain as fallback.
  - web UI needs NATIVE Windows Node.js (MSYS2 node is unsupported upstream);
    the driver exports its directory into the MSYS2 shell PATH like CI does
  - verify: run cmake-build-win64/sunshine.exe --version with cwd=build dir
    (SUNSHINE_ASSETS_DIR is the relative default "assets", so the build tree
    provides assets/apps.json). sunshine.exe links zlib1.dll dynamically
    (cmake/targets/windows.cmake find_library ZLIB1); the packaged layout
    ships it next to the exe, so the driver copies it from the MSYS2 prefix
    before verifying.

Usage:
  python sunshine_build_win.py [--step all|probe|msys2|update|deps|ffmpeg|
                                    configure|build|verify|deploy]
                               [--jobs N] [--skip-msys2-install]

Artifacts: <repo>/host/Sunshine/cmake-build-win64/sunshine.exe
           (+ BUILD-INFO.txt next to it)
Report:    <repo>/tools/sunshine_build_win_report.json
Full logs: <repo>/tools/msys2_logs/<step>.log
Step cmds: <repo>/tools/msys2_steps/<step>.sh
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime

# ---------------------------------------------------------------- constants
REPO_WIN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def win_to_posix(path):
    """Map a Windows path to the MSYS2 form used inside the MSYS2 shell."""
    text = str(path).replace("\\", "/")
    if re.match(r"^[A-Za-z]:/", text):
        return "/" + text[0].lower() + text[2:]
    return text


SRC_WIN = os.path.join(REPO_WIN, "host", "Sunshine")
BUILD_DIR = "cmake-build-win64"                    # AGENTS.md cmake-build- prefix
SRC_POSIX = win_to_posix(SRC_WIN)
BUILD_POSIX = f"{SRC_POSIX}/{BUILD_DIR}"

WIN_TOOLS = os.path.join(REPO_WIN, "tools")
STEPS_WIN = os.path.join(WIN_TOOLS, "msys2_steps")
LOGS_WIN = os.path.join(WIN_TOOLS, "msys2_logs")
LOGS_POSIX = win_to_posix(LOGS_WIN)
LOCAL_REPORT = os.path.join(WIN_TOOLS, "sunshine_build_win_report.json")
LOCAL_BUILD_INFO = os.path.join(
    SRC_WIN, BUILD_DIR, "BUILD-INFO.txt")

MSYS2_ROOT = os.environ.get("MSYS2_ROOT", r"C:\msys64")
MSYS2_SHELL = os.path.join(MSYS2_ROOT, "msys2_shell.cmd")
MSYS2_INSTALLER_URL = ("https://github.com/msys2/msys2-installer/"
                        "releases/latest/download/msys2-x86_64-latest.exe")
MSYS2_INSTALLER_WIN = os.path.join(WIN_TOOLS, "msys2-x86_64-latest.exe")

BUILD_DEPS_DIR = os.path.join(SRC_WIN, "third-party", "build-deps")
FFMPEG_TAG = None            # resolved from the build-deps submodule
FFMPEG_TAR_NAME = "Windows-AMD64-ffmpeg.tar.gz"
FFMPEG_TAR_WIN = os.path.join(WIN_TOOLS, FFMPEG_TAR_NAME)

PINNED = "00a29943a3a38b4c8f0e6c35806d12111b142cd0"  # upstream master 2026-11-19
BUILD_VERSION = "2026.1119.1"
NODE_MIN = (22, 12, 0)         # vite 8 needs node >= 22.12 (or 20.19+)

# cmake/packaging/windows_wix.cmake runs `dotnet tool install wix` at CONFIGURE
# time whenever find_program(DOTNET_EXECUTABLE dotnet) finds ANY dotnet, and
# fatal-errors when it is a runtime-only install (this machine has one at
# C:/Program Files/dotnet). The CI answer is a full .NET SDK (11.x); we get the
# same without elevation via the portable SDK zip and pin the cache variable so
# find_program skips its search (HINTS would otherwise keep finding the
# runtime-only dotnet under Program Files).
DOTNET_SDK_URL = "https://aka.ms/dotnet/11.0/dotnet-sdk-win-x64.zip"
DOTNET_SDK_WIN = os.path.join(WIN_TOOLS, "dotnet-sdk")
DOTNET_EXE_WIN = os.path.join(DOTNET_SDK_WIN, "dotnet.exe")
DOTNET_EXE_POSIX = win_to_posix(DOTNET_EXE_WIN)

# mirrors .github/workflows/ci-windows.yml (ucrt64) + docs/building.md;
# doxygen/graphviz omitted because BUILD_DOCS=OFF
PACMAN_DEPS = [
    "git",
    "mingw-w64-ucrt-x86_64-boost",
    "mingw-w64-ucrt-x86_64-cmake",
    "mingw-w64-ucrt-x86_64-cppwinrt",
    "mingw-w64-ucrt-x86_64-curl-winssl",
    "mingw-w64-ucrt-x86_64-gcc",
    "mingw-w64-ucrt-x86_64-miniupnpc",
    "mingw-w64-ucrt-x86_64-nlohmann-json",
    "mingw-w64-ucrt-x86_64-onevpl",
    "mingw-w64-ucrt-x86_64-openssl",
    "mingw-w64-ucrt-x86_64-opus",
    "mingw-w64-ucrt-x86_64-toolchain",
    "mingw-w64-ucrt-x86_64-qt6-static",
    # not listed in docs/building.md or ci-windows.yml, but required here:
    # with SUNSHINE_ENABLE_TRAY=ON and static Qt, Qt's TIFF image plugin needs
    # the static libtiff-4 link interface (cmake/dependencies/common.cmake
    # pkg_check_modules SUNSHINE_STATIC_TIFF)
    "mingw-w64-ucrt-x86_64-libtiff",
    "mingw-w64-ucrt-x86_64-MinHook",
    "mingw-w64-ucrt-x86_64-nsis",
]

CMAKE_ARGS = [
    "cmake",
    "-B", BUILD_DIR,
    "-G", "Ninja",
    "-S", ".",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DBUILD_WERROR=OFF",
    # pin the portable .NET SDK so the configure-time WiX tool install runs
    # against a full SDK instead of the runtime-only dotnet in Program Files
    f"-DDOTNET_EXECUTABLE={DOTNET_EXE_POSIX}",
    "-DSUNSHINE_PUBLISHER_NAME=PocaRemote",
    "-DSUNSHINE_PUBLISHER_WEBSITE=https://github.com/PocaRemote",
    "-DSUNSHINE_PUBLISHER_ISSUE_URL=https://github.com/PocaRemote/issues",
    "-DBUILD_DOCS=OFF",
]

# Brand the executable's icon resource with the repository's own icon (created by
# tools/generate-icons.py). Sunshine exposes SUNSHINE_ICON_PATH for exactly this.
BRAND_ICON_WIN = os.path.join(REPO_WIN, "assets", "branding", "windows", "poca.ico")
if os.path.isfile(BRAND_ICON_WIN):
    CMAKE_ARGS.append(f"-DSUNSHINE_ICON_PATH={win_to_posix(BRAND_ICON_WIN)}")

TIMES = {}
REPORT = {
    "pinned_commit": PINNED,
    "build_version": BUILD_VERSION,
    "env": {},
    "deps": {},
    "build": {},
    "verify": {},
    "phases": {},
}


def log(msg=""):
    print(msg, flush=True)


def phase(name):
    class _C:
        def __enter__(self):
            log(f"\n=== PHASE {name} START ===")
            self.t0 = time.time()
            return self

        def __exit__(self, exc_type, exc, tb):
            dur = round(time.time() - self.t0, 1)
            TIMES[name] = dur
            REPORT["phases"][name] = dur
            if exc_type is None:
                log(f"=== PHASE {name} DONE ({dur}s)")
            else:
                log(f"=== PHASE {name} FAILED after {dur}s")
            return False
    return _C()


# ---------------------------------------------------------------- helpers

def run_win(argv, timeout=600, cwd=None):
    """Run a Windows command; returns (text, rc)."""
    try:
        proc = subprocess.run(argv, capture_output=True, text=True,
                              encoding="utf-8", errors="replace",
                              timeout=timeout, cwd=cwd)
        out = proc.stdout or ""
        err = proc.stderr or ""
        rc = proc.returncode
    except subprocess.TimeoutExpired:
        return "[timeout]", -1
    text = out
    if err.strip() and err.strip() != out.strip():
        text = out + "\n[stderr] " + err
    return text, rc


def win_out(argv, timeout=120, cwd=None):
    text, _rc = run_win(argv, timeout=timeout, cwd=cwd)
    return text


def write_step(name, body):
    """Write an LF-only bash step script; returns POSIX path for -c."""
    os.makedirs(STEPS_WIN, exist_ok=True)
    path = os.path.join(STEPS_WIN, f"{name}.sh")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("#!/usr/bin/env bash\n" + body)
    return win_to_posix(os.path.join(STEPS_WIN, f"{name}.sh"))


def msys(script_posix, timeout=1800):
    """Run `bash <script>` inside the UCRT64 MSYS2 shell (AGENTS.md prefix).

    The -c payload deliberately contains no quotes/parens/%/! so the batch
    file's FOR /F re-assembly in msys2_shell.cmd cannot corrupt it.
    Returns (stdout_text, shell_exit_code).
    """
    argv = [MSYS2_SHELL, "-defterm", "-here", "-no-start", "-ucrt64",
            "-c", f"bash {script_posix}"]
    text, rc = run_win(argv, timeout=timeout, cwd=SRC_WIN)
    log(f"$ msys2_shell -c 'bash {script_posix}' -> rc={rc}")
    shown = text if len(text) < 4000 else text[:4000] + "... [truncated]"
    log(shown)
    return text, rc


def log_tail(name, lines=40):
    path = os.path.join(LOGS_WIN, f"{name}.log")
    if not os.path.exists(path):
        return ""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read()
        return "\n".join(content.splitlines()[-lines:])
    except OSError:
        return ""


def ver_tuple(s):
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", s or "")
    if not m:
        return None
    return tuple(int(x) for x in m.groups() if x is not None)


def node_dir():
    """Locate native Windows nodejs directory (None if absent)."""
    out = win_out(["where.exe", "node"])
    m = re.search(r"(.*)node\.exe", out or "")
    return m.group(1) if m else None


def node_dir_posix():
    d = node_dir()
    if not d:
        return None
    drive = d[0].lower()
    rest = d[2:].replace("\\", "/")
    return f"/{drive}{rest}"


# ---------------------------------------------------------------- probe

def phase_probe():
    with phase("probe"):
        head = win_out(["git", "-C", SRC_WIN, "rev-parse", "HEAD"]).strip()
        REPORT["env"]["src_head"] = head
        log(f"[probe] src HEAD: {head}")
        REPORT["env"]["msys2_installed"] = os.path.exists(MSYS2_SHELL)
        log(f"[probe] msys2_shell.cmd present: "
            f"{REPORT['env']['msys2_installed']}")
        nd = node_dir()
        REPORT["env"]["node_dir"] = nd
        if nd:
            nv = win_out(["node", "--version"]).strip()
            REPORT["env"]["node"] = nv
            REPORT["env"]["npm"] = win_out(["npm", "--version"]).strip()
            log(f"[probe] native node {nv} at {nd} "
                f"(npm {REPORT['env']['npm']})")
            if ver_tuple(nv) < NODE_MIN:
                log(f"[probe] FATAL: node {nv} < {NODE_MIN}")
                return False
        else:
            log("[probe] FATAL: native Windows node.js not found")
            return False
        bd_head = win_out(["git", "-C", BUILD_DEPS_DIR, "rev-parse",
                           "HEAD"]).strip()
        REPORT["env"]["build_deps_head"] = bd_head
        log(f"[probe] build-deps HEAD: {bd_head}")
        return True


def resolve_ffmpeg_tag():
    """Replicate ffmpeg.cmake's tag resolution; returns tag or None."""
    win_out(["git", "-C", BUILD_DEPS_DIR, "fetch", "--tags",
             "--depth=1"], timeout=300)
    tag = win_out(["git", "-C", BUILD_DEPS_DIR, "tag", "--points-at",
                   "HEAD"]).strip()
    if not tag:
        tag = win_out(["git", "-C", BUILD_DEPS_DIR, "describe", "--tags",
                       "--exact-match"]).strip()
    return tag or None


# ---------------------------------------------------------------- msys2

def phase_msys2(skip_install=False):
    with phase("msys2"):
        if os.path.exists(MSYS2_SHELL):
            log("[msys2] C:\\msys64 already installed")
            return True
        if skip_install:
            log("[msys2] FATAL: MSYS2 missing and --skip-msys2-install set")
            return False
        if not os.path.exists(MSYS2_INSTALLER_WIN):
            log(f"[msys2] downloading {MSYS2_INSTALLER_URL}")
            text, rc = run_win(["curl.exe", "-L", "--retry", "3",
                                "-o", MSYS2_INSTALLER_WIN,
                                MSYS2_INSTALLER_URL], timeout=1800)
            log(f"[msys2] curl rc={rc}")
            if rc != 0:
                return False
        log("[msys2] silent install to C:\\msys64 ...")
        text, rc = run_win([MSYS2_INSTALLER_WIN, "in", "--root", MSYS2_ROOT,
                            "--confirm-command"], timeout=1800)
        tail = "\n".join((text or "").splitlines()[-12:])
        log(f"[msys2] installer rc={rc}\n{tail}")
        REPORT["deps"]["msys2_install_rc"] = rc
        return rc == 0 and os.path.exists(MSYS2_SHELL)


# ---------------------------------------------------------------- update

def phase_update():
    with phase("update"):
        body = (
            "set +e\n"
            f"mkdir -p {LOGS_POSIX}\n"
            "pacman -Syu --noconfirm > "
            f"{LOGS_POSIX}/pacman_update.log 2>&1\n"
            "echo PACMAN_UPDATE_RC=$?\n"
            f"tail -n 12 {LOGS_POSIX}/pacman_update.log "
            "| tr -d '\\r'\n"
        )
        text, rc = msys(write_step("pacman_update", body), timeout=2400)
        # a first update round may terminate the shell on purpose; rc may be
        # nonzero while the update itself succeeded, so run a second round
        tail = log_tail("pacman_update")
        done = "there is nothing to do" in tail or "今日无事可做" in tail
        if not done:
            log("[update] second round (shell-restart semantics)")
            text, rc = msys(write_step("pacman_update", body), timeout=2400)
            tail = log_tail("pacman_update")
        REPORT["deps"]["pacman_update_tail"] = tail
        return True


# ---------------------------------------------------------------- deps

def switch_mirrors():
    """Prepend the TUNA mirror as Server line 1 (see docstring deviation)."""
    body = (
        "set -e\n"
        'TUNA_MINGW="https://mirrors.tuna.tsinghua.edu.cn/msys2/mingw/$repo/"\n'  # noqa: E501
        'TUNA_MSYS="https://mirrors.tuna.tsinghua.edu.cn/msys2/msys/$arch/"\n'
        "head -n 1 /etc/pacman.d/mirrorlist.mingw | grep -q mirrors.tuna "
        '|| sed -i "1i Server = $TUNA_MINGW" /etc/pacman.d/mirrorlist.mingw\n'
        "head -n 1 /etc/pacman.d/mirrorlist.msys | grep -q mirrors.tuna "
        '|| sed -i "1i Server = $TUNA_MSYS" /etc/pacman.d/mirrorlist.msys\n'
        "head -n 1 /etc/pacman.d/mirrorlist.mingw\n"
        "head -n 1 /etc/pacman.d/mirrorlist.msys\n"
        "echo MIRROR_SWITCH_OK\n"
    )
    text, rc = msys(write_step("pacman_mirror", body), timeout=300)
    return "MIRROR_SWITCH_OK" in text


def phase_deps():
    with phase("deps"):
        if not switch_mirrors():
            log("[deps] WARNING: mirror switch failed; "
                "continuing with stock servers")
        pkg_list = " ".join(PACMAN_DEPS)
        body = (
            "set +e\n"
            f"mkdir -p {LOGS_POSIX}\n"
            f"pacman -S --needed --noconfirm {pkg_list} > "
            f"{LOGS_POSIX}/pacman_deps.log 2>&1\n"
            "echo PACMAN_DEPS_RC=$?\n"
            f"tail -n 40 {LOGS_POSIX}/pacman_deps.log "
            "| tr -d '\\r'\n"
        )
        text, rc = msys(write_step("pacman_deps", body), timeout=7200)
        tail = log_tail("pacman_deps", 60)
        ok = rc == 0 and "PACMAN_DEPS_RC=0" in text
        REPORT["deps"]["pacman_packages"] = PACMAN_DEPS
        REPORT["deps"]["pacman_deps_rc"] = rc
        if not ok:
            log("[deps] FAILED; log tail:\n" + tail)
            return False
        # record tool versions inside the ucrt64 shell
        body = (
            "set +e\n"
            "gcc --version | head -n 1\n"
            "cmake --version | head -n 1\n"
            "ninja --version\n"
            "git --version\n"
        )
        text, rc = msys(write_step("toolchain_versions", body), timeout=300)
        REPORT["deps"]["toolchain"] = text.strip()
        log(f"[deps] toolchain versions:\n{text.strip()}")
        return True


# ---------------------------------------------------------------- ffmpeg

def phase_ffmpeg():
    with phase("ffmpeg"):
        global FFMPEG_TAG
        FFMPEG_TAG = resolve_ffmpeg_tag()
        REPORT["build"]["ffmpeg_tag"] = FFMPEG_TAG
        log(f"[ffmpeg] build-deps tag at HEAD: "
            f"{FFMPEG_TAG or '(none -> latest path)'}")
        if not FFMPEG_TAG:
            # no tag: cmake takes the 'latest' release path
            url = ("https://github.com/LizardByte/build-deps/releases/"
                   f"latest/download/{FFMPEG_TAR_NAME}")
            stage_dir = os.path.join(SRC_WIN, BUILD_DIR, "_deps",
                                     "ffmpeg-latest")
        else:
            url = ("https://github.com/LizardByte/build-deps/releases/"
                   f"download/{FFMPEG_TAG}/{FFMPEG_TAR_NAME}")
            stage_dir = os.path.join(SRC_WIN, BUILD_DIR, "_deps",
                                     f"ffmpeg-{FFMPEG_TAG}")
        REPORT["build"]["ffmpeg_url"] = url
        REPORT["build"]["ffmpeg_stage_dir"] = stage_dir
        os.makedirs(stage_dir, exist_ok=True)
        staged = os.path.join(stage_dir, FFMPEG_TAR_NAME)
        if not os.path.exists(staged):
            log(f"[ffmpeg] downloading {url}")
            text, rc = run_win(["curl.exe", "-L", "--retry", "3",
                                "-o", FFMPEG_TAR_WIN, url], timeout=3600)
            if rc != 0:
                log(f"[ffmpeg] FATAL: download failed rc={rc}\n{text}")
                return False
        shutil.copyfile(FFMPEG_TAR_WIN, staged)
        size_mb = round(os.path.getsize(staged) / 2**20, 1)
        log(f"[ffmpeg] staged {staged} ({size_mb} MB)")
        # gzip integrity check inside the MSYS2 environment
        # (POSIX paths here have no spaces, so no quoting is needed)
        rel = f"_deps/{os.path.basename(stage_dir)}/{FFMPEG_TAR_NAME}"
        body = (
            "set +e\n"
            f"gzip -t {BUILD_POSIX}/{rel}\n"
            "echo GZIP_RC=$?\n"
        )
        text, rc = msys(write_step("ffmpeg_gzip_check", body), timeout=600)
        if "GZIP_RC=0" not in text:
            log("[ffmpeg] FATAL: staged tarball failed gzip -t")
            return False
        log("[ffmpeg] gzip -t OK")
        return True


# ---------------------------------------------------------------- dotnet sdk

def phase_sdk():
    with phase("sdk"):
        if os.path.exists(DOTNET_EXE_WIN):
            log(f"[sdk] portable .NET SDK present at {DOTNET_EXE_WIN}")
            return True
        zpath = os.path.join(WIN_TOOLS, "dotnet-sdk-win-x64.zip")
        log(f"[sdk] downloading {DOTNET_SDK_URL}")
        text, rc = run_win(["curl.exe", "-L", "--retry", "3", "-o",
                            zpath, DOTNET_SDK_URL], timeout=3600)
        if rc != 0 or os.path.getsize(zpath) < 300 * 2**20:
            log(f"[sdk] FATAL: SDK zip download failed rc={rc}")
            return False
        log("[sdk] extracting zip ...")
        if os.path.exists(DOTNET_SDK_WIN):
            shutil.rmtree(DOTNET_SDK_WIN)
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"Expand-Archive -LiteralPath '{zpath}' "
                        f"-DestinationPath '{DOTNET_SDK_WIN}' -Force"],
                       capture_output=True, timeout=1800)
        if not os.path.exists(DOTNET_EXE_WIN):
            log("[sdk] FATAL: dotnet.exe missing after extraction")
            return False
        text, _rc = run_win([DOTNET_EXE_WIN, "--list-sdks"], timeout=300)
        REPORT["deps"]["dotnet_sdk"] = text.strip()
        log(f"[sdk] SDKs:\n{text.strip()}")
        return True


# ---------------------------------------------------------------- configure

def phase_configure():
    with phase("configure"):
        nd = node_dir_posix()
        if not nd:
            log("[configure] FATAL: node not found for PATH export")
            return False
        exports = (
            "set +e\n"
            f"cd {SRC_POSIX}\n"
            f"mkdir -p {LOGS_POSIX}\n"
            f"export CC=gcc CXX=g++ COMMIT={PINNED} BRANCH=master "
            f"BUILD_VERSION={BUILD_VERSION}\n"
            f"export PATH=$PATH:{nd}\n"
            "node --version; npm --version\n"
        )
        args = " ".join(CMAKE_ARGS)
        body = exports + (
            f"{args} > {LOGS_POSIX}/configure.log 2>&1\n"
            "echo CONFIGURE_RC=$?\n"
            f"tail -n 45 {LOGS_POSIX}/configure.log "
            "| tr -d '\\r'\n"
        )
        text, rc = msys(write_step("configure", body), timeout=3600)
        tail = log_tail("configure", 60)
        REPORT["build"]["configure_cmd"] = args
        ok = "CONFIGURE_RC=0" in text
        if not ok:
            log("[configure] FAILED; log tail:\n" + tail)
            return False
        log("[configure] ok; summary tail:\n"
            + "\n".join(tail.splitlines()[-25:]))
        return True


# ---------------------------------------------------------------- build

def phase_build(jobs):
    with phase("build"):
        exports = (
            "set +e\n"
            f"cd {SRC_POSIX}\n"
            f"mkdir -p {LOGS_POSIX}\n"
            f"export CC=gcc CXX=g++ COMMIT={PINNED} BRANCH=master "
            f"BUILD_VERSION={BUILD_VERSION}\n"
            f"export PATH=$PATH:{node_dir_posix()}\n"
        )
        body = exports + (
            f"ninja -C {BUILD_DIR} -j{jobs} > "
            f"{LOGS_POSIX}/build.log 2>&1\n"
            "echo BUILD_RC=$?\n"
            f"tail -n 60 {LOGS_POSIX}/build.log "
            "| tr -d '\\r'\n"
        )
        text, rc = msys(write_step("build", body), timeout=14400)
        tail = log_tail("build", 120)
        REPORT["build"]["jobs"] = jobs
        ok = "BUILD_RC=0" in text
        if not ok:
            if ("internal compiler error" in tail or "Killed" in tail):
                log("[build] failure looks like OOM/ICE; retry with -j2")
                body = exports + (
                    f"ninja -C {BUILD_DIR} -j2 > "
                    f"{LOGS_POSIX}/build.log 2>&1\n"
                    "echo BUILD_RC=$?\n"
                    f"tail -n 60 {LOGS_POSIX}/build.log "
                    "| tr -d '\\r'\n"
                )
                text, rc = msys(write_step("build", body), timeout=14400)
                tail = log_tail("build", 120)
                ok = "BUILD_RC=0" in text
        if not ok:
            log("[build] FAILED; log tail:\n" + tail)
            return False
        log("[build] ok; log tail:\n" + "\n".join(tail.splitlines()[-40:]))
        exe = os.path.join(SRC_WIN, BUILD_DIR, "sunshine.exe")
        if os.path.exists(exe):
            size_mb = round(os.path.getsize(exe) / 2**20, 1)
            log(f"[build] sunshine.exe present ({size_mb} MB)")
            REPORT["build"]["sunshine_exe_mb"] = size_mb
            return True
        log("[build] FATAL: sunshine.exe missing after successful ninja")
        return False


# ---------------------------------------------------------------- verify

def phase_verify():
    with phase("verify"):
        exe = os.path.join(SRC_WIN, BUILD_DIR, "sunshine.exe")
        # sunshine.exe links zlib1.dll dynamically (windows.cmake ZLIB1);
        # packaged layout ships it next to the binary
        msys_zlib = os.path.join(MSYS2_ROOT, "ucrt64", "bin", "zlib1.dll")
        local_zlib = os.path.join(SRC_WIN, BUILD_DIR, "zlib1.dll")
        if os.path.exists(msys_zlib) and not os.path.exists(local_zlib):
            shutil.copyfile(msys_zlib, local_zlib)
            log("[verify] staged zlib1.dll next to sunshine.exe "
                "(dynamic ZLIB1 linkage, same as packaged layout)")
        text, rc = run_win([exe, "--version"], timeout=180, cwd=exe and
                            os.path.dirname(exe))
        REPORT["verify"]["version_output"] = text
        log(f"[verify] sunshine.exe --version (rc={rc}):\n{text}")
        ok = bool(re.search(r"Sunshine version", text or "", re.I))
        if not ok:
            # retry with the MSYS2 bin dir on PATH in case more runtime
            # DLLs are needed than the packaged layout expects
            env = dict(os.environ)
            env["PATH"] = (os.path.join(MSYS2_ROOT, "ucrt64", "bin")
                           + os.pathsep + env.get("PATH", ""))
            text2, rc2 = run_win([exe, "--version"], timeout=180,
                                 cwd=os.path.dirname(exe))
            log(f"[verify] retry with ucrt64/bin on PATH (rc={rc2}):\n"
                f"{text2}")
            ok = bool(re.search(r"Sunshine version", text2 or "", re.I))
            if ok:
                REPORT["verify"]["version_output"] = text2
        REPORT["verify"]["version_ok"] = ok
        REPORT["verify"]["version_line"] = next(
            (ln for ln in (REPORT["verify"]["version_output"] or
                           "").splitlines()
             if re.search(r"Sunshine version", ln, re.I)), "")
        log(f"[verify] version check: {'OK' if ok else 'NOT CONFIRMED'}")
        return ok


# ---------------------------------------------------------------- deploy

def phase_deploy():
    with phase("deploy"):
        try:
            with open(LOCAL_BUILD_INFO, "w", encoding="utf-8") as f:
                f.write(build_info_text())
            log(f"[deploy] wrote {LOCAL_BUILD_INFO}")
        except OSError as e:
            log(f"[deploy] WARNING: could not write BUILD-INFO.txt: {e}")
        REPORT["build"]["artifact_dir"] = os.path.join(SRC_WIN, BUILD_DIR)
        log(f"[deploy] artifact stays at {LOCAL_BUILD_INFO} (not "
            "committed to git, per instructions)")
        return True


def build_info_text():
    lines = [
        "Sunshine Windows x64 local build - artifact info",
        f"built:      {datetime.now().isoformat(timespec='seconds')}",
        "builder:    sunshine_build_win.py (local MSYS2 UCRT64, no remote "
        "hosts)",
        f"source:     {SRC_WIN} "
        "(upstream master 00a2994 / 2026-11-19, shallow clone + submodules)",
        f"commit:     {PINNED}",
        f"version:    {BUILD_VERSION} (env BUILD_VERSION + COMMIT, same "
        "as official CI)",
        f"ffmpeg:     LizardByte/build-deps tag {FFMPEG_TAG}, "
        f"{FFMPEG_TAR_NAME} pre-staged into {BUILD_DIR}/_deps/",
        "",
        "configure:",
        f"  CC=gcc CXX=g++ COMMIT={PINNED} BRANCH=master "
        f"BUILD_VERSION={BUILD_VERSION}",
        f"  {' '.join(CMAKE_ARGS)}",
        f"build:      ninja -C {BUILD_DIR} -j{REPORT['build'].get('jobs',
                                                            '?')}",
        "",
        "verify:",
        (REPORT["verify"].get("version_output") or "").rstrip(),
        "",
        "note: sunshine.exe links zlib1.dll dynamically; a copy sits next "
        "to the exe (same as the packaged layout).",
    ]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- report

def write_report(ok):
    total = round(sum(TIMES.values()), 1)
    REPORT["total_time_s"] = total
    REPORT["final_status"] = "success" if ok else "failed"
    with open(LOCAL_REPORT, "w", encoding="utf-8") as f:
        json.dump(REPORT, f, indent=2, ensure_ascii=False)
    log("\n=== TIMING SUMMARY ===")
    for k, v in TIMES.items():
        log(f"  {k:<12} {v:>8.1f}s")
    log(f"  {'TOTAL':<12} {total:>8.1f}s")
    log(f"=== report json -> {LOCAL_REPORT} "
        f"(status: {REPORT['final_status']})")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", default="all",
                    choices=["all", "probe", "msys2", "update", "deps",
                             "ffmpeg", "sdk", "configure", "build",
                             "verify", "deploy"])
    ap.add_argument("--skip-msys2-install", action="store_true")
    ap.add_argument("--jobs", type=int, default=8)
    args = ap.parse_args()

    ok = True
    step = args.step
    try:
        if step in ("all", "probe"):
            ok = phase_probe()
            if not ok:
                raise RuntimeError("probe failed")
        if step == "probe":
            write_report(True)
            return 0
        if step in ("all", "msys2"):
            ok = phase_msys2(skip_install=args.skip_msys2_install)
            if not ok:
                raise RuntimeError("msys2 install failed")
        if step in ("all", "update"):
            ok = phase_update()
            if not ok:
                raise RuntimeError("pacman update failed")
        if step in ("all", "deps"):
            ok = phase_deps()
            if not ok:
                raise RuntimeError("dependency installation failed")
        if step in ("all", "ffmpeg"):
            ok = phase_ffmpeg()
            if not ok:
                raise RuntimeError("ffmpeg preseed failed")
        if step in ("all", "sdk"):
            ok = phase_sdk()
            if not ok:
                raise RuntimeError("dotnet sdk setup failed")
        if step in ("all", "configure"):
            ok = phase_configure()
            if not ok:
                raise RuntimeError("cmake configure failed")
        if step in ("all", "build"):
            ok = phase_build(args.jobs)
            if not ok:
                raise RuntimeError("ninja build failed")
        if step in ("all", "verify"):
            ok = phase_verify()
            if not ok:
                raise RuntimeError("version verification failed")
        if step in ("all", "deploy"):
            ok = phase_deploy()
            if not ok:
                raise RuntimeError("deploy failed")
    except Exception as e:  # noqa: BLE001
        import traceback
        log(f"\n!!! ABORTED: {e}")
        log(traceback.format_exc()[-1500:])
        ok = False
    finally:
        write_report(ok)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
