"""Reading a report's multipart body without trusting its size.

The body is read once, into memory, and never past the limit. A picture over
its own limit is not kept while the rest is read, so the answer can name it.
"""

from django.core.exceptions import (
    RequestDataTooBig,
    TooManyFieldsSent,
    TooManyFilesSent,
)
from django.core.files.uploadhandler import FileUploadHandler
from django.http import UnreadablePostError
from django.http.multipartparser import MultiPartParser, MultiPartParserError

from . import limits
from .errors import ApiError, Code

REPORT_PART = "report"


class _LimitedStream:
    """Stops reading the moment the body turns out to be too large."""

    def __init__(self, stream, limit):
        self._stream = stream
        self._left = limit

    def read(self, size=-1):
        if size is None or size < 0 or size > self._left + 1:
            size = self._left + 1
        data = self._stream.read(size)
        self._left -= len(data)
        if self._left < 0:
            raise ApiError(Code.REPORT_TOO_LARGE)
        return data


class Part:
    """One file part. `data` is None when it was over the picture limit."""

    def __init__(self, data):
        self.data = data

    def close(self):
        pass


class _PartHandler(FileUploadHandler):
    chunk_size = 64 * limits.KB

    def new_file(self, *args, **kwargs):
        super().new_file(*args, **kwargs)
        self._chunks = []
        self._size = 0

    def receive_data_chunk(self, raw_data, start):
        self._size += len(raw_data)
        if self._size > limits.MAX_PICTURE_BYTES:
            self._chunks = None
        elif self._chunks is not None:
            self._chunks.append(bytes(raw_data))

    def file_complete(self, file_size):
        chunks, self._chunks = self._chunks, None
        return Part(None if chunks is None else b"".join(chunks))


def read_parts(request):
    """The `report` part as bytes, and the file parts by name."""
    try:
        declared = int(request.META.get("CONTENT_LENGTH") or 0)
    except ValueError:
        declared = 0
    if declared > limits.MAX_REQUEST_BYTES:
        raise ApiError(Code.REPORT_TOO_LARGE)
    if not request.META.get("CONTENT_TYPE", "").startswith("multipart/form-data"):
        raise ApiError(Code.INVALID_REQUEST, "Send multipart/form-data.")

    stream = _LimitedStream(request, limits.MAX_REQUEST_BYTES)
    try:
        fields, files = MultiPartParser(
            request.META, stream, [_PartHandler(request)], "utf-8"
        ).parse()
    except (
        MultiPartParserError,
        RequestDataTooBig,
        TooManyFieldsSent,
        TooManyFilesSent,
        UnreadablePostError,
    ):
        raise ApiError(
            Code.INVALID_REQUEST, "The multipart body cannot be read."
        ) from None

    # A browser sends text for a string and a file for a Blob; both are fine.
    texts = [text.encode() for text in fields.getlist(REPORT_PART)]
    texts += [part.data for part in files.getlist(REPORT_PART)]
    if len(texts) != 1:
        raise ApiError(Code.INVALID_REQUEST, "Send exactly one `report` part.")
    if texts[0] is None or len(texts[0]) > limits.MAX_REPORT_JSON_BYTES:
        raise ApiError(Code.INVALID_REQUEST, "The `report` part is over 128 KB.")
    parts = {}
    for name in files:
        if name != REPORT_PART:
            parts[name] = files.getlist(name)
    return texts[0], parts
