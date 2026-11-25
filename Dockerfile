# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:24-alpine
ARG PACKAGER_IMAGE=alpine:3.22
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.29-alpine
ARG CADDY_IMAGE=caddy:2-alpine

# Install on the builder's native architecture; no target emulation is needed.
FROM --platform=${BUILDPLATFORM} ${NODE_IMAGE} AS prepare
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# Next.js emits a fully static site into build/ (see next.config.ts).
FROM --platform=${BUILDPLATFORM} ${NODE_IMAGE} AS build
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=prepare /app/node_modules ./node_modules
COPY . .
RUN npm run build && test -f build/index.html

# Assemble runtime inputs on the native platform as well.
FROM --platform=${BUILDPLATFORM} ${PACKAGER_IMAGE} AS packager
WORKDIR /out
COPY --from=build /app/build ./site
COPY docker/nginx ./nginx
COPY docker/caddy ./caddy
RUN chmod -R a=rX /out

# Default runtime: unprivileged nginx on the requested target platform.
FROM ${NGINX_IMAGE} AS nginx
COPY --from=packager /out/site/ /srv/
COPY --from=packager /out/nginx/ /etc/nginx/
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
CMD ["nginx", "-g", "daemon off;"]

# Optional runtime: Caddy with environment-templated HTTP/Automatic HTTPS.
FROM ${CADDY_IMAGE} AS caddy
COPY --from=packager /out/site/ /srv/
COPY --from=packager /out/caddy/ /etc/caddy/
ENV SITE_ROOT=/srv \
    CADDY_HOSTNAME=:8080
EXPOSE 8080 80 443 443/udp
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]

# `docker build .` uses nginx; `--target caddy` selects Caddy instead.
FROM nginx AS final
