# Build from the repository root:  docker build -f deploy/Dockerfile .
# Stage 1 builds the dashboard and the gateway. Stage 2 is the small image that runs them.

# The full image has the compilers that better-sqlite3 needs when no prebuilt file fits.
FROM node:22-bookworm AS build
WORKDIR /repo
# The pnpm version is the one in package.json ("packageManager").
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/gateway/package.json packages/gateway/
COPY packages/dashboard/package.json packages/dashboard/
# Other workspace packages (CLI, helpers) are not needed to build or run the gateway.
RUN pnpm install --frozen-lockfile --filter @ai-gateway/gateway... --filter @ai-gateway/dashboard...
COPY packages/gateway packages/gateway
COPY packages/dashboard packages/dashboard
RUN pnpm --filter @ai-gateway/dashboard build && pnpm --filter @ai-gateway/gateway build
# The one native package, installed on its own at the version the lock file chose.
RUN set -eu; \
    version="$(node -p "require('/repo/packages/gateway/node_modules/better-sqlite3/package.json').version")"; \
    mkdir /native && cd /native && npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund "better-sqlite3@${version}"

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8787
WORKDIR /app/packages/gateway
# The bundle looks for the dashboard at ../dashboard/dist, so this layout stays as it is.
COPY --from=build /repo/packages/gateway/dist ./dist
COPY --from=build /repo/packages/dashboard/dist ../dashboard/dist
COPY --from=build /native/node_modules ./node_modules
# The bundle is an ES module. The nearest package.json says so.
RUN echo '{"type":"module","private":true}' > package.json \
    && mkdir /data && chown node:node /data
# Use /data for a SQLite file: DATABASE_URL=sqlite:/data/gateway.db
VOLUME /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# No init process: the gateway handles SIGTERM itself and exits 0 after open requests finish.
CMD ["node", "dist/server.js"]
