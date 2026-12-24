import errno
import io
import os
import struct
import time
import tracemalloc
import zlib
from datetime import timedelta
from unittest.mock import patch

from django.test import SimpleTestCase
from django.urls import reverse
from django.utils import timezone
from PIL import Image, ImageCms, PngImagePlugin

from reports import limits, pictures, retention, uploads
from reports.errors import ApiError, Code
from reports.models import Picture, Report
from users.models import User

from .base import ORIGIN, ServiceTestCase, picture_bytes

PNG = b"\x89PNG\r\n\x1a\n"


def chunk(kind, data=b""):
    return (
        struct.pack(">I", len(data))
        + kind
        + data
        + struct.pack(">I", zlib.crc32(kind + data))
    )


def png_chunks(data):
    position, kinds = 8, []
    while position < len(data):
        (length,) = struct.unpack_from(">I", data, position)
        kinds.append(data[position + 4 : position + 8])
        position += 12 + length
    return kinds


def jpeg_markers(data):
    position, markers = 2, []
    while data[position + 1] != 0xDA:
        markers.append(data[position + 1])
        position += 2 + struct.unpack_from(">H", data, position + 2)[0]
    return markers


def grey_png(width, height):
    """A valid picture of any size, without making the pixels in memory."""
    rows = zlib.compressobj(9)
    data = b"".join(rows.compress(bytes(width + 1)) for _ in range(height))
    header = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return (
        PNG
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", data + rows.flush())
        + chunk(b"IEND")
    )


class CleanTests(SimpleTestCase):
    def refused(self, data, code=Code.PICTURE_INVALID):
        with self.assertRaises(ApiError) as caught:
            pictures.clean(data, "p2")
        self.assertEqual(caught.exception.code, code)
        self.assertEqual(caught.exception.picture, "p2")

    def test_a_photo_is_turned_upright_and_loses_its_metadata(self):
        photo = Image.new("RGB", (40, 20), "blue")
        photo.paste("red", (0, 0, 20, 20))
        exif = Image.Exif()
        exif[0x0112] = 6  # Turn by 90 degrees to see it upright.
        exif[0x010F] = "SecretCamera"
        exif.get_ifd(0x8825)[2] = (51.0, 6.0, 27.0)
        out = io.BytesIO()
        photo.save(out, "JPEG", exif=exif, comment=b"secret comment", quality=95)
        sent = out.getvalue()
        self.assertIn(b"SecretCamera", sent)

        clean = pictures.clean(sent, "p1")
        self.assertEqual(
            (clean.mime, clean.width, clean.height), ("image/jpeg", 20, 40)
        )
        self.assertNotIn(b"Secret", clean.data)
        self.assertNotIn(b"secret", clean.data)
        # Only the file header, tables and the frame itself.
        self.assertLessEqual(
            set(jpeg_markers(clean.data)), {0xE0, 0xDB, 0xC0, 0xC2, 0xC4}
        )
        with Image.open(io.BytesIO(clean.data)) as image:
            self.assertEqual(dict(image.getexif()), {})
            red = image.convert("RGB").getpixel((10, 5))
            blue = image.convert("RGB").getpixel((10, 35))
        self.assertGreater(red[0], 200)
        self.assertGreater(blue[2], 200)

    def test_a_png_keeps_only_pixels(self):
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "secret")
        info.add_itxt("XML:com.adobe.xmp", "secret")
        exif = Image.Exif()
        exif[0x0112] = 3
        profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        sent = picture_bytes(pnginfo=info, exif=exif, dpi=(72, 72), icc_profile=profile)
        clean = pictures.clean(sent + b"secret appended bytes", "p1")
        self.assertEqual(set(png_chunks(clean.data)), {b"IHDR", b"IDAT", b"IEND"})
        self.assertNotIn(b"secret", clean.data)

    def test_colours_are_converted_to_srgb(self):
        profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("LAB")).tobytes()
        # An RGB picture whose profile cannot apply is kept as it is.
        plain = picture_bytes(colour=(10, 200, 30), icc_profile=profile)
        with Image.open(io.BytesIO(pictures.clean(plain, "p1").data)) as image:
            self.assertEqual(image.getpixel((0, 0)), (10, 200, 30))
        damaged = picture_bytes(colour=(10, 200, 30), icc_profile=b"not a profile")
        with Image.open(io.BytesIO(pictures.clean(damaged, "p1").data)) as image:
            self.assertEqual(image.getpixel((0, 0)), (10, 200, 30))

    def test_every_colour_mode(self):
        for mode, form in (
            ("1", "PNG"),
            ("L", "PNG"),
            ("P", "PNG"),
            ("LA", "PNG"),
            ("RGBA", "PNG"),
            ("I;16", "PNG"),
            ("CMYK", "JPEG"),
            ("L", "JPEG"),
        ):
            with self.subTest(mode=mode, form=form):
                sent = picture_bytes(colour=None, mode=mode, form=form)
                clean = pictures.clean(sent, "p1")
                self.assertEqual((clean.width, clean.height), (8, 6))
        grey = picture_bytes(colour=0x9C40, mode="I;16")
        with Image.open(io.BytesIO(pictures.clean(grey, "p1").data)) as image:
            self.assertEqual(image.getpixel((0, 0)), 0x9C)

    def test_erased_pixels_do_not_keep_their_colours(self):
        image = Image.new("RGBA", (4, 1), (200, 10, 10, 255))
        image.putpixel((0, 0), (12, 34, 56, 0))
        out = io.BytesIO()
        image.save(out, "PNG")
        with Image.open(io.BytesIO(pictures.clean(out.getvalue(), "p").data)) as kept:
            self.assertEqual(kept.getpixel((0, 0)), (0, 0, 0, 0))
            self.assertEqual(kept.getpixel((1, 0)), (200, 10, 10, 255))

    def test_things_that_are_not_pictures(self):
        png, jpeg = picture_bytes((64, 64)), picture_bytes((64, 64), form="JPEG")
        for name, data in {
            "text": b"just some text",
            "empty": b"",
            "junk after the PNG signature": PNG + b"\x07" * 400,
            "junk after the JPEG signature": b"\xff\xd8\xff" + b"\x07" * 400,
            "cut PNG": png[: len(png) // 2],
            "PNG without its end": png[:-12],
            "cut JPEG": jpeg[: len(jpeg) // 2],
            "JPEG without its end": jpeg[:-2],
            "SVG": b'<svg xmlns="http://www.w3.org/2000/svg"/>',
            "GIF": picture_bytes(form="GIF", mode="P", colour=1),
            "WebP": picture_bytes(form="WEBP"),
            "broken pixels": png.replace(png[60:80], b"\x00" * 20),
        }.items():
            with self.subTest(name=name):
                self.refused(data)

    def test_the_declared_type_does_not_matter(self):
        # base.send always declares image/png.
        clean = pictures.clean(picture_bytes(form="JPEG"), "p1")
        self.assertEqual((clean.mime, clean.extension), ("image/jpeg", "jpg"))

    def test_a_small_file_with_huge_dimensions_is_refused_at_once(self):
        header = struct.pack(">IIBBBBB", 30_000, 30_000, 8, 6, 0, 0, 0)
        bomb = (
            PNG
            + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(bytes(100_000)))
            + chunk(b"IEND")
        )
        jpeg = bytearray(picture_bytes(form="JPEG"))
        frame = jpeg.index(b"\xff\xc0")
        jpeg[frame + 5 : frame + 9] = struct.pack(">HH", 30_000, 30_000)
        for name, data in (("PNG", bomb), ("JPEG", bytes(jpeg))):
            with self.subTest(name=name):
                tracemalloc.start()
                started = time.perf_counter()
                self.refused(data, Code.PICTURE_TOO_LARGE)
                elapsed = time.perf_counter() - started
                _, peak = tracemalloc.get_traced_memory()
                tracemalloc.stop()
                self.assertLess(elapsed, 0.1)
                self.assertLess(peak, 10 * limits.MB)

    def test_the_pixel_limit_is_exact(self):
        self.assertEqual(pictures.clean(grey_png(4000, 3000), "p").height, 3000)
        self.refused(grey_png(4000, 3001), Code.PICTURE_TOO_LARGE)
        self.assertEqual(pictures.clean(grey_png(4096, 100), "p").width, 4096)
        self.refused(grey_png(4097, 100), Code.PICTURE_TOO_LARGE)

    def test_an_animation_costs_as_much_as_its_first_image(self):
        still = picture_bytes((600, 400))
        head, frames = still.index(b"IDAT") - 4, []
        control = struct.pack(">IIIIIHHBB", 0, 600, 400, 0, 0, 1, 10, 0, 0)
        pixels = still[head + 8 : still.index(b"IEND") - 8]
        for number in range(1, 1000):
            frames.append(chunk(b"fcTL", struct.pack(">I", number * 2) + control[4:]))
            frames.append(chunk(b"fdAT", struct.pack(">I", number * 2 + 1) + pixels))
        animated = (
            still[:head]
            + chunk(b"acTL", struct.pack(">II", 1000, 0))
            + chunk(b"fcTL", control)
            + still[head:-12]
            + b"".join(frames)
            + chunk(b"IEND")
        )
        with Image.open(io.BytesIO(animated)) as image:
            self.assertEqual(image.n_frames, 1000)
        with patch("reports.pictures._redraw", wraps=pictures._redraw) as redraw:
            clean = pictures.clean(animated, "p1")
        # What is decoded is byte for byte the still picture.
        self.assertEqual(redraw.call_args.args[0], still)
        self.assertEqual(clean.data, pictures.clean(still, "p1").data)

    def test_a_jpeg_with_endless_scans_is_refused(self):
        progressive = picture_bytes((64, 64), form="JPEG", progressive=True)
        self.assertEqual(pictures.clean(progressive, "p1").width, 64)
        start = progressive.rindex(b"\xff\xda")
        endless = progressive[:-2] + progressive[start:-2] * 500 + b"\xff\xd9"
        self.refused(endless)

    def test_a_slow_picture_is_stopped(self):
        started = time.monotonic()
        with patch.object(limits, "PICTURE_SECONDS", -1):
            self.refused(picture_bytes(), Code.PICTURE_TOO_LARGE)
        self.assertLess(time.monotonic() - started, 1)
        self.assertFalse(pictures._decoding.locked())

    def test_one_picture_at_a_time(self):
        with (
            pictures._decoding,
            patch.object(limits, "PICTURE_QUEUE_SECONDS", 0.01),
            self.assertRaises(ApiError) as caught,
        ):
            pictures.clean(picture_bytes(), "p1")
        self.assertEqual(caught.exception.code, Code.BUSY)
        self.assertIsNotNone(caught.exception.retry_after)


class UploadTests(ServiceTestCase):
    def test_a_refused_picture_is_named_and_nothing_is_stored(self):
        cases = (
            (b"junk", "picture_invalid", 400),
            (b"\x89PNG" + b"x" * limits.MAX_PICTURE_BYTES, "picture_too_large", 413),
        )
        for content, code, status in cases:
            with self.subTest(code=code):
                response = self.send_with_pictures(picture_bytes(), content)
                self.assertRefused(response, code, status, picture="p2")
        self.assertFalse(Report.objects.exists())
        self.assertEqual(self.files(), [])

    def test_limits_for_the_whole_report(self):
        response = self.send_with_pictures(*[picture_bytes()] * 5)
        self.assertRefused(response, "too_many_pictures", 400)
        five = b"x" * limits.MAX_PICTURE_BYTES
        response = self.send_with_pictures(five, five, five, b"x")
        self.assertRefused(response, "report_too_large", 413)

    def test_a_missing_or_double_part(self):
        payload = self.payload(pictures=[{"part": "p1", "origin": "page"}])
        self.assertRefused(self.send(payload), "invalid_request", 400, picture="p1")
        payload = self.payload(pictures=[{"part": "p1", "origin": "page"}] * 2)
        response = self.send(payload, {"p1": picture_bytes()})
        self.assertRefused(response, "invalid_request", 400)
        for wrong in ({"part": "p1", "origin": "x"}, {"origin": "page"}, "p1"):
            response = self.send(self.payload(pictures=[wrong]), {"p1": b"x"})
            self.assertRefused(response, "invalid_request", 400)

    def test_a_request_over_the_limit_is_refused_without_reading_it(self):
        class Counting(io.BytesIO):
            taken = 0

            def read(self, *args):
                data = super().read(*args)
                Counting.taken += len(data)
                return data

        size = limits.MAX_REQUEST_BYTES + 1
        response = self.client.generic(
            "POST",
            self.url(),
            b"",
            content_type="multipart/form-data; boundary=x",
            headers={"Origin": ORIGIN},
            CONTENT_LENGTH=str(size),
        )
        self.assertRefused(response, "report_too_large", 413)

        # Without an honest length, reading stops one byte after the limit.
        stream = uploads._LimitedStream(Counting(bytes(size * 2)), size - 1)
        with self.assertRaises(ApiError) as caught:
            while stream.read(64 * limits.KB):
                pass
        self.assertEqual(caught.exception.code, Code.REPORT_TOO_LARGE)
        self.assertEqual(Counting.taken, size)

    def test_the_file_name_is_not_stored(self):
        self.assertEqual(self.send_with_pictures(picture_bytes()).status_code, 201)
        picture = Picture.objects.get()
        self.assertRegex(picture.file.name, r"^pictures/[0-9a-f]{32}\.png$")
        self.assertNotIn("IMG_2041", picture.file.name)


class ServingTests(ServiceTestCase):
    def setUp(self):
        super().setUp()
        sent = picture_bytes(form="JPEG", comment=b"secret")
        self.assertEqual(self.send_with_pictures(sent).status_code, 201)
        self.picture = Picture.objects.get()
        self.private = reverse("private_picture", args=[self.picture.pk])
        self.moderator = User.objects.create_user(
            email="mod@example.com", is_active=True
        )
        self.app.moderators.add(self.moderator)

    def body(self, response):
        return b"".join(response.streaming_content)

    def assertSafe(self, response):
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertIn("default-src 'none'", response["Content-Security-Policy"])
        self.assertEqual(response["Content-Type"], "image/jpeg")

    def test_only_moderators_of_the_application_see_a_private_picture(self):
        self.assertEqual(self.client.get(self.private).status_code, 302)
        other = User.objects.create_user(email="other@example.com", is_active=True)
        self.client.force_login(other)
        self.assertEqual(self.client.get(self.private).status_code, 404)
        self.client.force_login(self.moderator)
        response = self.client.get(self.private)
        self.assertEqual(response.status_code, 200)
        self.assertSafe(response)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertIn("private", response["Cache-Control"])
        self.assertNotIn(b"secret", self.body(response))

    def test_the_public_address_works_only_while_published(self):
        path = self.picture.public_url.removeprefix("http://127.0.0.1:8100")
        self.assertRegex(path, r"^/p/[0-9a-f]{48}\.jpg$")
        self.picture.ticked = True
        self.picture.save()
        self.assertEqual(self.client.get(path).status_code, 404)

        Picture.objects.update(published=True)
        response = self.client.get(path)
        self.assertEqual(response.status_code, 200)
        self.assertSafe(response)
        self.assertEqual(response["Cache-Control"], "public, max-age=3600")
        self.body(response)
        self.assertEqual(self.client.get(path[:-3] + "png").status_code, 404)

        Picture.objects.update(published=False)
        self.assertEqual(self.client.get(path).status_code, 404)

    def test_files_go_away_with_their_report(self):
        self.assertEqual(len(self.files()), 1)
        with self.captureOnCommitCallbacks(execute=True):
            Report.objects.all().delete()
        self.assertEqual(self.files(), [])
        self.assertEqual(self.send_with_pictures(picture_bytes()).status_code, 201)
        with self.captureOnCommitCallbacks(execute=True):
            self.app.delete()
        self.assertEqual(self.files(), [])

    def test_a_file_that_cannot_be_deleted_stops_nothing(self):
        broken = patch("os.remove", side_effect=PermissionError("secret-path"))
        Report.objects.update(created_at=timezone.now() - timedelta(days=400))
        with (
            broken,
            self.assertLogs("reports", "ERROR") as logs,
            self.captureOnCommitCallbacks(execute=True),
        ):
            self.assertEqual(retention.purge()[0], 1)
        self.assertNotIn("secret-path", str(logs.output))
        self.assertEqual(len(self.files()), 1)
        # A later run finds it, because it has no row any more.
        os.utime(self.files()[0], (0, 0))
        with broken, self.assertLogs("reports", "ERROR"):
            self.assertEqual(retention.purge(), (0, 0))
        self.assertEqual(retention.purge(), (0, 1))
        self.assertEqual(self.files(), [])


class FullDiskTests(ServiceTestCase):
    def test_no_part_of_a_picture_stays(self):
        calls = []

        def full(content, chunk_size=None):
            calls.append(len(self.files()))
            data = content.read()
            if len(calls) == 1:
                yield data
                return
            yield data[: len(data) // 2]
            calls.append(len(self.files()))
            raise OSError(errno.ENOSPC, "No space left on device")

        with patch("django.core.files.base.ContentFile.chunks", full, create=True):
            answer = self.send_with_pictures(picture_bytes(), picture_bytes())
        self.assertRefused(answer, "server_error", 500)
        # The second file was there when it failed.
        self.assertEqual(calls[-1], 2)
        self.assertEqual(self.files(), [])
        self.assertFalse(Report.objects.exists())
