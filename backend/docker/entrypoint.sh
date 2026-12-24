#!/bin/sh
# web: the website and the API. work: the queue and the purge. Anything else is run as it is.
set -eu

case "${1:-web}" in
web)
    python manage.py preflight
    python manage.py migrate --noinput
    python manage.py createcachetable
    # The access log has neither client addresses nor query strings.
    exec gunicorn backend_solvro_feedback.wsgi:application \
        --bind 0.0.0.0:8000 \
        --worker-class backend_solvro_feedback.server.Worker \
        --workers "${WEB_WORKERS:-2}" --threads "${WEB_THREADS:-20}" --keep-alive 0 \
        --timeout 60 --graceful-timeout 30 \
        --max-requests 2000 --max-requests-jitter 200 \
        --worker-tmp-dir /tmp --no-control-socket \
        --access-logfile - --access-logformat '%(t)s %(m)s %(U)s %(s)s %(b)s %(M)sms'
    ;;
work)
    python manage.py preflight
    exec python manage.py work
    ;;
*)
    exec "$@"
    ;;
esac
