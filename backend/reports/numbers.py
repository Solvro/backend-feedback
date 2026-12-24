"""Report numbers such as SF-7K3QM2XA9D: random, public, and open nothing."""

import re
import secrets

# Without look-alikes: 0 O, 1 I L, 2 Z, 5 S, 8 B, U V.
ALPHABET = "234679ACDEFGHJKMNPQRTVWXY"
PREFIX = "SF-"
LENGTH = 10
PATTERN = re.compile(rf"{PREFIX}[{ALPHABET}]{{{LENGTH}}}")


def new_number():
    return PREFIX + "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
