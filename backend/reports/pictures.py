"""Checking pictures and making the file we keep.

Every upload is treated as hostile. The order matters: bytes, type and
dimensions are read from the raw header before Pillow sees anything, so a small
file that would decode to gigabytes costs nothing. Pillow then gets a stripped
copy with only the parts needed to draw the first image, and what is stored is
a new file made from the pixels.
"""

import io
import struct
import threading
import time
from dataclasses import dataclass

from django.core.files.base import ContentFile
from PIL import Image, ImageCms, ImageOps

from . import limits
from .errors import ApiError, Code
from .models import Picture

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
JPEG_SIGNATURE = b"\xff\xd8\xff"

# Chunks needed to draw the first image. Text, times and the later frames of an
# animation are left out, so their content is never even decompressed.
_PNG_KEEP = {b"IHDR", b"PLTE", b"tRNS", b"IDAT", b"IEND", b"iCCP", b"sRGB", b"eXIf"}
_PNG_SINGLE = _PNG_KEEP - {b"IDAT"}
_PNG_MAX_PROFILE = 512 * limits.KB

_JPEG_SOF = {0xC0, 0xC1, 0xC2}
_JPEG_OTHER_SOF = {0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
_JPEG_TABLES = {0xC4, 0xDB, 0xDD}
# A progressive JPEG redraws the whole image once per scan. Encoders use about
# ten; thousands of empty ones are a way to burn minutes of processor time.
_JPEG_MAX_SCANS = 40

# Decoding in small steps lets the clock be checked while a decode runs.
_READ_STEP = 16 * limits.KB

_decoding = threading.Lock()


@dataclass(frozen=True)
class CleanPicture:
    """A picture made from pixels only, ready to be stored."""

    data: bytes
    mime: str
    extension: str
    width: int
    height: int


class _Refused(Exception):
    def __init__(self, code, detail):
        self.code = code
        self.detail = detail
        super().__init__(detail)


def _invalid(detail):
    return _Refused(Code.PICTURE_INVALID, detail)


def _too_large(detail):
    return _Refused(Code.PICTURE_TOO_LARGE, detail)


def _check_size(width, height):
    if width < 1 or height < 1:
        raise _invalid("The picture has no pixels.")
    if max(width, height) > limits.MAX_PICTURE_SIDE:
        raise _too_large(f"A side is over {limits.MAX_PICTURE_SIDE} pixels.")
    if width * height > limits.MAX_PICTURE_PIXELS:
        raise _too_large(f"Over {limits.MAX_PICTURE_PIXELS} pixels.")


def _strip_png(data):
    """The size, and a copy with only the chunks that draw the first image."""
    if len(data) < 33 or data[12:16] != b"IHDR":
        raise _invalid("The PNG header is damaged.")
    size = struct.unpack(">II", data[16:24])
    _check_size(*size)

    before, pixels, seen = [], [], set()
    view = memoryview(data)
    position, ended = len(PNG_SIGNATURE), False
    while position + 12 <= len(data):
        (length,) = struct.unpack_from(">I", data, position)
        kind = bytes(view[position + 4 : position + 8])
        end = position + 12 + length
        if end > len(data):
            raise _invalid("The PNG is cut off.")
        if kind in _PNG_SINGLE and kind in seen:
            raise _invalid("The PNG repeats a chunk.")
        seen.add(kind)
        if kind == b"IDAT":
            pixels.append(view[position:end])
        elif kind == b"IEND":
            ended = True
            break
        elif kind in _PNG_KEEP and not (
            kind in (b"iCCP", b"eXIf") and length > _PNG_MAX_PROFILE
        ):
            before.append(view[position:end])
        position = end
    if not ended or not pixels:
        raise _invalid("The PNG is cut off.")
    end_chunk = struct.pack(">I", 0) + b"IEND" + b"\xaeB`\x82"
    return size, b"".join([PNG_SIGNATURE, *before, *pixels, end_chunk])


def _keep_jpeg_segment(marker, body):
    if marker in _JPEG_SOF or marker in _JPEG_TABLES:
        return True
    if marker == 0xE1:
        return body.startswith(b"Exif\x00\x00")
    if marker == 0xE2:
        # Colour profile. The other user of this marker lists further images.
        return body.startswith(b"ICC_PROFILE\x00")
    # Adobe's marker says how the colours are stored.
    return marker == 0xEE and body.startswith(b"Adobe")


def _strip_jpeg(data):
    """The size, and a copy without comments, thumbnails and further images."""
    size, kept = None, [b"\xff\xd8"]
    view = memoryview(data)
    position = 2
    while True:
        while position < len(data) and data[position] == 0xFF:
            position += 1
        if position + 3 > len(data) or data[position - 1] != 0xFF:
            raise _invalid("The JPEG header is damaged.")
        marker = data[position]
        (length,) = struct.unpack_from(">H", data, position + 1)
        end = position + 1 + length
        if length < 2 or end > len(data):
            raise _invalid("The JPEG is cut off.")
        body = bytes(view[position + 3 : end])
        if marker in _JPEG_OTHER_SOF:
            raise _invalid("This kind of JPEG is not supported.")
        if marker in _JPEG_SOF:
            if size is not None or len(body) < 6:
                raise _invalid("The JPEG header is damaged.")
            height, width = struct.unpack_from(">HH", body, 1)
            size = (width, height)
            _check_size(*size)
        if marker == 0xDA:
            break
        if _keep_jpeg_segment(marker, body):
            kept.append(b"\xff" + bytes(view[position:end]))
        position = end
    if size is None:
        raise _invalid("The JPEG header is damaged.")

    start = position - 1
    finish = _jpeg_end(data, end)
    return size, b"".join([*kept, view[start:finish]])


def _jpeg_end(data, position):
    """Just after the end marker of the first image."""
    scans = 1
    while True:
        position = data.find(b"\xff", position)
        if position < 0 or position + 1 >= len(data):
            raise _invalid("The JPEG is cut off.")
        marker = data[position + 1]
        if marker == 0xD9:
            return position + 2
        if marker == 0xFF:
            position += 1
            continue
        if marker == 0x00 or 0xD0 <= marker <= 0xD7:
            position += 2
            continue
        # A segment between scans: tables, or the header of the next scan.
        if marker == 0xDA:
            scans += 1
            if scans > _JPEG_MAX_SCANS:
                raise _invalid("The JPEG has too many scans.")
        elif marker in _JPEG_SOF or marker in _JPEG_OTHER_SOF:
            raise _invalid("The JPEG header is damaged.")
        if position + 4 > len(data):
            raise _invalid("The JPEG is cut off.")
        (length,) = struct.unpack_from(">H", data, position + 2)
        position += 2 + max(length, 2)


class _Clock:
    def __init__(self, seconds):
        self.deadline = time.monotonic() + seconds

    def check(self):
        if time.monotonic() > self.deadline:
            raise _too_large("The picture takes too long to process.")


class _TimedReader(io.BytesIO):
    """Checks the clock on every read, so a slow decode stops while it runs."""

    def __init__(self, data, clock):
        super().__init__(data)
        self._clock = clock

    def read(self, size=-1):
        self._clock.check()
        return super().read(size)


def _to_srgb(image):
    profile = image.info.get("icc_profile")
    has_alpha = image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info
    if image.mode.startswith("I;16") or image.mode == "I":
        # 16-bit grey: keep the upper half instead of clipping to white.
        image = image.convert("I").point(lambda value: value / 256).convert("L")
        profile = None
    if profile and image.mode in ("RGB", "RGBA", "CMYK", "L"):
        try:
            source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            target = "RGBA" if image.mode == "RGBA" else "RGB"
            converted = ImageCms.profileToProfile(
                image, source, ImageCms.createProfile("sRGB"), outputMode=target
            )
            return converted if converted is not None else image
        except (ImageCms.PyCMSError, OSError, ValueError, TypeError):
            # A damaged profile: the numbers are still the best guess.
            pass
    if has_alpha:
        return image if image.mode == "RGBA" else image.convert("RGBA")
    return image if image.mode in ("RGB", "L") else image.convert("RGB")


def _drop_hidden_colours(image):
    """Fully transparent pixels can still carry the colours somebody erased."""
    if image.mode != "RGBA":
        return image
    alpha = image.getchannel("A")
    if alpha.getextrema()[0] == 0:
        # In place: a second copy of a large picture would need 48 MB.
        image.paste((0, 0, 0, 0), mask=alpha.point([255] + [0] * 255))
    return image


def _redraw(stripped, name, size, clock):
    try:
        with Image.open(_TimedReader(stripped, clock), formats=[name]) as image:
            if image.size != size:
                raise _invalid("The picture's header contradicts itself.")
            image.decodermaxblock = _READ_STEP
            image.load()
            clock.check()
            ImageOps.exif_transpose(image, in_place=True)
            clock.check()
            redrawn = _to_srgb(image)
            clock.check()
            if name == "PNG":
                redrawn = _drop_hidden_colours(redrawn)
            elif redrawn.mode == "RGBA":
                redrawn = redrawn.convert("RGB")
            # Whatever Pillow would copy into the new file lives here.
            redrawn.info = {}
            clock.check()
            out = io.BytesIO()
            if name == "PNG":
                redrawn.save(out, "PNG", compress_level=4)
            else:
                redrawn.save(out, "JPEG", quality=90)
            clock.check()
            return out.getvalue(), redrawn.size
    except _Refused:
        raise
    except MemoryError:
        raise ApiError(Code.BUSY, retry_after=10) from None
    except Exception:  # noqa: BLE001
        # Pillow raises many types for damaged files; all mean the same here.
        raise _invalid("The picture is damaged.") from None


def clean(data, part):
    """Check one uploaded picture and return the version to store.

    `part` names the picture in the answer when it is refused.
    """
    try:
        if len(data) > limits.MAX_PICTURE_BYTES:
            raise _too_large(f"Over {limits.MAX_PICTURE_BYTES} bytes.")
        if data.startswith(PNG_SIGNATURE):
            name, mime, extension = "PNG", "image/png", "png"
            strip = _strip_png
        elif data.startswith(JPEG_SIGNATURE):
            name, mime, extension = "JPEG", "image/jpeg", "jpg"
            strip = _strip_jpeg
        else:
            raise _invalid("Only PNG and JPEG pictures are accepted.")

        if not _decoding.acquire(timeout=limits.PICTURE_QUEUE_SECONDS):
            raise ApiError(Code.BUSY, retry_after=10)
        try:
            # Also a copy, so only for the one whose turn it is.
            size, stripped = strip(data)
            pixels, (width, height) = _redraw(
                stripped, name, size, _Clock(limits.PICTURE_SECONDS)
            )
        finally:
            _decoding.release()
    except _Refused as refused:
        raise ApiError(refused.code, refused.detail, picture=part) from None
    return CleanPicture(pixels, mime, extension, width, height)


def store(report, position, wanted, picture, stored):
    """Save the file and its row. `stored` collects files to remove on failure."""
    row = Picture(
        report=report,
        position=position,
        origin=wanted.origin,
        hidden=wanted.hidden,
        mime=picture.mime,
        extension=picture.extension,
        width=picture.width,
        height=picture.height,
        size=len(picture.data),
    )
    row.file.save("", ContentFile(picture.data), save=False)
    stored.append(row.file)
    row.save(force_insert=True)
    return row
