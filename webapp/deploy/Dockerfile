# Job search dashboard image.
#
# Build context is the REPO ROOT, not webapp/ — the salary lookup tool lives at
# the root and ships with the app:
#   docker build -f webapp/deploy/Dockerfile -t jobsearch-webapp .
#
# No dependency install step: the app has zero runtime dependencies, so the
# image is the Bun runtime plus source. Personal data is never baked in — it
# arrives as a mounted volume at JOBSEARCH_ROOT (see .dockerignore, which
# allowlists what may enter the context).

FROM oven/bun:1.3-alpine

# python3 for salary_lookup.py. Without it the salary panel reports itself as
# unavailable rather than failing, but the feature is cheap enough to keep.
RUN apk add --no-cache python3

WORKDIR /app

# Source only — copied as root, run as the image's unprivileged `bun` user.
COPY webapp/package.json webapp/tsconfig.json ./webapp/
COPY webapp/src ./webapp/src
COPY webapp/public ./webapp/public
COPY webapp/sample-data ./webapp/sample-data
COPY salary_lookup.py ./salary_lookup.py

ENV HOST=0.0.0.0 \
    PORT=4317 \
    JOBSEARCH_ROOT=/data \
    NODE_ENV=production

# The workspace volume mounts here. Created so the container still starts (and
# reports an empty workspace) when nothing is mounted.
RUN mkdir -p /data && chown bun:bun /data
VOLUME ["/data"]

USER bun
EXPOSE 4317

# Liveness only: /healthz is the one route that needs no session.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O- http://127.0.0.1:4317/healthz || exit 1

CMD ["bun", "run", "webapp/src/server.ts"]
