# syntax=docker/dockerfile:1

# ------------------------------------------------------------------------------
# Stage 1: Build interactive web demo (web/dist)
# ------------------------------------------------------------------------------
FROM node:24-slim AS web-builder
WORKDIR /build/web

COPY web/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY web/ ./
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 2: Build & package MV3 browser extension (extension/chatweb-extension.zip)
# ------------------------------------------------------------------------------
FROM node:24-slim AS extension-builder
WORKDIR /build/extension

COPY extension/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY extension/ ./
RUN npm run build && npm run package

# ------------------------------------------------------------------------------
# Stage 3: Build TypeScript backend (backend/dist)
# ------------------------------------------------------------------------------
FROM node:24-slim AS backend-builder
WORKDIR /build/backend

COPY backend/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY backend/ ./
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 4: Install production backend dependencies only
# ------------------------------------------------------------------------------
FROM node:24-slim AS backend-deps
WORKDIR /app/backend

COPY backend/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi

# ------------------------------------------------------------------------------
# Stage 5: Minimal hardened runtime image
# ------------------------------------------------------------------------------
FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    WEB_DIST=/app/web/dist \
    EXTENSION_ZIP=/app/extension/chatweb-extension.zip

COPY --from=backend-deps --chown=node:node /app/backend/node_modules ./backend/node_modules
COPY --from=backend-builder --chown=node:node /build/backend/package.json ./backend/package.json
COPY --from=backend-builder --chown=node:node /build/backend/dist ./backend/dist
COPY --from=web-builder --chown=node:node /build/web/dist ./web/dist
COPY --from=extension-builder --chown=node:node /build/extension/chatweb-extension.zip ./extension/chatweb-extension.zip

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "backend/dist/server.js"]
