# syntax=docker/dockerfile:1

# ---- build -----------------------------------------------------------------
# The full image, not -slim: better-sqlite3 has no prebuild for this Node ABI,
# so node-gyp needs python3/make/g++ to compile it.
FROM node:24-bookworm AS build
WORKDIR /app
ENV npm_config_update_notifier=false

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.json tsconfig.server.json tsconfig.client.json vite.config.ts index.html env.d.ts ./
COPY db ./db
COPY miniapps ./miniapps
COPY src ./src
RUN npm run build

# ---- production dependencies ----------------------------------------------
# Compiled where the toolchain exists, then handed to the slim runtime.
FROM node:24-bookworm AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

# ---- runtime ---------------------------------------------------------------
FROM node:24-bookworm-slim AS runtime

# ffprobe/ffmpeg transcode voice notes and report their duration (`D-21`).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/db ./db
COPY --from=build /app/miniapps ./miniapps

# Data lives on a bind mount (`./data`); the image owns nothing mutable.
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3000
CMD ["node", "dist/server/index.js"]
