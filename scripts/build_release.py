# -*- coding: utf-8 -*-
"""Build the BetterGI release zip for the 专属材料养成 script.

Usage:
  python3 scripts/build_release.py

Output:
  dist/bgi-cultivation-v<version>.zip
Zip layout:
  JsScript/专属材料养成/...   -> extract into BetterGI/User/
  AutoFight/全角色场景通用.json
  AutoFight/全角色场景通用-地图追踪.json
"""
import json
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
DOCS_USAGE = ROOT / "docs" / "USAGE.md"
OUT_DIR = ROOT / "dist"
STRATEGIES = [
    (ROOT / "strategies" / "default.json", "AutoFight/全角色场景通用.json"),
    (ROOT / "strategies" / "map-tracking.json", "AutoFight/全角色场景通用-地图追踪.json"),
]
SKIP_DIRS = {"__pycache__"}
SKIP_FILES = {"state.json"}


def skip_file(name):
    if name in SKIP_FILES:
        return True
    if name.startswith("运行日志") and name.endswith(".log"):
        return True
    return False


def main():
    if not SRC.is_dir():
        raise SystemExit("Missing source directory: %s" % SRC)
    with open(SRC / "manifest.json", encoding="utf-8") as f:
        version = json.load(f).get("version", "0.0.0")
    out_zip = OUT_DIR / ("bgi-cultivation-v%s.zip" % version)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as z:
        for root, dirs, files in os.walk(SRC):
            dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS)
            root_path = Path(root)
            if root_path.name == "cd":
                # runtime cooldown files are not part of a release
                dirs[:] = []
                continue
            rel = root_path.relative_to(SRC).as_posix()
            arc_dir = "JsScript/专属材料养成" if rel == "." else "JsScript/专属材料养成/" + rel
            if not files and not dirs:
                z.writestr(arc_dir + "/", "")
            for name in sorted(files):
                if skip_file(name):
                    continue
                z.write(root_path / name, arc_dir + "/" + name)
        if DOCS_USAGE.is_file():
            z.write(DOCS_USAGE, "JsScript/专属材料养成/README.md")
        for src, arc in STRATEGIES:
            if not src.is_file():
                raise SystemExit("Missing strategy file: %s" % src)
            z.write(src, arc)
    print("Built %s" % out_zip)
    with zipfile.ZipFile(out_zip) as z:
        manifest = json.loads(z.read("JsScript/专属材料养成/manifest.json").decode("utf-8"))
        print("Version: %s, files: %d" % (manifest.get("version"), len(z.namelist())))


if __name__ == "__main__":
    main()
