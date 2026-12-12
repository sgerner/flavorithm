FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS base

FROM base AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM dependencies AS build
COPY . .
RUN npm run build

FROM base AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM base AS runtime
ENV NODE_ENV=production \
	HOST=0.0.0.0 \
	PORT=3000 \
	NPM_CONFIG_CACHE=/tmp/.npm \
	NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app

LABEL org.opencontainers.image.source="https://github.com/sgerner/flavorithm" \
	org.opencontainers.image.description="Flavorithm — Where flavor meets algorithms"

COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=production-dependencies --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/build ./build
COPY --chown=node:node server.mjs ./server.mjs
COPY --chown=node:node scripts/readiness.mjs ./scripts/readiness.mjs
COPY --chown=node:node scripts/reset-password.mjs ./scripts/reset-password.mjs
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
