import threading
from collections import Counter

from django.conf import settings
from django.http import HttpResponse
from django.utils.csp import CSP, build_policy

from reports import limits, network
from reports.errors import BUSY_RETRY_SECONDS, Code, json_error


def panel_policy(get_response):
    """The panel's framework needs more freedom than our own pages, see settings."""

    def middleware(request):
        response = get_response(request)
        match = request.resolver_match
        if match and match.app_name == "admin" and match.url_name != "login":
            response.headers.setdefault(
                str(CSP.HEADER_ENFORCE), build_policy(settings.PANEL_CSP)
            )
        return response

    return middleware


class Places:
    """How many requests with a body, and how many bytes, one process takes at a time.

    Bodies are held in memory and arrive as slowly as the client likes. So they
    never get all threads: health checks, pictures and the panel keep theirs. No
    single address gets all places either.

    Every process may hold BYTES. With the memory for checking one picture this is
    what makes the size in DEPLOY.md enough.
    """

    TOTAL = 6
    PER_ADDRESS = 4
    BYTES = 2 * limits.MAX_REQUEST_BYTES
    BYTES_PER_ADDRESS = limits.MAX_REQUEST_BYTES
    # Smaller bodies take only a place, so that text reports and the panel do not
    # wait for somebody's pictures.
    SMALL = 512 * limits.KB
    # How many more may wait for a place, and for how long.
    WAITING = 6
    WAITING_PER_ADDRESS = 3
    SECONDS = 5

    def __init__(self):
        self._changed = threading.Condition()
        self._inside, self._waiting = Counter(), Counter()
        self._bytes = Counter()

    def _is_free(self, address, size):
        return (
            self._inside.total() < self.TOTAL
            and self._inside[address] < self.PER_ADDRESS
            and self._bytes.total() + size <= self.BYTES
            and self._bytes[address] + size <= self.BYTES_PER_ADDRESS
        )

    def enter(self, address, size):
        """`size` is what the client declares; more than that is never read."""
        size = self._counted(size)
        with self._changed:
            if not self._is_free(address, size):
                if (
                    self._waiting.total() >= self.WAITING
                    or self._waiting[address] >= self.WAITING_PER_ADDRESS
                ):
                    return False
                self._waiting[address] += 1
                try:
                    if not self._changed.wait_for(
                        lambda: self._is_free(address, size), self.SECONDS
                    ):
                        return False
                finally:
                    self._forget(self._waiting, address)
            self._inside[address] += 1
            self._bytes[address] += size
            return True

    def leave(self, address, size):
        with self._changed:
            self._forget(self._inside, address)
            self._forget(self._bytes, address, self._counted(size))
            self._changed.notify_all()

    def _counted(self, size):
        return size if size > self.SMALL else 0

    @staticmethod
    def _forget(counter, address, amount=1):
        counter[address] -= amount
        if not counter[address]:
            del counter[address]


def _declared_size(request):
    try:
        return max(0, int(request.META.get("CONTENT_LENGTH") or 0))
    except ValueError:
        return 0


def _text(message, status, **headers):
    kind = "text/plain; charset=utf-8"
    return HttpResponse(message, status=status, content_type=kind, headers=headers)


def limit_bodies(get_response):
    places = Places()

    def middleware(request):
        if request.method in ("GET", "HEAD", "OPTIONS"):
            return get_response(request)
        is_api, size = request.path_info.startswith("/api/"), _declared_size(request)
        # Before anything is read. Django would put large files into /tmp, which is
        # memory in our container.
        if is_api and size > limits.MAX_REQUEST_BYTES:
            return json_error(Code.REPORT_TOO_LARGE)
        if not is_api and size > settings.DATA_UPLOAD_MAX_MEMORY_SIZE:
            return _text("Za dużo danych.", 413)
        address = network.one_connection(network.client_ip(request))
        if not places.enter(address, size):
            if is_api:
                return json_error(Code.BUSY, retry_after=BUSY_RETRY_SECONDS)
            return _text(
                "Usługa jest teraz przeciążona. Spróbuj ponownie za chwilę.",
                503,
                **{"Retry-After": str(BUSY_RETRY_SECONDS)},
            )
        try:
            return get_response(request)
        finally:
            places.leave(address, size)

    return middleware
