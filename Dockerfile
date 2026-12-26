# syntax=docker/dockerfile:1
FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
RUN corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/agent/package.json packages/agent/
COPY packages/commerce/package.json packages/commerce/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
# Only the native password module is left outside the bundle. It comes from the same lockfile.
RUN mkdir -p /out/node_modules/@node-rs \
  && cp -rL apps/server/node_modules/@node-rs/argon2 /out/node_modules/@node-rs/argon2 \
  && cp -rL "$(dirname "$(readlink -f apps/server/node_modules/@node-rs/argon2)")"/argon2-linux-* /out/node_modules/@node-rs/ \
  && cp -r apps/server/dist /out/dist && cp -r apps/web/dist /out/web

FROM node:24-slim
ENV NODE_ENV=production PORT=8787 WEB_DIR=/app/web
WORKDIR /app
COPY --from=build --chown=node:node /out/ ./
RUN echo '{"type":"module"}' > package.json
USER node
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/readyz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Migrations and the catalogue are safe to repeat, so every start checks them first.
CMD ["sh", "-c", "node dist/setup.js && exec node --enable-source-maps dist/index.js"]
