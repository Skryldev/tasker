# Tasker frontend — production build served by Caddy, which proxies /api
# and /metrics to the backend (single origin: cookies stay same-origin).

# ---------------------------------------------------------------------------
# Stage 1: Builder — install dependencies and build static assets
# ---------------------------------------------------------------------------
FROM node:26.13.1-trixie AS builder

WORKDIR /app

# Install dependencies first for better layer caching
COPY package.json package-lock.json ./
RUN npm ci

# Copy source and build
COPY . .
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: Runtime — Caddy serves static files and proxies API traffic
# ---------------------------------------------------------------------------
FROM caddy:2.11.9-alpine AS runtime

# Copy built static assets from builder
COPY --from=builder /app/dist /srv

# Copy Caddy configuration (proxies /api and /metrics to backend)
COPY Caddyfile /etc/caddy/Caddyfile

EXPOSE 80
