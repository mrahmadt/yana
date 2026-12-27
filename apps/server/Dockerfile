FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm --filter @app/root --filter @app/server... --filter @app/web... install --frozen-lockfile
RUN pnpm exec turbo run build --filter @app/server... --filter @app/web
RUN pnpm deploy --filter @app/server --prod /deploy && cp -r apps/web/dist /deploy/web \
  && cp -r brand/assistants/png-small /deploy/kites \
  && cp LICENSE NOTICE THIRD_PARTY_NOTICES.txt /deploy/

FROM node:24-slim
ENV NODE_ENV=production WEB_DIR=/app/web KITES_DIR=/app/kites
WORKDIR /app
COPY --from=build /deploy ./
RUN printf '#!/bin/sh\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/yana && chmod +x /usr/local/bin/yana
# Backups are written with pg_dump, which must not be older than the database in compose.yaml: from PostgreSQL's own
# packages, checked with their key.
COPY apps/server/postgresql.asc /usr/share/keyrings/postgresql.asc
RUN chmod 644 /usr/share/keyrings/postgresql.asc && . /etc/os-release \
  && echo "deb [signed-by=/usr/share/keyrings/postgresql.asc] http://apt.postgresql.org/pub/repos/apt $VERSION_CODENAME-pgdg main" > /etc/apt/sources.list.d/postgresql.list \
  && apt-get update && apt-get install -y --no-install-recommends postgresql-client-18 && rm -rf /var/lib/apt/lists/*
# The files volume: a new volume takes this folder's owner, so the server can write to it. Backups go to a folder of
# the machine, whose owner ./install.sh sets.
RUN mkdir -p /data/files /data/backups && chown 1000:1000 /data/files /data/backups
# Last, so that a new commit keeps the layers above.
ARG YANA_COMMIT=
ENV YANA_COMMIT=$YANA_COMMIT
USER 1000:1000
EXPOSE 3000 3443
CMD ["node", "dist/main.js"]
