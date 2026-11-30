# Build context is the repo root: docker build -f web/Dockerfile -t tidepool-web .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY api/package.json api/
COPY web/package.json web/
COPY cli/package.json cli/
RUN npm ci -w web --include-workspace-root
COPY web/ web/
RUN npm run build -w web

FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
ENV API_UPSTREAM=http://api:3000 NGINX_ENVSUBST_FILTER=API_UPSTREAM
COPY web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:80/healthz || exit 1
