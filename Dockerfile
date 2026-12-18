# syntax=docker/dockerfile:1
# HomeNet Planner: one image, the Fastify server serves the built SPA.
# Network is used only at build time (npm registry); the running container makes no outbound calls.

# Build on the full image (ships python3/make/g++ for better-sqlite3's node-gyp build) and run on
# slim. Both are Debian bookworm, so the compiled native module is ABI-compatible.
ARG BUILD_IMAGE=node:22-bookworm
ARG RUNTIME_IMAGE=node:22-bookworm-slim

FROM ${BUILD_IMAGE} AS build
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY app/package.json app/
COPY server/package.json server/
COPY shared/package.json shared/
COPY sdk/package.json sdk/
COPY e2e/package.json e2e/
RUN pnpm install --frozen-lockfile --filter '!@homenet/e2e'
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
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
