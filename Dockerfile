# syntax=docker/dockerfile:1
# One image: builds the React app, then runs FastAPI, which serves both the API (/api)
# and the built app on port 8000. Put an HTTPS reverse proxy (deploy/Caddyfile) in front.
#
#   docker build -t field-attendance .

# ---------- frontend build ----------
FROM node:22-bookworm-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
# Same-origin by default; set to a full URL only if the API is hosted elsewhere.
ARG VITE_API_BASE_URL=/api
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN npx vite build

# ---------- backend runtime ----------
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1
# OpenCV (used by DeepFace) needs these system libraries.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend
COPY backend/requirements.txt backend/requirements-face.txt ./
RUN pip install -r requirements.txt -r requirements-face.txt

COPY backend/app ./app
COPY scripts /app/scripts
COPY --from=frontend /app/frontend/dist /app/frontend/dist

# Run as an unprivileged user. /data holds employee photos (mount a persistent volume);
# /home/app/.deepface caches the face model (~95 MB) between restarts.
RUN useradd --create-home --uid 10001 app \
    && mkdir -p /data/uploads /home/app/.deepface \
    && chown -R app:app /data /home/app
USER app

ENV SERVE_FRONTEND_DIR=/app/frontend/dist \
    UPLOAD_DIR=/data/uploads \
    DEEPFACE_HOME=/home/app

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD python -c "import json,sys,urllib.request; r=json.load(urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)); sys.exit(0 if r['database']=='ok' else 1)"

# --proxy-headers makes rate limiting see the real client IP behind the reverse proxy.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
