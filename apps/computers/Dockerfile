FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 TURBO_TELEMETRY_DISABLED=1
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm --filter @app/root --filter @app/computers... install --frozen-lockfile
RUN pnpm exec turbo run build --filter @app/computers... && pnpm deploy --filter @app/computers --prod /deploy \
  && cp LICENSE NOTICE THIRD_PARTY_NOTICES.txt /deploy/

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /deploy ./
# Root in this container, which holds Docker's socket: the socket's owner decides who may use it.
EXPOSE 4000
CMD ["node", "dist/main.js"]
