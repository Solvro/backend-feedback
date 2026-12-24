FROM python:3.13-slim

# MALLOC_*: memory of a finished picture goes back to the system at once.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MALLOC_ARENA_MAX=2 \
    MALLOC_MMAP_THRESHOLD_=262144 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .
RUN python manage.py collectstatic --noinput \
    && groupadd --gid 10001 feedback \
    && useradd --uid 10001 --gid feedback --no-create-home --shell /usr/sbin/nologin feedback \
    && install -d -o feedback -g feedback /data/media

ENV DB_ENGINE=django.db.backends.postgresql \
    CACHE_BACKEND=db \
    PRIVATE_MEDIA_ROOT=/data/media \
    WORKER_HEARTBEAT=/tmp/worker-alive

USER 10001:10001
VOLUME /data/media
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD ["python", "docker/health.py"]

ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["web"]
