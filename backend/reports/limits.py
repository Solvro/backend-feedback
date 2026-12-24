"""Every limit of the public API in one place.

The widget reads the ones it has to respect from `GET /config`.
"""

KB = 1024
MB = 1024 * 1024

MAX_MESSAGE_LENGTH = 10_000
MAX_REPORT_JSON_BYTES = 128 * KB
MAX_URL_LENGTH = 2048
MAX_ROUTE_LENGTH = 200
MAX_PAGE_TITLE_LENGTH = 300
MAX_RELEASE_LENGTH = 64

MAX_SPOTS = 8
MAX_SPOT_TEXT = 200
MAX_SPOT_HOOK = 100

MAX_PICTURES = 4
MAX_PICTURE_BYTES = 5 * MB
MAX_PICTURES_BYTES = 15 * MB
MAX_REQUEST_BYTES = 16 * MB
MAX_PICTURE_SIDE = 4096
MAX_PICTURE_PIXELS = 12_000_000
PICTURE_SECONDS = 5
# How long a request waits for its turn to decode before answering "busy".
PICTURE_QUEUE_SECONDS = 10

MAX_DETAILS_BYTES = 16 * KB
MAX_DETAIL_ERRORS = 20
MAX_DETAIL_VALUES = 20
MAX_ERROR_MESSAGE = 300
MAX_VALUE_TEXT = 200

# Above this, reports from one address are stored but set aside.
USUAL_PER_ADDRESS_HOUR = 60
# Only above this are requests from one address refused.
REFUSE_PER_ADDRESS_HOUR = 600
# Above this, further reports of one application are set aside. Several times
# the limit of one address, so that no single address can reach it.
USUAL_PER_APPLICATION_HOUR = 300
USUAL_ADDRESSES_IN_TEXT = 5
# Above this, further reports to one pull request wait for a moderator.
DIRECT_PER_PULL_REQUEST_HOUR = 20
# The same for one address, and for all pull requests of one application together:
# somebody can make up a report for every open one.
DIRECT_PER_ADDRESS_HOUR = 10
DIRECT_PER_APPLICATION_HOUR = 60

# Earlier versions that one corrected report may name.
MAX_REPLACED = 10
# Wrong receipts from one address in ten minutes, before it has to wait.
WRONG_RECEIPTS = 20


def public_limits():
    return {
        "message_length": MAX_MESSAGE_LENGTH,
        "pictures": MAX_PICTURES,
        "picture_bytes": MAX_PICTURE_BYTES,
        "pictures_bytes": MAX_PICTURES_BYTES,
        "picture_pixels": MAX_PICTURE_PIXELS,
        "picture_side": MAX_PICTURE_SIDE,
        "spots": MAX_SPOTS,
    }
