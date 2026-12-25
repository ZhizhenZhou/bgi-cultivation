# -*- coding: utf-8 -*-
"""Deploy the BetterGI JS script and JSON strategies to a BetterGI User directory.

Usage:
  python3 scripts/deploy.py
  python3 scripts/deploy.py --deploy-dir "X:/BetterGI/User/JsScript"

Set BGI_JSCRIPT_DIR to the User/JsScript directory to skip auto-detection.
"""
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
SCRIPT_NAME = "专属材料养成"
COPY_FILES = ["manifest.json", "main.js", "settings.json"]
COPY_DIRS = ["lib", "data"]
STRATEGIES = [
    (ROOT / "strategies" / "default.json", "全角色场景通用.json"),
    (ROOT / "strategies" / "map-tracking.json", "全角色场景通用-地图追踪.json"),
]


def find_js_script_dir():
    env = os.environ.get("BGI_JSCRIPT_DIR")
    if env and os.path.isdir(env):
        return env
    auto = os.environ.get("BGI_AUTOFIGHT_DIR")
    if auto:
        cand = os.path.normpath(os.path.join(auto, "..", "JsScript"))
        if os.path.isdir(cand):
            return cand
    roots = []
    for key in ("ProgramFiles", "ProgramFiles(x86)"):
        root = os.environ.get(key)
        if root:
            roots.append(os.path.join(root, "BetterGI", "BetterGI", "User", "JsScript"))
            roots.append(os.path.join(root, "BetterGI", "User", "JsScript"))
    local = os.environ.get("LOCALAPPDATA")
    if local:
        roots.append(os.path.join(local, "Programs", "BetterGI", "BetterGI", "User", "JsScript"))
        roots.append(os.path.join(local, "BetterGI", "BetterGI", "User", "JsScript"))
    for r in roots:
        if os.path.isdir(r):
            return r
    return None


def copy_tree(src, dst):
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in ("__pycache__", "test")]
        rel = os.path.relpath(root, src)
        out_dir = os.path.join(dst, rel) if rel != "." else dst
        os.makedirs(out_dir, exist_ok=True)
        for f in files:
            shutil.copyfile(os.path.join(root, f), os.path.join(out_dir, f))


def main():
    args = sys.argv[1:]
    dest_root = None
    if "--deploy-dir" in args:
        i = args.index("--deploy-dir")
        if i + 1 < len(args):
            dest_root = args[i + 1]
    if not SRC.is_dir():
        print("Missing source directory: %s" % SRC)
        return 1
    dest_root = dest_root or find_js_script_dir()
    if not dest_root or not os.path.isdir(dest_root):
        print("Cannot find BetterGI User/JsScript directory. Specify it manually:")
        print('  python3 scripts/deploy.py --deploy-dir "X:/BetterGI/User/JsScript"')
        print("  or set BGI_JSCRIPT_DIR to that directory")
        return 1
    dest = os.path.join(dest_root, SCRIPT_NAME)
    os.makedirs(dest, exist_ok=True)
    for f in COPY_FILES:
        shutil.copyfile(SRC / f, os.path.join(dest, f))
    for d in COPY_DIRS:
        copy_tree(str(SRC / d), os.path.join(dest, d))
    if (ROOT / "docs" / "USAGE.md").is_file():
        shutil.copyfile(ROOT / "docs" / "USAGE.md", os.path.join(dest, "README.md"))
    rec = os.path.join(dest, "record")
    os.makedirs(os.path.join(rec, "cd"), exist_ok=True)
    for name in ("boss-map-extra.json", "monster-map-extra.json"):
        src_file = SRC / "record" / name
        dst_file = os.path.join(rec, name)
        if src_file.is_file() and not os.path.exists(dst_file):
            shutil.copyfile(src_file, dst_file)
    # copy JSON combat strategies into User/AutoFight
    user_dir = os.path.dirname(os.path.normpath(dest_root))
    auto_fight = os.path.join(user_dir, "AutoFight")
    for src, name in STRATEGIES:
        if not src.is_file():
            print("Warning: missing strategy %s" % src)
            continue
        os.makedirs(auto_fight, exist_ok=True)
        dst_strategy = os.path.join(auto_fight, name)
        shutil.copyfile(src, dst_strategy)
        print("Copied strategy -> %s" % dst_strategy)
    print("Deployed script -> %s" % dest)
    print('Tip: fill "planText" in the BGI script settings; choose 开发/调试模式（演练） if you only want a dry run.')
    print("Repo: https://github.com/ZhizhenZhou/bgi-cultivation  Releases: https://github.com/ZhizhenZhou/bgi-cultivation/releases/latest")
    return 0


if __name__ == "__main__":
    sys.exit(main())
