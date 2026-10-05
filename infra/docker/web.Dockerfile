# Charlie web app: built with Vite, served by nginx (non-root), which also
# proxies /api.   docker build -f infra/docker/web.Dockerfile .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/ui/package.json packages/ui/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile
COPY apps/web apps/web
COPY packages/ui packages/ui
# Mount point in the browser: "/" by default, "/charlie/" when a reverse proxy
# serves Charlie under a path. Inside the container it is always served at /.
ARG CHARLIE_BASE_PATH=/
# Clerk sign-in: empty for dev login / SSO. Must be the API's CLERK_PUBLISHABLE_KEY.
ARG VITE_CLERK_PUBLISHABLE_KEY=
ARG VITE_CLERK_PROXY_URL=
RUN CHARLIE_BASE_PATH=$CHARLIE_BASE_PATH VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY \
    VITE_CLERK_PROXY_URL=$VITE_CLERK_PROXY_URL \
    pnpm --filter @charlie/web build
# The CSP allows Clerk's hosts only when this build uses Clerk.
COPY infra/docker/nginx.conf infra/docker/csp.mjs infra/docker/
RUN VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY \
    node infra/docker/csp.mjs infra/docker/nginx.conf > /repo/nginx.conf

FROM nginxinc/nginx-unprivileged:1.30-alpine
# Pick up OS security fixes published since the base image was built.
USER root
RUN apk upgrade --no-cache
USER nginx
COPY --from=build /repo/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1
