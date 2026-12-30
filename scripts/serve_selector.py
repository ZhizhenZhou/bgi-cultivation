# -*- coding: utf-8 -*-
"""Serve the repository locally so the selector reads latest src/data on every refresh.

Usage:
  python3 scripts/serve_selector.py
  python3 scripts/serve_selector.py --port 8765 --no-open

Then open http://127.0.0.1:<port>/prototype/selector-prototype.html
(or the production selector path once promoted). The server sends no-cache headers,
and the page fetches src/data/*.json with cache: 'no-store' on every reload.
"""
import argparse
import functools
import http.server
import socketserver
import sys
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_message(self, fmt, *args):
        # Keep the console quiet enough to show the clickable URL.
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(fmt, *args)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-open", action="store_true")
    args = ap.parse_args()
    handler = functools.partial(NoCacheHandler, directory=str(ROOT))
    socketserver.TCPServer.allow_reuse_address = True
    try:
        httpd = socketserver.ThreadingTCPServer(("127.0.0.1", args.port), handler)
    except OSError as e:
        print("无法监听 127.0.0.1:%d：%s" % (args.port, e))
        print("换一个端口：python3 scripts/serve_selector.py --port 8766")
        return 1
    url = "http://127.0.0.1:%d/prototype/selector-prototype.html" % args.port
    print("选择器已启动（每次刷新都会读取 src/data 最新数据）：")
    print(url)
    print("按 Ctrl+C 停止")
    if not args.no_open:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
