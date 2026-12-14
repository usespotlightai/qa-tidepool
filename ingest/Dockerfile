FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip install .

RUN useradd --system --uid 10001 app \
    && mkdir /data \
    && chown app /data

ENV INGEST_PORT=8080 \
    INGEST_DB_PATH=/data/ingest.sqlite

USER app
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD ["python", "-c", "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:%s/healthz'%os.environ.get('INGEST_PORT','8080'),timeout=3)"]

# TIDEPOOL_API_URL is required and has no default; ingest exits at startup if it is missing or lacks an http(s):// scheme.
CMD ["python", "-m", "ingest"]
