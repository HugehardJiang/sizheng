# syntax=docker/dockerfile:1

FROM node:24-alpine AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM golang:1.27-alpine AS go-builder
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/sizheng ./cmd/sizheng

FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=go-builder /out/sizheng /app/sizheng
COPY --from=web-builder /src/web/dist /app/web
COPY data/built /app/built

ENV SIZHENG_HOST=0.0.0.0 \
    SIZHENG_PORT=17890 \
    SIZHENG_DB=/data/sizheng.db \
    SIZHENG_DATA_DIR=/app/built \
    SIZHENG_WEB_DIR=/app/web

VOLUME ["/data"]
EXPOSE 17890
ENTRYPOINT ["/app/sizheng"]
CMD ["serve"]
