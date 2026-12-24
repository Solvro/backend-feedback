import logging
import os

from django.conf import settings
from django.core.files.storage import FileSystemStorage

logger = logging.getLogger(__name__)


def discard(storage, name):
    """Delete a file whose row is gone, or say in the log that it is still there.

    One file that cannot be deleted must not stop anything else. The hourly tidying
    tries again, because it looks for files without a row.
    """
    try:
        storage.delete(name)
    except OSError as error:
        logger.error("A picture could not be deleted: %s", type(error).__name__)
        return False
    return True


class PrivateFileSystemStorage(FileSystemStorage):
    """Local storage for report files. It has no URL: files are served by views.

    The location is read from settings on every use, so it can be changed at
    run time (tests point it at a temporary directory).
    """

    def __init__(self, **kwargs):
        kwargs.pop("location", None)
        kwargs["base_url"] = None
        super().__init__(**kwargs)

    @property
    def base_location(self):
        return str(settings.PRIVATE_MEDIA_ROOT)

    @property
    def location(self):
        return os.path.abspath(self.base_location)

    def _save(self, name, content):
        try:
            return super()._save(name, content)
        except BaseException:
            # A full disk leaves the first part of the file. Names are random, so
            # this is never somebody else's.
            discard(self, name)
            raise

    def url(self, name):
        raise ValueError("Report files are private and have no URL.")
