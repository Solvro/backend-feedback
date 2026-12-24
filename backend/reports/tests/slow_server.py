"""A tiny website for test_server.py, run by the real worker in less time."""

from backend_solvro_feedback.server import Worker


class HastyWorker(Worker):
    HEADERS_WITHIN = 1
    BODY_WITHIN = 2
    ALL_WITHIN = 4
    ONE_WAIT = 3


def application(environ, start_response):
    size = int(environ.get("CONTENT_LENGTH") or 0)
    body = environ["wsgi.input"].read(size)
    if environ["PATH_INFO"] == "/endless":
        start_response("200 OK", [("Content-Type", "text/plain")])
        return iter(lambda: b"x" * 65536, None)
    answer = str(len(body)).encode()
    start_response("200 OK", [("Content-Length", str(len(answer)))])
    return [answer]
