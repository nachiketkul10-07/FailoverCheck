FROM golang:1.23-bookworm AS go-builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o /out/failovercheck ./cmd/failovercheck

FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    haproxy \
    patroni \
    postgresql-15 \
    procps \
    python3-psycopg2 \
    s6 \
    && rm -rf /var/lib/apt/lists/* \
    && systemctl disable postgresql || true

ARG ETCD_VER=v3.5.17
RUN curl -fsSL "https://github.com/etcd-io/etcd/releases/download/${ETCD_VER}/etcd-${ETCD_VER}-linux-amd64.tar.gz" -o /tmp/etcd.tgz \
    && tar -xzf /tmp/etcd.tgz -C /tmp \
    && mv "/tmp/etcd-${ETCD_VER}-linux-amd64/etcd" /usr/local/bin/etcd \
    && chmod +x /usr/local/bin/etcd \
    && rm -rf /tmp/etcd*

ARG TOXIPROXY_VER=v2.11.0
RUN curl -fsSL "https://github.com/Shopify/toxiproxy/releases/download/${TOXIPROXY_VER}/toxiproxy-server-linux-amd64" -o /usr/local/bin/toxiproxy-server \
    && chmod +x /usr/local/bin/toxiproxy-server

COPY --from=go-builder /out/failovercheck /usr/local/bin/failovercheck
COPY cluster/patroni-a.yml.tmpl /etc/failovercheck/patroni-a.yml.tmpl
COPY cluster/patroni-b.yml.tmpl /etc/failovercheck/patroni-b.yml.tmpl
COPY cluster/haproxy.cfg /etc/failovercheck/haproxy.cfg
COPY cluster/entrypoint.sh /etc/failovercheck/entrypoint.sh

RUN sed -i 's/\r$//' /etc/failovercheck/entrypoint.sh /etc/failovercheck/patroni-a.yml.tmpl /etc/failovercheck/patroni-b.yml.tmpl /etc/failovercheck/haproxy.cfg \
    && chmod +x /etc/failovercheck/entrypoint.sh

EXPOSE 8080
ENTRYPOINT ["/etc/failovercheck/entrypoint.sh"]
