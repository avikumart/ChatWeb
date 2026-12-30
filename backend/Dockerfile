# syntax=docker/dockerfile:1

# ------------------------------------------------------------------------------
# Stage 1: Build TypeScript backend (dist/)
# ------------------------------------------------------------------------------
FROM node:24-slim AS builder
WORKDIR /build/backend

COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ------------------------------------------------------------------------------
# Stage 2: Install production dependencies only
# ------------------------------------------------------------------------------
FROM node:24-slim AS deps
WORKDIR /app/backend

COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi

# ------------------------------------------------------------------------------
# Stage 3: Test target (optional: docker build --target test ./backend)
# ------------------------------------------------------------------------------
FROM builder AS test
COPY tsconfig.test.json ./
COPY tests ./tests
RUN npm test
CMD ["npm", "test"]

# ------------------------------------------------------------------------------
# Stage 4: Minimal hardened runtime image
# ------------------------------------------------------------------------------
FROM node:24-slim AS runtime
WORKDIR /app/backend

ENV NODE_ENV=production \
    PORT=8080

COPY --from=deps --chown=node:node /app/backend/node_modules ./node_modules
COPY --from=builder --chown=node:node /build/backend/package.json ./package.json
COPY --from=builder --chown=node:node /build/backend/dist ./dist

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1));"

CMD ["node", "dist/server.js"]
