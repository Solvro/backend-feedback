"""Health check of a container: exit code 0 when it does its job."""

import os
import sys
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

# Longer than the slowest job of the worker.
WORKER_SILENCE = 300


def web():
    host = urlsplit(os.environ.get("PUBLIC_BASE_URL", "")).hostname or "localhost"
    request = urllib.request.Request(
        "http://127.0.0.1:8000/health/", headers={"Host": host}
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        return response.status == 200


def work():
    alive = Path(os.environ["WORKER_HEARTBEAT"]).stat().st_mtime
    return time.time() - alive < WORKER_SILENCE


if __name__ == "__main__":
    command = Path("/proc/1/cmdline").read_bytes()
    try:
        healthy = work() if b"manage.py\0work" in command else web()
    except OSError as error:
        print(type(error).__name__)
        healthy = False
    sys.exit(0 if healthy else 1)
