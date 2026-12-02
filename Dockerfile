FROM ghcr.io/pnpm/pnpm:12.24.0-alpine AS pnpm

# The Node.js major version mirrors `.node-version`; keep them in sync.
FROM node:26-alpine AS builder

WORKDIR /app

COPY --from=pnpm /opt/pnpm /opt/pnpm
RUN ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM node:26-alpine AS runtime

WORKDIR /app

COPY --from=pnpm /opt/pnpm /opt/pnpm
RUN ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm

ENV NODE_ENV=production

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile

COPY --from=builder /app/dist ./dist
# `tsc` emits `dist/src/index.js`, which serves static files from `../public`,
# i.e. `dist/public`.
COPY public ./dist/public

ENV PORT=80
EXPOSE 80

# UID 1000 is the `node` user of the base image.
USER 1000

CMD ["node", "dist/src/index.js"]
