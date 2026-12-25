# Stage 1: Build Frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /src/frontend
COPY frontend/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# Stage 2: Build Single Go Binary (go:embed)
FROM golang:1.24-alpine AS go-builder
WORKDIR /src
RUN apk add --no-cache ca-certificates git
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY --from=frontend-builder /src/internal/ui/assets/ ./internal/ui/assets/
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/flintway-web ./cmd/flintway-web

# Stage 3: Minimal Non-Root Runtime
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata && \
    adduser -D -u 10001 flintway
WORKDIR /app
COPY --from=go-builder /out/flintway-web /usr/local/bin/flintway-web
USER flintway

ENV HOST=0.0.0.0 \
    PORT=8080 \
    ENABLE_RAG=0

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD nc -z 127.0.0.1 ${PORT} || exit 1

ENTRYPOINT ["/usr/local/bin/flintway-web"]
