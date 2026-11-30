# Build context is the repo root: docker build -f api/Dockerfile -t tidepool-api .
FROM node:22-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# npm ci validates every workspace in the lockfile, so all manifests are needed.
COPY package.json package-lock.json ./
COPY api/package.json api/
COPY web/package.json web/
COPY cli/package.json cli/

FROM base AS build
RUN npm ci -w api --include-workspace-root
COPY api/ api/
RUN npx tsc -p api/tsconfig.build.json

FROM base AS prod-deps
# better-sqlite3 is compiled here, with the toolchain from the base stage.
RUN npm ci -w api --include-workspace-root --omit=dev

FROM node:22-slim AS runtime
ENV NODE_ENV=production PORT=3000 DB_PATH=/data/tidepool.sqlite
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
# src/version.ts reads ../package.json relative to dist/
COPY --from=build /app/api/package.json api/package.json
COPY --from=build /app/api/dist api/dist
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
WORKDIR /app/api
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node","dist/index.js"]
