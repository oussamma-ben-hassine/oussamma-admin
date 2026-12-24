# Stage 1: Build Frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN npm run build

# Stage 2: Build Rust Backend
FROM rust:slim-bookworm AS backend-builder
WORKDIR /app/backend
RUN apt-get update && apt-get install -y pkg-config && rm -rf /var/lib/apt/lists/*
COPY backend/Cargo.toml backend/Cargo.lock* ./
RUN mkdir src && echo "fn main() {}" > src/main.rs && cargo build --release && rm -rf src
COPY backend/src ./src
RUN touch src/main.rs && cargo build --release

# Stage 3: Runtime
FROM debian:bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY --from=backend-builder /app/backend/target/release/oussamma_admin /app/oussamma_admin
COPY --from=frontend-builder /app/frontend/dist /app/frontend_dist
COPY apk /app/apk

RUN mkdir -p /app/data
ENV PORT=8099
ENV DATABASE_PATH=/app/data/admin.db
ENV APK_DIR=/app/apk
ENV FRONTEND_DIST=/app/frontend_dist

EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8099/api/health || exit 1

CMD ["/app/oussamma_admin"]
