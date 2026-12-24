"""How to add the widget to a website, for the start page and the setup page."""

import json


def plain_setup(service_url, app_key):
    return f"""\
import {{ startFeedback }} from "@solvro/feedback";

startFeedback({{
  service: {json.dumps(service_url)},
  app: {json.dumps(str(app_key), ensure_ascii=False)},
}});"""


def react_setup(service_url, app_key):
    return f"""\
import {{ FeedbackProvider }} from "@solvro/feedback/react";

<FeedbackProvider
  service={json.dumps(service_url)}
  app={json.dumps(str(app_key), ensure_ascii=False)}
>
  {{children}}
</FeedbackProvider>"""
