# One container for the whole platform, APEX ONE and Chromium included (linux/amd64).
#   docker build --platform linux/amd64 -f deploy/Dockerfile \
#     --build-context apexone=$HOME/.apex-opportunity-intelligence/apex-one -t apex-intelligence .
# The image contains APEX ONE's proprietary code: keep it in a private registry.
FROM node:22-bookworm-slim AS app
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --silent
COPY src src
COPY test test
RUN npm run -s build && npm prune --omit=dev --silent

FROM python:3.13-slim-bookworm
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-core tini libatomic1 && rm -rf /var/lib/apt/lists/*
COPY --from=app /usr/local/bin/node /usr/local/bin/node
COPY --from=apexone . /opt/apex-one
RUN rm -rf /opt/apex-one/.venv /opt/apex-one/.git \
 && python -m venv /opt/apex-one/.venv \
 && /opt/apex-one/.venv/bin/pip install -q -e /opt/apex-one \
 && /opt/apex-one/.venv/bin/playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=app /app/node_modules node_modules
COPY --from=app /app/dist dist
COPY package.json ./
COPY public public
COPY tools tools
RUN useradd --system --uid 10001 apex && mkdir /data && chown apex /data
USER apex
# /data is the only folder that must survive a redeploy
ENV APEX_HOME=/data APEX_KEY_FILE=/data/vault.key APEX_ONE_HOME=/opt/apex-one APEX_BIND=0.0.0.0 APEX_PORT=4817
EXPOSE 4817
ENTRYPOINT ["tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "--max-old-space-size=384", "dist/src/main.js", "run"]
