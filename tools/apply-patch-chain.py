#!/usr/bin/env python3
"""Replay one upstream patch chain from ``tools/upstream-pins.json``.

This is the machine-readable twin of ``tools/verify-patch-chain.ps1`` and the
helper both CI and humans use to rebuild an upstream-derived component:

    git init Sunshine && cd Sunshine \\
      && git remote add origin https://github.com/LizardByte/Sunshine.git \\
      && git fetch --depth 1 origin 00a29943a3a38b4c8f0e6c35806d12111b142cd0 \\
      && git checkout FETCH_HEAD
    python tools/apply-patch-chain.py --chain sunshine --repo ../Sunshine

The Android chain additionally needs moonlight-common-c at the common baseline
inside the app's JNI directory; fetch that commit and apply the ``common`` chain
there (see ``--chain android --submodule``).

Exit codes: 0 all patches applied, 1 a patch failed, 2 usage/环境错误。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认是 cp1252，中文进度行会直接抛 UnicodeEncodeError。
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parents[1]
PINS = ROOT / "tools" / "upstream-pins.json"

TEXT_EXT = {
    ".c", ".h", ".cpp", ".hpp", ".cc", ".cmake", ".txt", ".md", ".sh", ".ps1", ".py",
    ".json", ".yml", ".yaml", ".xml", ".gradle", ".properties", ".java", ".kt", ".in",
    ".conf", ".toml", ".cfg", ".gitignore", ".gitmodules", ".proto", ".rc", ".manifest",
}


def normalize_lf(repo: Path) -> int:
    """Rewrite CRLF worktrees to LF so baseline patches apply on Windows checkouts.

    ``tools/verify-patch-chain.ps1`` does the same before replaying; a plain
    ``git clone`` on Windows with ``core.autocrlf=true`` would otherwise fail on
    the first patch with 'patch does not apply'.
    """
    changed = 0
    for path in repo.rglob("*"):
        if not path.is_file() or ".git" in path.parts:
            continue
        if path.suffix.lower() not in TEXT_EXT and path.name not in {".gitignore", ".gitmodules"}:
            continue
        data = path.read_bytes()
        if b"\r\n" in data:
            path.write_bytes(data.replace(b"\r\n", b"\n"))
            changed += 1
    return changed


def git(repo: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        ["git", "-C", str(repo), *args],
        text=True,
        capture_output=True,
    )
    if check and result.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} 失败：{result.stderr.strip() or result.stdout.strip()}")
    return result


def patch_path(prefix: str) -> Path:
    matches = sorted((ROOT / "poca-patches").glob(f"{prefix}-*.patch"))
    if len(matches) != 1:
        raise SystemExit(f"补丁 {prefix} 匹配到 {len(matches)} 个文件（应为 1 个）")
    return matches[0]


def apply_chain(chain: str, repo: Path, check_only: bool = False) -> int:
    pins = json.loads(PINS.read_text(encoding="utf-8"))
    if chain not in pins:
        raise SystemExit(f"未知链：{chain}（可选 {', '.join(pins)}）")
    spec = pins[chain]
    if not (repo / ".git").exists():
        raise SystemExit(f"{repo} 不是 git 仓库；先按 upstream-pins.json 里的 repo/commit 检出")
    head = git(repo, "rev-parse", "HEAD").stdout.strip()
    if head != spec["commit"]:
        print(f"  注意：HEAD={head[:12]}，基线应为 {spec['commit'][:12]}")
    if not check_only:
        fixed = normalize_lf(repo)
        if fixed:
            print(f"  已把 {fixed} 个文本文件转换为 LF（Windows 检出保护）")

    failed = 0
    for prefix in spec["patches"]:
        patch = patch_path(prefix)
        args = ["-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", "-p1", "--binary", str(patch)]
        if check_only:
            result = git(repo, *args[:3], "--check", *args[3:], check=False)
        else:
            result = git(repo, *args, check=False)
        status = "ok  " if result.returncode == 0 else "FAIL"
        print(f"  {status}  {patch.name}")
        if result.returncode != 0:
            failed += 1
            print(f"        {result.stderr.strip() or result.stdout.strip()}", file=sys.stderr)
            break

    if failed:
        print(f"{chain}: 在 {patch.name} 处失败（链共 {len(spec['patches'])} 个补丁）", file=sys.stderr)
        return 1
    print(f"{chain}: {len(spec['patches'])}/{len(spec['patches'])} 补丁已应用（{'仅检查' if check_only else '已写入'}）")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--chain", required=True, help="sunshine / common / android")
    parser.add_argument("--repo", required=True, type=Path, help="已检出上游基线的仓库目录")
    parser.add_argument("--check", action="store_true", help="只做 git apply --check，不落盘")
    args = parser.parse_args()
    return apply_chain(args.chain, args.repo.resolve(), args.check)


if __name__ == "__main__":
    raise SystemExit(main())
