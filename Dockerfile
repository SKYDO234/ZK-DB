# Optional all-in-one image (used by `docker compose --profile full up -d --build`)
# Default ./install.sh path runs the panel directly on the host via scripts/start.sh.
FROM node:22-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY migrations ./migrations
COPY server ./server
COPY public ./public
COPY scripts ./scripts

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
  CMD node scripts/health.js || exit 1

CMD ["node", "server/index.js"]
