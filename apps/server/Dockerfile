FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm --filter @app/root --filter @app/server... --filter @app/web... install --frozen-lockfile
RUN pnpm exec turbo run build --filter @app/server... --filter @app/web
RUN pnpm deploy --filter @app/server --prod /deploy && cp -r apps/web/dist /deploy/web

FROM node:24-slim
ENV NODE_ENV=production WEB_DIR=/app/web
WORKDIR /app
COPY --from=build /deploy ./
RUN printf '#!/bin/sh\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/yana && chmod +x /usr/local/bin/yana
# The files volume: a new volume takes this folder's owner, so the server can write to it.
RUN mkdir -p /data/files && chown 1000:1000 /data/files
USER 1000:1000
EXPOSE 3000
CMD ["node", "dist/main.js"]
