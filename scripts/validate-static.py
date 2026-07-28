#!/usr/bin/env python3
"""Dependency-free static contract checks for stunt-simulator.com."""

from __future__ import annotations

import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
DOMAIN = "https://stunt-simulator.com"


def route_for(path: Path) -> str:
    relative = path.relative_to(ROOT).as_posix()
    if relative == "index.html":
        return "/"
    return "/" + relative.removesuffix(".html")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def match_one(pattern: str, text: str, label: str) -> str:
    matches = re.findall(pattern, text, flags=re.IGNORECASE | re.DOTALL)
    require(len(matches) == 1, f"{label}: expected one match, got {len(matches)}")
    return matches[0].strip()


def main() -> int:
    html_files = sorted(ROOT.glob("*.html")) + sorted((ROOT / "games").glob("*.html"))
    require(len(html_files) == 17, f"expected 17 HTML routes, got {len(html_files)}")

    routes = {route_for(path): path for path in html_files}
    expected_urls = {DOMAIN + ("/" if route == "/" else route) for route in routes}
    canonical_urls: set[str] = set()

    for route, path in routes.items():
        text = path.read_text(encoding="utf-8")
        title = match_one(r"<title>(.*?)</title>", text, f"{route} title")
        description = match_one(r'<meta\s+name="description"\s+content="([^"]+)"', text, f"{route} description")
        canonical = match_one(r'<link\s+rel="canonical"\s+href="([^"]+)"', text, f"{route} canonical")
        h1_count = len(re.findall(r"<h1(?:\s|>)", text, flags=re.IGNORECASE))

        require(bool(title), f"{route}: empty title")
        require(80 <= len(description) <= 180, f"{route}: description length {len(description)}")
        require(canonical == DOMAIN + ("/" if route == "/" else route), f"{route}: canonical mismatch {canonical}")
        require(canonical not in canonical_urls, f"{route}: duplicate canonical {canonical}")
        require(h1_count == 1, f"{route}: expected one H1, got {h1_count}")
        require('href="#"' not in text, f"{route}: dead href=#")
        canonical_urls.add(canonical)

        json_ld_blocks = re.findall(
            r'<script\s+type="application/ld\+json">\s*(.*?)\s*</script>',
            text,
            flags=re.IGNORECASE | re.DOTALL,
        )
        require(bool(json_ld_blocks), f"{route}: missing JSON-LD")
        for index, block in enumerate(json_ld_blocks, start=1):
            json.loads(block)

        if "game-iframe" in text:
            for tracker in ("plausible.shipsolo.io", "googletagmanager.com/gtag", "clarity.ms/tag"):
                require(tracker in text, f"{route}: missing tracker {tracker}")
            require('plausible("play_start"' not in text, f"{route}: inline auto play_start remains")
            require('data-game-src="https://' in text, f"{route}: missing deferred game source")
            require('class="game-iframe" src="https://' not in text, f"{route}: iframe still autoloads")
            require('src="about:blank"' in text, f"{route}: iframe does not start blank")

        for href in re.findall(r'<a\b[^>]*\bhref="([^"]+)"', text, flags=re.IGNORECASE):
            if href.startswith(("http://", "https://", "mailto:")):
                continue
            parsed = urlsplit(href)
            target_route = parsed.path or route
            if target_route == "/index.html":
                target_route = "/"
            require(target_route in routes, f"{route}: broken internal route {href}")
            if parsed.fragment:
                target_text = routes[target_route].read_text(encoding="utf-8")
                fragment = re.escape(parsed.fragment)
                require(
                    bool(re.search(rf'\bid=["\']{fragment}["\']', target_text)),
                    f"{route}: missing fragment target {href}",
                )

    require(canonical_urls == expected_urls, "canonical URL inventory mismatch")

    sitemap = ET.parse(ROOT / "sitemap.xml")
    namespace = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    sitemap_urls = {node.text for node in sitemap.findall("sm:url/sm:loc", namespace)}
    lastmods = [node.text or "" for node in sitemap.findall("sm:url/sm:lastmod", namespace)]
    require(sitemap_urls == expected_urls, f"sitemap mismatch: missing={expected_urls - sitemap_urls}, extra={sitemap_urls - expected_urls}")
    require(max(lastmods) >= "2026-07-28", f"stale sitemap lastmod {max(lastmods)}")

    main_js = (ROOT / "js/main.js").read_text(encoding="utf-8")
    for event_name in ("play_start", "tool_start", "game_loaded", "qualified_play_session", "conversion_goal"):
        require(f"'{event_name}'" in main_js, f"main.js missing event {event_name}")
    require("prepareGameLauncher();" in main_js, "shared click-to-play launcher is not initialized")

    print("OK: 17/17 routes pass canonicals, JSON-LD, internal links, trackers, sitemap, and funnel static contracts")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (AssertionError, json.JSONDecodeError, ET.ParseError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        raise SystemExit(1)
