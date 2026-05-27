#!/usr/bin/env python3
"""Optional local Google Scholar helper for Zotero Author Profiles.

This server is intentionally not started by the Zotero plugin. Google Scholar
scraping can trigger CAPTCHA or temporary IP blocks, so use it sparingly.

Install:
  pip install scholarly

Run:
  python tools/scholarly-helper/server.py --host 127.0.0.1 --port 8765

Enable in Zotero's JavaScript console:
  Zotero.Prefs.set("extensions.zotero.aidea.authorProfilesScholarlyURL", "http://127.0.0.1:8765", true)
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any


CACHE_PATH = Path(__file__).with_name("scholarly-cache.json")
CACHE_TTL_SECONDS = 14 * 24 * 60 * 60


def load_cache() -> dict[str, Any]:
    try:
        return json.loads(CACHE_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_cache(cache: dict[str, Any]) -> None:
    CACHE_PATH.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")


def find_author(name: str) -> dict[str, Any]:
    key = name.strip().lower()
    cache = load_cache()
    cached = cache.get(key)
    now = time.time()
    if cached and now - cached.get("cached_at", 0) < CACHE_TTL_SECONDS:
        return cached["data"]

    from scholarly import scholarly  # Imported lazily so the server can explain missing dependency.

    search = scholarly.search_author(name)
    author = next(search)
    try:
        filled = scholarly.fill(author, sections=["basics", "indices"])
    except TypeError:
        filled = scholarly.fill(author)

    data = {
        "name": filled.get("name") or author.get("name") or name,
        "scholar_id": filled.get("scholar_id") or author.get("scholar_id") or "",
        "affiliation": filled.get("affiliation") or "",
        "interests": filled.get("interests") or [],
        "citedby": filled.get("citedby"),
        "hindex": filled.get("hindex"),
        "i10index": filled.get("i10index"),
        "homepage": filled.get("homepage") or "",
    }
    cache[key] = {"cached_at": now, "data": data}
    save_cache(cache)
    return data


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/author":
            self.send_json({"error": "not_found"}, status=404)
            return
        params = urllib.parse.parse_qs(parsed.query)
        name = (params.get("name") or [""])[0].strip()
        if not name:
            self.send_json({"error": "missing_name"}, status=400)
            return
        try:
            self.send_json(find_author(name))
        except StopIteration:
            self.send_json({"error": "author_not_found"}, status=404)
        except ModuleNotFoundError:
            self.send_json({"error": "missing_dependency", "message": "pip install scholarly"}, status=500)
        except Exception as exc:
            self.send_json({"error": "lookup_failed", "message": str(exc)}, status=500)

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"{self.address_string()} - {fmt % args}")

    def send_json(self, data: dict[str, Any], status: int = 200) -> None:
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"scholarly helper listening on http://{args.host}:{args.port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
