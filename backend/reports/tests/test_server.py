import socket
import subprocess
import sys
import threading
import time
from contextlib import closing

from django.test import RequestFactory, SimpleTestCase

from backend_solvro_feedback.middleware import Places, limit_bodies
from reports import limits

THREADS = 3


class WorkerTests(SimpleTestCase):
    """Slow connections against a real server with three threads."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        with closing(socket.create_server(("127.0.0.1", 0))) as free:
            cls.port = free.getsockname()[1]
        options = ["--threads", str(THREADS), "--keep-alive", "0"]
        worker = "reports.tests.slow_server.HastyWorker"
        cls.server = subprocess.Popen(
            [sys.executable, "-m", "gunicorn", "reports.tests.slow_server"]
            + ["--bind", f"127.0.0.1:{cls.port}", "--worker-class", worker]
            + ["--no-control-socket", "--log-level", "error", *options]
        )
        cls.addClassCleanup(cls.server.wait, 10)
        cls.addClassCleanup(cls.server.terminate)
        for _ in range(100):
            try:
                cls.connect(cls).close()
                return
            except OSError:
                time.sleep(0.1)
        raise AssertionError("The server did not start")

    def connect(self, sent=b""):
        sock = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        sock.sendall(sent)
        return sock

    def ask(self, sock):
        """Everything the server answers until it closes the connection."""
        answer = b""
        with closing(sock):
            while data := sock.recv(65536):
                answer += data
        return answer

    def assertAnswersAtOnce(self):
        started = time.monotonic()
        answer = self.ask(self.connect(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n"))
        self.assertTrue(answer.startswith(b"HTTP/1.1 200"), answer)
        self.assertLess(time.monotonic() - started, 1)

    def test_an_ordinary_request_in_pieces(self):
        sock = self.connect()
        for piece in (b"POST / HT", b"TP/1.1\r\nHost: x\r\nContent-Le"):
            sock.sendall(piece)
            time.sleep(0.05)
        sock.sendall(b"ngth: 6\r\n\r\nabc")
        time.sleep(0.05)
        sock.sendall(b"def")
        self.assertTrue(self.ask(sock).endswith(b"\r\n\r\n6"))

    def test_unfinished_headers_never_get_a_thread(self):
        starts = [b"", b"G", b"GET / HTTP/1.1\r\nHost: x\r\n"] * 20
        slow = [self.connect(start) for start in starts]
        self.assertAnswersAtOnce()
        started = time.monotonic()
        for sock in slow:
            self.assertEqual(self.ask(sock), b"")
        self.assertLess(time.monotonic() - started, 4)

    def test_a_byte_now_and_then_does_not_prolong_it(self):
        started = time.monotonic()
        for start in (b"GET /", b"POST / HTTP/1.1\r\nContent-Length: 999\r\n\r\n"):
            sock = self.connect(start)
            with self.assertRaises(OSError):
                for _ in range(60):
                    sock.sendall(b"a")
                    time.sleep(0.1)
            sock.close()
        self.assertLess(time.monotonic() - started, 9)

    def test_unfinished_bodies_free_their_threads(self):
        start = b"POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 999\r\n\r\na"
        slow = [self.connect(start) for _ in range(THREADS)]
        started = time.monotonic()
        self.assertTrue(self.ask(self.connect(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n")))
        self.assertLess(time.monotonic() - started, 5)
        for sock in slow:
            sock.close()

    def test_a_client_that_does_not_read_the_answer(self):
        start = b"GET /endless HTTP/1.1\r\nHost: x\r\n\r\n"
        slow = [self.connect(start) for _ in range(THREADS)]
        started = time.monotonic()
        self.assertTrue(self.ask(self.connect(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n")))
        self.assertLess(time.monotonic() - started, 5)
        for sock in slow:
            sock.close()

    def test_headers_that_are_far_too_long(self):
        sock = self.connect(b"GET / HTTP/1.1\r\n" + b"X: " + b"a" * 40_000)
        self.assertNotIn(b"200 OK", self.ask(sock))
        self.assertAnswersAtOnce()


class PlacesTests(SimpleTestCase):
    def setUp(self):
        self.go_on, self.inside = threading.Event(), threading.Semaphore(0)
        self.addCleanup(self.go_on.set)
        for name, value in {"SECONDS": 0.2}.items():
            self.addCleanup(setattr, Places, name, getattr(Places, name))
            setattr(Places, name, value)

        def view(request):
            if request.method == "POST":
                self.inside.release()
                self.go_on.wait(10)
            return "answer"

        self.limited, self.requests = limit_bodies(view), RequestFactory()

    def post(self, address, path="/api/v1/x", size=0):
        request = self.requests.post(path, REMOTE_ADDR=address, CONTENT_LENGTH=size)
        return self.limited(request)

    def occupy(self, address, count, size=0):
        threads = [
            threading.Thread(target=self.post, args=[address], kwargs={"size": size})
            for _ in range(count)
        ]
        for thread in threads:
            thread.start()
            self.addCleanup(thread.join, 10)
            self.addCleanup(self.go_on.set)
            self.assertTrue(self.inside.acquire(timeout=5))

    def test_one_address_leaves_room_for_others(self):
        self.occupy("198.51.100.1", Places.PER_ADDRESS)
        refused = self.post("198.51.100.1")
        self.assertEqual(refused.status_code, 503)
        self.assertIn(b'"busy"', refused.content)
        self.assertEqual(refused["Retry-After"], "10")
        self.occupy("198.51.100.2", Places.TOTAL - Places.PER_ADDRESS)
        page = self.post("198.51.100.3", "/admin/login/")
        self.assertIn("przeciążona", page.content.decode())
        self.assertEqual(self.limited(self.requests.get("/health/")), "answer")

    def test_large_bodies_share_the_memory(self):
        """Two of the largest fit, from two addresses. Small ones always do."""
        size = limits.MAX_REQUEST_BYTES
        for number in (1, 2):
            self.occupy(f"198.51.100.{number}", 1, size=size)
            again = self.post(f"198.51.100.{number}", size=size)
            self.assertEqual(again.status_code, 503)
        self.assertEqual(self.post("198.51.100.3", size=size).status_code, 503)
        self.occupy("198.51.100.3", 1, size=Places.SMALL)
        self.go_on.set()
        self.assertEqual(self.post("198.51.100.3", size=size), "answer")

    def test_a_body_nobody_wants_is_not_read(self):
        size = limits.MAX_REQUEST_BYTES + 1
        refused = self.post("198.51.100.1", size=size)
        self.assertEqual(refused.status_code, 413)
        self.assertIn(b"report_too_large", refused.content)
        # Only reports have files.
        page = self.post("198.51.100.1", "/admin/login/", size=2 * 1024 * 1024)
        self.assertEqual(page.status_code, 413)
        self.go_on.set()
        self.assertEqual(self.post("198.51.100.1", "/admin/login/"), "answer")

    def test_a_short_wait_is_enough_for_ordinary_traffic(self):
        Places.SECONDS = 5
        self.occupy("198.51.100.1", Places.PER_ADDRESS)
        threading.Timer(0.1, self.go_on.set).start()
        self.assertEqual(self.post("198.51.100.1"), "answer")

    def test_places_are_given_back_after_an_error(self):
        def broken(request):
            raise ValueError

        limited = limit_bodies(broken)
        for _ in range(Places.TOTAL + 1):
            with self.assertRaises(ValueError):
                limited(self.requests.post("/", REMOTE_ADDR="198.51.100.1"))
