"""Coarse browser and OS family from a User-Agent header.

Only the family is kept in the public part of a report: versions and device
models narrow down who the reporter is, and the full header stays private.
"""

import re

_BROWSERS = (
    ("Edge", r"Edg(?:e|A|iOS)?/"),
    ("Opera", r"OPR/|Opera"),
    ("Samsung Internet", r"SamsungBrowser/"),
    ("Firefox", r"Firefox/|FxiOS/"),
    ("Chrome", r"Chrome/|CriOS/|Chromium/"),
    ("Safari", r"Safari/"),
)
_SYSTEMS = (
    ("iOS", r"iPhone|iPad|iPod"),
    ("Android", r"Android"),
    ("Windows", r"Windows"),
    ("ChromeOS", r"CrOS"),
    ("macOS", r"Mac OS X|Macintosh"),
    ("Linux", r"Linux|X11"),
)


def _family(user_agent, table):
    for name, pattern in table:
        if re.search(pattern, user_agent):
            return name
    return ""


def browser_family(user_agent):
    return _family(user_agent or "", _BROWSERS)


def os_family(user_agent):
    return _family(user_agent or "", _SYSTEMS)
