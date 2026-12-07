#!/usr/bin/env python3
"""检查项目 Markdown 的相对链接、图片与锚点。

用法（仓库根目录）：
    python tools/check-docs.py

只检查仓库自己的文档（git 跟踪 + 未忽略的新文件），跳过 tools/jadx 等 vendored 目录。
HTTP(S)、mailto 与 `<...>` 包裹的 URL 不检查。
退出码 0 = 没有断链；1 = 有断链。
"""
import os
import re
import subprocess
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LINK = re.compile(r"(?<!!)\[([^\]]*)\]\((<[^>]*>|[^)\s]+)\)")
IMAGE = re.compile(r"!\[([^\]]*)\]\((<[^>]*>|[^)\s]+)\)")
HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
SKIP_PREFIXES = ("internal/",)
SKIP_DIRS = {"node_modules", ".git", ".work", "analysis"}


def git_md(args):
    # core.quotepath=false keeps non-ASCII filenames (e.g. untracked Chinese design
    # docs) as UTF-8 instead of C-style escaped octal, which would not resolve on
    # disk. This only changes path rendering, not which files git reports.
    out = subprocess.run(
        ["git", "-c", "core.quotepath=false"] + args,
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if out.returncode != 0:
        sys.exit("git 不可用：" + out.stderr.strip())
    return [p.strip().replace("\\", "/") for p in out.stdout.splitlines() if p.strip()]


def md_files():
    files = git_md(["ls-files", "*.md"]) + git_md(["ls-files", "--others", "--exclude-standard", "*.md"])
    keep = []
    for f in sorted(set(files)):
        if f.startswith(SKIP_PREFIXES):
            continue
        if any(part in SKIP_DIRS for part in f.split("/")[:-1]):
            continue
        keep.append(f)
    return keep


def slug(text):
    """GitHub 风格的标题锚点：小写、去掉标点、空格转连字符。"""
    text = re.sub(r"`([^`]*)`", r"\1", text.strip())
    text = re.sub(r"\*\*([^*]*)\*\*", r"\1", text)
    text = re.sub(r"\*([^*]*)\*", r"\1", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = text.lower()
    text = re.sub(r"[^\w\u4e00-\u9fff\- ]", "", text)
    return text.replace(" ", "-")


def headings(path):
    found = []
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            match = HEADING.match(line)
            if match:
                found.append(slug(match.group(2)))
    return found


def main():
    problems = []
    anchor_problems = []
    files = md_files()
    for rel in files:
        path = os.path.join(ROOT, rel)
        if not os.path.exists(path):
            problems.append((rel, "-", "文件不在工作树"))
            continue
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
        cache = {}
        for pattern, kind in ((IMAGE, "图片"), (LINK, "链接")):
            for match in pattern.finditer(text):
                target = match.group(2)
                if target.startswith("<"):
                    continue
                if target.startswith(("http:", "https:", "mailto:")):
                    continue
                if target.startswith("#"):
                    anchors = cache.get(path) or headings(path)
                    cache[path] = anchors
                    if target[1:] and target[1:] not in anchors:
                        anchor_problems.append((rel, target))
                    continue
                file_part, _, anchor = target.partition("#")
                file_part = file_part.split("?")[0]
                dest = os.path.normpath(os.path.join(os.path.dirname(path), file_part))
                if not os.path.exists(dest):
                    problems.append((rel, target, kind + "目标不存在"))
                elif anchor and dest.lower().endswith(".md"):
                    anchors = cache.get(dest) or headings(dest)
                    cache[dest] = anchors
                    if anchor not in anchors and anchor.lower() not in anchors:
                        anchor_problems.append((rel, target))
    print(f"检查 {len(files)} 篇 Markdown")
    if problems:
        print("\n断链：")
        for item in problems:
            print("  " + " | ".join(item))
    else:
        print("\n没有断链")
    if anchor_problems:
        print("\n锚点未命中（可能是 GitHub 特有的编号规则）：")
        for item in anchor_problems:
            print("  " + " | ".join(item))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
