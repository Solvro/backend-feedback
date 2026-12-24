"""The web server's worker, which slow connections cannot fill up.

Gunicorn gives a thread to every connection and waits for its request there, for
as long as it takes. A few connections that send one byte now and then would
then stop the whole service. Here a connection gets a thread only when all its
headers have arrived, and has to finish within a deadline after that.

A proxy that keeps back a request until it is complete is still better, see
DEPLOY.md. This makes sure that the service survives without one.
"""

import contextlib
import selectors
import socket
import time
from functools import partial

from gunicorn import http, util
from gunicorn.workers import gthread

HEADERS_END = b"\r\n\r\n"
MAX_HEADERS = 32 * 1024


class Connection(gthread.TConn):
    def __init__(self, wait, *args):
        super().__init__(*args)
        self.wait = wait
        self.received = b""
        self.started = None
        self.closed = False

    def init(self):
        super().init()
        # For one wait. Not every system wakes a blocked thread at a shutdown.
        self.sock.settimeout(self.wait)

    def close(self, graceful=False):
        """May be called twice: a thread closes first, then the main loop."""
        if self.closed:
            return
        self.closed = True
        if graceful:
            # Reads a little of what the client still sends, or it might lose the
            # answer.
            self.sock.setblocking(True)
            util.close_graceful(self.sock, timeout=0.5)
        else:
            util.close(self.sock)


class Worker(gthread.ThreadWorker):
    """Run it with keep-alive off: a connection carries one request."""

    # Seconds since the connection was opened, and since it got its thread.
    HEADERS_WITHIN = 10
    BODY_WITHIN = 60
    ALL_WITHIN = 120
    # For the next piece of a body, or for the client to take some of the answer.
    ONE_WAIT = 30

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.at_work = set()

    def accept(self, listener):
        try:
            sock, address = listener.accept()
        except (BlockingIOError, ConnectionAbortedError):
            return
        conn = Connection(
            self.ONE_WAIT, self.cfg, sock, address, listener.getsockname()
        )
        sock.setblocking(False)
        self.nr_conns += 1
        conn.timeout = time.monotonic() + self.HEADERS_WITHIN
        # The parent class closes those that are here for too long.
        self.pending_conns.append(conn)
        self.poller.register(
            sock, selectors.EVENT_READ, partial(self.on_headers_arriving, conn)
        )

    def on_headers_arriving(self, conn, sock):
        """In the main loop, so it never waits."""
        try:
            data = sock.recv(MAX_HEADERS)
        except (BlockingIOError, InterruptedError):
            return
        except OSError:
            data = b""
        conn.received += data
        complete = HEADERS_END in conn.received or len(conn.received) > MAX_HEADERS
        if data and not complete:
            return
        self.poller.unregister(sock)
        self.pending_conns.remove(conn)
        if not data:
            self.nr_conns -= 1
            conn.close()
            return
        conn.parser = http.get_parser(self.cfg, conn.sock, conn.client)
        conn.parser.unreader.unread(conn.received)
        conn.received, conn.data_ready = b"", True
        self.enqueue_req(conn)

    def handle(self, conn):
        conn.started = time.monotonic()
        self.at_work.add(conn)
        try:
            super().handle(conn)
        finally:
            self.at_work.discard(conn)
            # Here and not in the main loop, where everybody would wait for it.
            with contextlib.suppress(OSError):
                conn.close(graceful=True)
        return False

    def handle_request(self, req, conn):
        try:
            return super().handle_request(req, conn)
        except TimeoutError:
            # The client's fault, and a full traceback for each would fill the log.
            self.log.debug("The client was too slow")
            raise StopIteration from None

    def murder_pending(self):
        """The main loop calls this about once a second."""
        super().murder_pending()
        now = time.monotonic()
        for conn in list(self.at_work):
            age = now - conn.started
            # It wakes a thread that waits for this client. One that computes or
            # waits for the database is left alone, and can still answer until
            # the last deadline.
            with contextlib.suppress(OSError):
                if age > self.ALL_WITHIN:
                    conn.sock.shutdown(socket.SHUT_RDWR)
                elif age > self.BODY_WITHIN:
                    conn.sock.shutdown(socket.SHUT_RD)
