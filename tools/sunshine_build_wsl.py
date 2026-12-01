#!/usr/bin/env python3
"""Build LizardByte Sunshine (upstream master 00a2994, 2026-11-19) from source
in the LOCAL WSL2 Ubuntu 26.04 VM -- no SSH, no remote servers.

Localizes an earlier paramiko-driven cloud build to this machine's WSL2:

  - every command runs through `wsl.exe -d Ubuntu -u root -e bash -c`
    (this WSL's default user is root, so apt/dpkg need no sudo)
  - source comes from the local tarball
    <repo>/internal/vendor/sunshine-src-00a2994.tar.gz
    (upstream shallow clone + submodules, .git stripped; override with
    POCA_SUNSHINE_SRC_TAR when the archive lives elsewhere)
  - prebuilt FFmpeg comes from <repo>/internal/vendor/Linux-x86_64-ffmpeg.tar.gz
    (override with POCA_FFMPEG_TAR), preseeded into build/_deps/ffmpeg-latest
    so cmake never downloads it
    (the extracted tree has no .git, so cmake/dependencies/ffmpeg.cmake
    deterministically takes the "latest build-deps release" path)
  - version is injected exactly like official CI (cmake/prep/build_version.cmake):
    env COMMIT=00a29943a3a38b4c8f0e6c35806d12111b142cd0 BRANCH=master
        BUILD_VERSION=2026.1119.1   -> PROJECT_VERSION / GITHUB_COMMIT
  - the apt dependency list mirrors scripts/linux_build.sh add_ubuntu_deps()
    for Ubuntu 26.04, plus the nlohmann-json3-dev deviation that lets cmake
    find nlohmann_json 3.11 in the system instead of FetchContent from GitHub

Usage:
  python sunshine_build_wsl.py [--step all|probe|unpack|ffmpeg|deps|configure|build|verify|deploy]
                               [--jobs N] [--force-unpack]

Artifacts: <repo>/host/Sunshine/build-wsl/sunshine (+ BUILD-INFO.txt)
Report:    <repo>/tools/sunshine_build_wsl_report.json
Full logs: WSL /root/pocabuild/logs/<step>.log
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime

# ---------------------------------------------------------------- constants
DISTRO = "Ubuntu"
WSL_USER = "root"  # this WSL's default user is root; no sudo needed

REPO_WIN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VENDOR_WIN = os.path.join(REPO_WIN, "internal", "vendor")


def wsl_path(path):
    """Map a Windows path to its /mnt/<drive>/... form inside WSL."""
    text = str(path).replace("\\", "/")
    if re.match(r"^[A-Za-z]:/", text):
        return "/mnt/" + text[0].lower() + text[2:]
    return text


WIN_TOOLS = os.path.join(REPO_WIN, "tools")
LOCAL_REPORT = os.path.join(WIN_TOOLS, "sunshine_build_wsl_report.json")
LOCAL_BUILD_INFO = os.path.join(
    REPO_WIN, "host", "Sunshine", "build-wsl", "BUILD-INFO.txt")

# Pinned source / prebuilt-FFmpeg archives are not part of the public tree;
# pass their paths through the POCA_* environment variables when they live
# somewhere else.
SRC_TAR_WIN = os.environ.get(
    "POCA_SUNSHINE_SRC_TAR",
    os.path.join(VENDOR_WIN, "sunshine-src-00a2994.tar.gz"))
FFMPEG_TAR_WIN = os.environ.get(
    "POCA_FFMPEG_TAR",
    os.path.join(VENDOR_WIN, "Linux-x86_64-ffmpeg.tar.gz"))
SRC_TAR_WSL = wsl_path(SRC_TAR_WIN)
FFMPEG_TAR_WSL = wsl_path(FFMPEG_TAR_WIN)
DEPLOY_DIR_WSL = wsl_path(
    os.path.join(REPO_WIN, "host", "Sunshine", "build-wsl"))

WORK = "/root/pocabuild"
SRC = f"{WORK}/Sunshine"
LOG_DIR = f"{WORK}/logs"

PINNED = "00a29943a3a38b4c8f0e6c35806d12111b142cd0"  # upstream master 2026-11-19
BUILD_VERSION = "2026.1119.1"

CMAKE_MIN = (4, 0, 0)          # scripts/linux_build.sh requirement
CMAKE_INSTALL_VER = "4.3.0"    # what the official script installs when too old
DOXY_MIN = (1, 10, 0)          # doxygen version range for BUILD_DOCS
DOXY_MAX = (1, 12, 0)
NODE_MIN = (22, 12, 0)         # vite 8 needs node >= 22.12 (or 20.19+)

# Mirrors scripts/linux_build.sh add_debian_based_deps() + add_ubuntu_deps()
# for Ubuntu 26.04, with deviations required by THIS WSL box (documented
# in the build report):
#   - no "npm": NodeSource nodejs/npm (node 22.23.3, npm 10.9.9) is already
#     installed via deb.nodesource.com; the Ubuntu "npm" package demands
#     Ubuntu's older nodejs 22.22.1 and apt cannot reconcile the two.
#     The web-ui (vite 8) only needs node >= 22.12, already satisfied.
#   - no "systemd"/"udev": preinstalled in this WSL (explicit requests hit
#     a resolute-security vs resolute-updates version-pin conflict);
#     libsystemd-dev/libudev-dev pull the matching runtime upgrades fine.
#   - no "software-properties-common": universe is already enabled
#     (qt6-base-dev resolves from universe), and its python3-software-properties
#     pin conflicts with the installed version.
APT_PACKAGES = [
    "appstream", "bison", "build-essential", "cmake", "desktop-file-utils",
    "doxygen", "file", "flex", "gcc-14", "g++-14", "git", "glslang-tools",
    "graphviz", "imagemagick", "libcap-dev", "libcurl4-openssl-dev",
    "libdrm-dev", "libevdev-dev", "libgbm-dev", "libminiupnpc-dev",
    "libnuma-dev", "libopus-dev", "libpipewire-0.3-dev", "libpulse-dev",
    "libssl-dev", "libsystemd-dev", "libudev-dev", "libwayland-dev",
    "libx11-dev", "libxcb-shm0-dev", "libxcb-xfixes0-dev", "libxcb1-dev",
    "libxfixes-dev", "libxrandr-dev", "libxtst-dev", "libvulkan-dev",
    "ninja-build", "python3-jinja2", "qt6-base-dev",
    "xvfb", "wget", "appstream-util", "qt6-svg-dev", "libva-dev",
    # deviation from the official list: lets cmake find nlohmann_json 3.11 in
    # the system instead of a FetchContent download from github at configure
    "nlohmann-json3-dev",
    # ubuntu >= 24.04
    "systemd-dev",
    # ubuntu >= 26.04: system Boost static libraries instead of FetchContent
    "libboost-filesystem-dev", "libboost-locale-dev",
    "libboost-log-dev", "libboost-program-options-dev", "libicu-dev",
]

CMAKE_ARGS = [
    "cmake -B build -G Ninja -S .",
    "-DBUILD_WERROR=ON",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_INSTALL_PREFIX=/usr",
    "-DSUNSHINE_ASSETS_DIR=share/sunshine",
    "-DSUNSHINE_EXECUTABLE_PATH=/usr/bin/sunshine",
    "-DSUNSHINE_ENABLE_DRM=ON",
    "-DSUNSHINE_ENABLE_KWIN=ON",
    "-DSUNSHINE_ENABLE_PORTAL=ON",
    "-DSUNSHINE_ENABLE_WAYLAND=ON",
    "-DSUNSHINE_ENABLE_X11=ON",
    "-DSUNSHINE_ENABLE_CUDA=OFF",       # no NVIDIA GPU in this build context
    "-DSUNSHINE_PUBLISHER_NAME=PocaRemote",
    "-DSUNSHINE_PUBLISHER_WEBSITE=https://github.com/PocaRemote",
    "-DSUNSHINE_PUBLISHER_ISSUE_URL=https://github.com/PocaRemote/issues",
]

TIMES = {}
REPORT = {
    "pinned_commit": PINNED,
    "build_version": BUILD_VERSION,
    "env": {},
    "deps": {},
    "build": {},
    "verify": {},
    "deploy": {},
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


def wsl(cmd, timeout=180, quiet=False, max_print=6000):
    """Run cmd inside WSL via wsl.exe; returns (text, rc)."""
    argv = ["wsl", "-d", DISTRO, "-u", WSL_USER, "-e", "bash", "-c", cmd]
    try:
        proc = subprocess.run(argv, capture_output=True, text=True,
                             encoding="utf-8", errors="replace", timeout=timeout)
        out = proc.stdout or ""
        err = proc.stderr or ""
        rc = proc.returncode
    except subprocess.TimeoutExpired:
        if not quiet:
            log(f"$ {cmd[:120]}\n[TIMEOUT after {timeout}s]")
        return f"[timeout after {timeout}s]", -1
    text = out
    if err.strip() and err.strip() != out.strip():
        text = out + "\n[stderr] " + err
    if not quiet:
        shown = "\n".join(text.splitlines())
        if len(shown) > max_print:
            shown = shown[:max_print] + f"\n... [{len(text)} chars total]"
        log(f"$ {cmd[:160]}\n{shown}\n[rc={rc}]")
    return text, rc


def wsl_out(cmd, timeout=180):
    text, _rc = wsl(cmd, timeout=timeout, quiet=True)
    return text


def run_step(label, cmd, timeout, tail_lines=80):
    """Run a long command inside WSL, full log -> LOG_DIR/<label>.log,
    rc -> WORK/<label>.rc; print only the log tail. Returns (rc, full_tail)."""
    logf = f"{LOG_DIR}/{label}.log"
    rcf = f"{WORK}/{label}.rc"
    full = (f'mkdir -p "{LOG_DIR}" && {cmd} > "{logf}" 2>&1 ; '
            f'echo $? > "{rcf}"')
    log(f"[step:{label}] running (timeout {timeout}s, log {logf})")
    wsl(full, timeout=timeout, quiet=True)
    rc_text = wsl_out(f'cat "{rcf}" 2>/dev/null', timeout=30).strip()
    rc = int(rc_text) if rc_text.lstrip("-").isdigit() else -1
    tail = wsl_out(f'tail -n {tail_lines} "{logf}"', timeout=60)
    log(f"[step:{label}] finished rc={rc}; log tail:\n{tail}")
    return rc, tail


def ver_tuple(s):
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", s or "")
    if not m:
        return None
    return tuple(int(x) for x in m.groups() if x is not None)


# ---------------------------------------------------------------- probe

def phase_probe():
    with phase("probe"):
        osr = wsl_out("cat /etc/os-release | head -4")
        REPORT["env"]["os_release"] = osr.strip()
        log(f"[probe]\n{osr.strip()}")
        REPORT["env"]["arch"] = wsl_out("uname -m").strip()
        REPORT["env"]["nproc"] = wsl_out("nproc").strip()
        REPORT["env"]["mem_mb"] = wsl_out(
            "awk '/MemTotal/ {print $2}' /proc/meminfo").strip()
        REPORT["env"]["disk"] = wsl_out("df -h / | tail -1").strip()
        log(f"[probe] arch={REPORT['env']['arch']} nproc={REPORT['env']['nproc']} "
            f"mem_kb={REPORT['env']['mem_mb']}")
        log(f"[probe] disk: {REPORT['env']['disk']}")
        for tool in ("gcc", "g++", "cmake", "ninja", "node", "npm",
                     "doxygen", "git", "apt-get"):
            v = wsl_out(f"{tool} --version 2>/dev/null | head -1").strip()
            REPORT["env"][f"{tool}_version"] = v
            log(f"[probe] {tool}: {v or '(not installed)'}")
        for asset in (SRC_TAR_WSL, FFMPEG_TAR_WSL):
            st = wsl_out(f'stat -c "%s %n" "{asset}" 2>/dev/null').strip()
            log(f"[probe] asset: {st or 'MISSING ' + asset}")
        return True


# ---------------------------------------------------------------- unpack

def phase_unpack(force=False):
    with phase("unpack"):
        exists = wsl_out(f'test -f "{SRC}/CMakeLists.txt" && echo yes').strip()
        if exists == "yes" and not force:
            log(f"[unpack] {SRC} already present; skipping "
                "(use --force-unpack to redo)")
            REPORT["build"]["source_mode"] = "reused"
            return True
        log(f"[unpack] verifying source tarball integrity (gzip -t) ...")
        rc, _ = run_step("tar-verify",
                         f'gzip -t "{SRC_TAR_WSL}" && echo TAR_OK',
                         timeout=600, tail_lines=3)
        if rc != 0:
            log("[unpack] FATAL: source tarball failed gzip integrity")
            return False
        log("[unpack] extracting source tarball (681M) ...")
        rc, _ = run_step(
            "unpack",
            f'rm -rf "{SRC}" && tar -xzf "{SRC_TAR_WSL}" -C "{WORK}" && '
            f'test -f "{SRC}/CMakeLists.txt" && echo UNPACK_OK',
            timeout=2400, tail_lines=3)
        if rc != 0:
            return False
        n = wsl_out(f'find "{SRC}" -type f | wc -l').strip()
        du = wsl_out(f'du -sh "{SRC}"').strip()
        REPORT["build"]["source_mode"] = "tar-extract"
        REPORT["build"]["source_files"] = n
        REPORT["build"]["source_size"] = du
        log(f"[unpack] {du}, {n} files -> {SRC}")
        return True


# ---------------------------------------------------------------- ffmpeg

def phase_ffmpeg():
    with phase("ffmpeg"):
        # the extracted tree has no .git metadata, so cmake/dependencies/
        # ffmpeg.cmake takes the "latest build-deps release" path and looks
        # for build/_deps/ffmpeg-latest/Linux-x86_64-ffmpeg.tar.gz
        dest_dir = f"{SRC}/build/_deps/ffmpeg-latest"
        dest = f"{dest_dir}/Linux-x86_64-ffmpeg.tar.gz"
        rc, _ = run_step(
            "ffmpeg-preseed",
            f'mkdir -p "{dest_dir}" && cp -f "{FFMPEG_TAR_WSL}" "{dest}" && '
            f'gzip -t "{dest}" && '
            f's1=$(stat -c %s "{FFMPEG_TAR_WSL}") && '
            f's2=$(stat -c %s "{dest}") && [ "$s1" = "$s2" ] && echo FFMPEG_OK',
            timeout=900, tail_lines=3)
        if rc != 0:
            log("[ffmpeg] FATAL: ffmpeg preseed failed")
            return False
        REPORT["build"]["ffmpeg_preseed"] = dest
        log(f"[ffmpeg] preseeded {dest}")
        return True


# ---------------------------------------------------------------- deps

def phase_deps():
    with phase("deps"):
        pkgs = list(APT_PACKAGES)

        rc, _ = run_step("apt-update", "apt-get update -y", timeout=1200)
        if rc != 0:
            return False

        install = ("DEBIAN_FRONTEND=noninteractive apt-get install -y "
                   + " ".join(pkgs))
        rc, tail = run_step("apt-install", install, timeout=3600)
        if rc != 0:
            # one corrective retry: drop packages apt cannot locate
            missing = re.findall(
                r"E: Unable to locate package '([^']+)'", tail)
            if missing:
                log(f"[deps] missing packages, retrying without: {missing}")
                REPORT["deps"]["dropped_packages"] = missing
                pkgs = [p for p in pkgs if p not in missing]
                rc, tail = run_step(
                    "apt-install2",
                    "DEBIAN_FRONTEND=noninteractive apt-get install -y "
                    + " ".join(pkgs), timeout=3600)
        if rc != 0:
            return False
        REPORT["deps"]["apt_packages"] = pkgs

        # cmake >= 4.0.0 (official script installs 4.3.0 when repo cmake is old)
        cv = ver_tuple(wsl_out("cmake --version 2>/dev/null | head -1") or "")
        REPORT["deps"]["cmake"] = str(cv)
        if not cv or cv < CMAKE_MIN:
            url = (f"https://github.com/Kitware/CMake/releases/download/"
                   f"v{CMAKE_INSTALL_VER}/cmake-{CMAKE_INSTALL_VER}"
                   f"-linux-x86_64.sh")
            log(f"[deps] cmake {cv} < {CMAKE_MIN}; installing "
                f"{CMAKE_INSTALL_VER} from {url}")
            rc, _ = run_step(
                "cmake-install",
                f'wget -q -O /tmp/cmake.sh "{url}" && '
                f'sh /tmp/cmake.sh --skip-license --prefix=/usr/local && '
                f'cmake --version | head -1',
                timeout=1200)
            if rc != 0:
                return False
        REPORT["deps"]["cmake"] = wsl_out(
            "cmake --version | head -1").strip()

        # doxygen range check -> BUILD_DOCS decision (official behavior)
        dv = ver_tuple(wsl_out("doxygen --version 2>/dev/null") or "")
        docs_on = bool(dv and DOXY_MIN <= dv < DOXY_MAX)
        REPORT["deps"]["doxygen"] = str(dv)
        REPORT["deps"]["build_docs"] = docs_on
        log(f"[deps] doxygen={dv} -> BUILD_DOCS={'ON' if docs_on else 'OFF'}")

        # node for the web-ui (vite 8 needs >= 22.12)
        nv = ver_tuple(wsl_out("node --version 2>/dev/null") or "")
        REPORT["deps"]["node"] = wsl_out("node --version 2>/dev/null").strip()
        REPORT["deps"]["npm"] = wsl_out("npm --version 2>/dev/null").strip()
        if not nv or nv < NODE_MIN:
            log(f"[deps] FATAL: node {REPORT['deps']['node']} missing/old; "
                f"vite 8 needs >= {NODE_MIN}")
            return False
        log(f"[deps] node={REPORT['deps']['node']} "
            f"npm={REPORT['deps']['npm']}")
        return True


# ---------------------------------------------------------------- configure

def phase_configure():
    with phase("configure"):
        docs = "ON" if REPORT["deps"].get("build_docs") else "OFF"
        args = CMAKE_ARGS + [f"-DBUILD_DOCS={docs}"]
        cmd_str = " ".join(args)
        REPORT["build"]["configure_cmd"] = cmd_str
        env_exports = (f"export CC=gcc-14 CXX=g++-14 "
                       f"COMMIT={PINNED} BRANCH=master "
                       f"BUILD_VERSION={BUILD_VERSION} && ")
        full = f'cd "{SRC}" && {env_exports}{cmd_str}'
        rc, tail = run_step("configure", full, timeout=2700)
        if rc != 0:
            log("[configure] FAILED; last 80 lines:\n" + tail)
            return False
        log("[configure] ok; summary tail:\n"
            + "\n".join(tail.splitlines()[-25:]))
        return True


# ---------------------------------------------------------------- build

def phase_build(jobs):
    with phase("build"):
        full = f'cd "{SRC}" && ninja -C build -j{jobs}'
        REPORT["build"]["jobs"] = jobs
        rc, tail = run_step("build", full, timeout=9000)
        if rc != 0:
            joined = "\n".join(tail.splitlines()[-120:])
            if ("Killed" in tail or "bad_alloc" in tail
                    or "internal compiler error" in tail):
                log("[build] failure looks like OOM/ICE; retry with -j2 ...")
                rc, tail = run_step("build-retry",
                                    full.replace(f"-j{jobs}", "-j2"),
                                    timeout=9000)
            if rc != 0:
                log("[build] FAILED; last 120 lines:\n"
                    + "\n".join(tail.splitlines()[-120:]))
                return False
        arts = wsl_out(
            f'ls -lh "{SRC}/build/sunshine" '
            f'"{SRC}/build/tests/test_sunshine" '
            f'"{SRC}/build/assets/web/index.html" 2>/dev/null')
        log(f"[build] artifacts:\n{arts}")
        REPORT["build"]["artifacts"] = arts.strip()
        return True


# ---------------------------------------------------------------- verify

def phase_verify():
    with phase("verify"):
        # `--version` aborts inside config::parse when apply_config cannot
        # copy SUNSHINE_ASSETS_DIR/apps.json (we never ran `install`; the
        # official DEB package puts the same file there). Seed the one file
        # from the build tree so the version path behaves like an installed
        # package. This mirrors cmake's install rules, it adds nothing new.
        seed_out, rc_seed = wsl(
            f'mkdir -p /usr/share/sunshine && '
            f'cp -f "{SRC}/build/assets/apps.json" /usr/share/sunshine/apps.json && '
            f'echo SEED_OK', timeout=60, quiet=True)
        if rc_seed != 0:
            log(f"[verify] WARNING: asset seeding failed:\n{seed_out}")

        ver_out, _ = wsl(
            f'cd "{SRC}" && timeout 60 ./build/sunshine --version 2>&1 ; '
            f'echo EXIT=$?', timeout=120)
        REPORT["verify"]["version_output"] = ver_out
        log(f"[verify] --version:\n{ver_out}")

        misc = wsl_out(
            f'cd "{SRC}" && file build/sunshine && ls -lh build/sunshine && '
            f'du -sh build', timeout=120)
        log(f"[verify] binary info:\n{misc}")
        REPORT["verify"]["binary"] = misc.strip()

        ldd_out = wsl_out(f'cd "{SRC}" && ldd build/sunshine', timeout=120)
        REPORT["verify"]["ldd"] = ldd_out
        nonsystem = classify_ldd(ldd_out)
        REPORT["verify"]["ldd_nonsystem"] = nonsystem
        log("[verify] non-system libraries (must ship with the binary):\n"
            + ("\n".join(f"  {n}" for n in nonsystem) if nonsystem
               else "  (none - all dependencies are Ubuntu system libs)"))

        # main.cpp logs "Sunshine version: <PROJECT_VERSION> commit: <sha>"
        # once the config applies cleanly
        ok = bool(re.search(r"Sunshine version", ver_out or "", re.I))
        REPORT["verify"]["version_ok"] = ok
        REPORT["verify"]["version_line"] = next(
            (ln for ln in (ver_out or "").splitlines()
             if re.search(r"Sunshine version", ln, re.I)), "")
        log(f"[verify] version check: {'OK' if ok else 'NOT CONFIRMED'}")
        return ok


def classify_ldd(ldd_text):
    """Return ldd entries whose resolved path is NOT a standard system lib."""
    nonsystem = []
    for line in (ldd_text or "").splitlines():
        m = re.match(r"\s*(\S+) => (\S+)", line)
        if not m:
            continue
        lib, path = m.group(1), m.group(2)
        if path == "not found":
            nonsystem.append(f"{lib} => NOT FOUND")
            continue
        if (path.startswith("/usr/lib") or path.startswith("/lib")
                or path.startswith("/lib64")
                or re.match(r"ld-linux|linux-vdso", lib)):
            continue
        nonsystem.append(f"{lib} => {path}")
    return nonsystem


# ---------------------------------------------------------------- deploy

def phase_deploy():
    with phase("deploy"):
        rc, _ = run_step(
            "deploy",
            f'mkdir -p "{DEPLOY_DIR_WSL}" && '
            f'cp -f "{SRC}/build/sunshine" "{DEPLOY_DIR_WSL}/sunshine" && '
            f'ls -lh "{DEPLOY_DIR_WSL}/sunshine" && echo DEPLOY_OK',
            timeout=900, tail_lines=5)
        if rc != 0:
            return False
        # ship any non-system shared libraries alongside the binary
        nonsystem = REPORT["verify"].get("ldd_nonsystem") or []
        copied_libs = []
        for entry in nonsystem:
            path = entry.split(" => ")[-1]
            if path.startswith("/"):
                rc2, _ = run_step(
                    "deploy-libs",
                    f'mkdir -p "{DEPLOY_DIR_WSL}/lib" && '
                    f'cp -f "{path}" "{DEPLOY_DIR_WSL}/lib/" && echo LIB_OK',
                    timeout=300, tail_lines=3)
                if rc2 == 0:
                    copied_libs.append(os.path.basename(path))
        REPORT["deploy"]["copied_libs"] = copied_libs
        listing = wsl_out(f'ls -lh "{DEPLOY_DIR_WSL}"', timeout=60)
        log(f"[deploy] {DEPLOY_DIR_WSL}:\n{listing}")
        REPORT["deploy"]["dir"] = DEPLOY_DIR_WSL
        REPORT["deploy"]["listing"] = listing.strip()

        # BUILD-INFO.txt next to the artifact (written on the Windows side)
        try:
            os.makedirs(os.path.dirname(LOCAL_BUILD_INFO), exist_ok=True)
            with open(LOCAL_BUILD_INFO, "w", encoding="utf-8") as f:
                f.write(build_info_text())
            log(f"[deploy] wrote {LOCAL_BUILD_INFO}")
        except OSError as e:
            log(f"[deploy] WARNING: could not write BUILD-INFO.txt: {e}")
        return True


def build_info_text():
    lines = [
        "Sunshine WSL2 local build - artifact info",
        f"built:      {datetime.now().isoformat(timespec='seconds')}",
        "builder:    sunshine_build_wsl.py (local WSL2 Ubuntu 26.04, "
        "no remote hosts)",
        f"source:     sunshine-src-00a2994.tar.gz "
        "(upstream master 00a2994 / 2026-11-19, shallow clone + submodules)",
        f"commit:     {PINNED}",
        f"version:    {BUILD_VERSION} "
        "(env BUILD_VERSION + COMMIT, same as official CI)",
        "",
        "configure:",
        f"  CC=gcc-14 CXX=g++-14 COMMIT={PINNED} BRANCH=master "
        f"BUILD_VERSION={BUILD_VERSION}",
        f"  {REPORT['build'].get('configure_cmd', '')}",
        f"build:      ninja -C build -j{REPORT['build'].get('jobs', '?')}",
        "",
        "verify:",
        (REPORT["verify"].get("version_output") or "").rstrip(),
        "",
        "ldd non-system libraries (ship with the binary):",
    ]
    nonsystem = REPORT["verify"].get("ldd_nonsystem") or []
    lines += [f"  {n}" for n in nonsystem] or ["  (none)"]
    lines += ["", "full ldd:", (REPORT["verify"].get("ldd") or "").rstrip()]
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
    # ninja/vite logs contain characters like U+2713 that the Windows console
    # GBK codepage cannot encode; force UTF-8 on our own stdio
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001 - older stdout types may not reconfigure
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--step", default="all",
                    choices=["all", "probe", "unpack", "ffmpeg", "deps",
                             "configure", "build", "verify", "deploy"])
    ap.add_argument("--force-unpack", action="store_true",
                    help="redo source extraction even if the tree exists")
    ap.add_argument("--jobs", type=int, default=8,
                    help="ninja parallel jobs (default 8)")
    args = ap.parse_args()

    ok = True
    step = args.step
    try:
        if step in ("all", "probe"):
            phase_probe()
        if step == "probe":
            write_report(True)
            return 0
        if step in ("all", "unpack"):
            ok = phase_unpack(force=args.force_unpack)
            if not ok:
                raise RuntimeError("source unpack failed")
        if step in ("all", "ffmpeg"):
            ok = phase_ffmpeg()
            if not ok:
                raise RuntimeError("ffmpeg preseed failed")
        if step in ("all", "deps"):
            ok = phase_deps()
            if not ok:
                raise RuntimeError("dependency installation failed")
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
                raise RuntimeError("deploy to build-wsl failed")
    except Exception as e:  # noqa: BLE001 - report any failure honestly
        import traceback
        log(f"\n!!! ABORTED: {e}")
        log(traceback.format_exc()[-1500:])
        ok = False
    finally:
        write_report(ok)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
