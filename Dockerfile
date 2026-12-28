# syntax=docker/dockerfile:1
# HomeNet Planner: one image, the Fastify server serves the built SPA.
# Network is used only at build time (npm registry); the running container makes no outbound calls.

# Build on the full image (ships python3/make/g++ for better-sqlite3's node-gyp build) and run on
# slim. Both are Debian bookworm, so the compiled native module is ABI-compatible.
ARG BUILD_IMAGE=node:22-bookworm
ARG RUNTIME_IMAGE=node:22-bookworm-slim
ARG GO_IMAGE=golang:1.24-bookworm

# Cross-build the monitoring agent (static binaries for Linux/Windows, amd64/arm64). The server
# serves them at /dl/agent/* so hosts on the LAN install from this server, never from the internet.
# Go cross-compiles every target itself, so this stage runs natively even in a multi-arch build.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS agent
ARG AGENT_VERSION=0.1.0
WORKDIR /agent
COPY agent/go.mod agent/go.sum ./
RUN go mod download
COPY agent/ ./
RUN make all VERSION=${AGENT_VERSION}

FROM ${BUILD_IMAGE} AS build
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY app/package.json app/
COPY server/package.json server/
COPY shared/package.json shared/
COPY sdk/package.json sdk/
COPY e2e/package.json e2e/
COPY desktop/package.json desktop/
RUN pnpm install --frozen-lockfile --filter '!@homenet/e2e' --filter '!@homenet/desktop'
COPY . .
RUN pnpm build \
 && pnpm --filter @homenet/server deploy --prod --legacy /out

FROM ${RUNTIME_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /out ./server
COPY --from=build /src/app/dist ./public
COPY --from=build /src/catalog ./catalog
COPY --from=build /src/extensions ./extensions
COPY --from=agent /agent/dist ./agent/dist
COPY --from=agent /agent/scripts ./agent/scripts
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
