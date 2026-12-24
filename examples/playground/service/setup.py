"""Applications and accounts for the test. Runs inside `manage.py shell`."""

import json
import os
from datetime import timedelta
from types import SimpleNamespace

from django.utils import timezone

from applications.models import Application
from reports import limits, network
from reports.models import AddressMinute
from users.models import User

site = os.environ["TEST_SITE"]
port = site.rsplit(":", 1)[1]
common = {
    "github_repo": "Solvro/example",
    "github_labels": ["feedback"],
    "page_routes": ["/quiz/[quizId]"],
    "allowed_origins": [site],
}
wanted = {
    "main": {"preview_origin_pattern": f"http://pr-{{pr}}.localhost:{port}"},
    "direct": {
        "preview_origin_pattern": f"http://now-{{pr}}.localhost:{port}",
        "pr_mode": "auto",
    },
    "ideas": {"accepts_kinds": ["idea", "question"]},
    "paused": {"is_active": False},
    "elsewhere": {"allowed_origins": ["https://elsewhere.example"]},
}
apps = {}
moderator = User.objects.create_user("moderator@solvro.pl", os.environ["TEST_PASSWORD"], is_active=True)
for name, settings in wanted.items():
    app = Application(name=f"Test {name}", code=name, **{**common, **settings})
    app.full_clean()
    app.save()
    app.moderators.add(moderator)
    apps[name] = str(app.pk)

# An address that has already used up its hour.
flood = SimpleNamespace(
    META={"HTTP_X_FORWARDED_FOR": "203.0.113.9", "REMOTE_ADDR": "127.0.0.1"}
)
AddressMinute.objects.create(
    ip_hash=network.address_hash(flood),
    minute=timezone.now().replace(second=0, microsecond=0) - timedelta(minutes=30),
    count=limits.REFUSE_PER_ADDRESS_HOUR,
)
print("APPS=" + json.dumps(apps))
