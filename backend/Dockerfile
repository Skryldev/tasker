# Tasker backend — multi-stage production build.
# Build context: ./backend (openapi.json lives inside the crate).

# ---------------------------------------------------------------------------
# Stage 1: Chef base
# ---------------------------------------------------------------------------
FROM lukemathwalker/cargo-chef:latest-rust-1.99-slim-trixie AS chef
WORKDIR /app

# ---------------------------------------------------------------------------
# Stage 2: Planner — extract dependency recipe
# ---------------------------------------------------------------------------
FROM chef AS planner

# Copy manifests and all target sources needed for cargo metadata
COPY Cargo.toml Cargo.lock ./
COPY src ./src
COPY benches ./benches
RUN cargo chef prepare --recipe-path recipe.json

# ---------------------------------------------------------------------------
# Stage 3: Builder — cook dependencies, then build application
# ---------------------------------------------------------------------------
FROM chef AS builder

# System dependencies required by some crates (e.g. openssl-sys)
RUN apt-get update \
 && apt-get install -y --no-install-recommends pkg-config libssl-dev \
 && rm -rf /var/lib/apt/lists/*

COPY --from=planner /app/recipe.json recipe.json

# Cache dependency compilation — invalidated only when Cargo.toml / Cargo.lock change
RUN cargo chef cook --release --recipe-path recipe.json

# Copy full backend source (includes api/openapi.json now)
COPY . .

ENV SQLX_OFFLINE=true
RUN cargo build --release --bin tasker

# ---------------------------------------------------------------------------
# Stage 4: Runtime — minimal Debian trixie slim image
# ---------------------------------------------------------------------------
FROM debian:trixie-slim AS runtime

# Runtime essentials: CA certificates for TLS, curl for healthcheck
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Create non-root user with a dedicated home directory
RUN useradd --system --home /var/lib/tasker --shell /usr/sbin/nologin tasker \
 && mkdir -p /var/lib/tasker \
 && chown tasker:tasker /var/lib/tasker

COPY --from=builder /app/target/release/tasker /usr/local/bin/tasker

USER tasker
WORKDIR /var/lib/tasker

ENV TASKER_HTTP_HOST=0.0.0.0 \
    TASKER_HTTP_PORT=8080 \
    TASKER_ENV=production

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost:8080/api/v1/health/ready || exit 1

ENTRYPOINT ["/usr/local/bin/tasker"]
CMD ["serve"]
