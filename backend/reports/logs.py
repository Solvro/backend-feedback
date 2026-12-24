"""Logging that cannot carry somebody's report out of the database.

Errors quote the values they choke on: a database error can contain a whole
message. In production only the place and the type of an error are logged.
"""

import logging
import traceback


def where(exc, limit=15):
    """The type of an error and the code it came through, innermost first."""
    frames = traceback.extract_tb(exc.__traceback__)[-limit:]
    place = " < ".join(
        f"{frame.filename.rsplit('/', 1)[-1]}:{frame.lineno} {frame.name}"
        for frame in reversed(frames)
    )
    return f"{type(exc).__name__} at {place or 'unknown'}"


class PrivateFormatter(logging.Formatter):
    def formatException(self, ei):
        return where(ei[1]) if ei[1] else ""
