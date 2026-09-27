# Charlie API. Build from the repository root:
#   docker build -f infra/docker/api.Dockerfile .
FROM python:3.12-slim
# Pick up OS security fixes published since the base image was built.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never PYTHONUNBUFFERED=1
WORKDIR /app

# Dependencies first, so code changes don't reinstall them.
COPY apps/api/pyproject.toml apps/api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY apps/api/ ./
RUN uv sync --frozen --no-dev

RUN useradd --system --uid 10001 charlie && mkdir -p /data/files && chown charlie /data/files
USER charlie
ENV PATH="/app/.venv/bin:$PATH" FILES_DIR=/data/files
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health/ready')"
# Behind Caddy and nginx on a private network: trust their forwarded headers.
CMD ["sh", "-c", "exec uvicorn charlie.main:app --host 0.0.0.0 --port 8000 --workers ${API_WORKERS:-2} --proxy-headers --forwarded-allow-ips='*'"]
