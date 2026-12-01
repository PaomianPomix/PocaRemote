# PocaServer multi-stage build — self-hostable on any Linux box.
# Build from repo root:  docker build -f deploy/Dockerfile -t pocad .
# Compose:                docker compose -f deploy/docker-compose.yml up -d
FROM golang:1.24-alpine AS build
WORKDIR /src/server
COPY common/p2p/go.mod common/p2p/go.sum /src/common/p2p/
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY common/p2p/wire /src/common/p2p/wire
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags "-s -w" -o /out/pocad ./cmd/pocad

FROM alpine:3.20
RUN adduser -D -H -u 1000 poca
COPY --from=build /out/pocad /usr/local/bin/pocad
VOLUME /data
EXPOSE 8080
USER poca
ENTRYPOINT ["/usr/local/bin/pocad"]
CMD ["--addr", ":8080", "--data", "/data"]
