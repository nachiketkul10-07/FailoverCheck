#!/usr/bin/env bash
set -euo pipefail

# Generate ephemeral credentials at boot; never baked into image or exposed to browser
gen_pw() {
  head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24
}

export FC_APP_PASSWORD="${FC_APP_PASSWORD:-$(gen_pw)}"
export FC_REPL_PASSWORD="${FC_REPL_PASSWORD:-$(gen_pw)}"
export FC_SUPER_PASSWORD="${FC_SUPER_PASSWORD:-$(gen_pw)}"
export FC_REWIND_PASSWORD="${FC_REWIND_PASSWORD:-$(gen_pw)}"
export FC_PG_DSN="postgres://appuser:${FC_APP_PASSWORD}@127.0.0.1:15432/failovercheck?sslmode=disable"
export FC_PG_DIRECT_HAPROXY_DSN="postgres://appuser:${FC_APP_PASSWORD}@127.0.0.1:6432/failovercheck?sslmode=disable"
export FC_PG_READER_DSN="postgres://appuser:${FC_APP_PASSWORD}@127.0.0.1:6433/failovercheck?sslmode=disable"
export FC_PG_SUPER_DSN="postgres://postgres:${FC_SUPER_PASSWORD}@127.0.0.1:6432/postgres?sslmode=disable"

# Clean ephemeral state on fresh container boot
rm -rf /var/lib/etcd/* /var/lib/postgresql/data-a/* /var/lib/postgresql/data-b/* /run/service/*
mkdir -p /var/lib/etcd /var/lib/postgresql/data-a /var/lib/postgresql/data-b /var/run/postgresql /etc/patroni /run/service
chown -R postgres:postgres /var/lib/etcd /var/lib/postgresql /var/run/postgresql /etc/patroni /run/service
chmod 700 /var/lib/etcd /var/lib/postgresql/data-a /var/lib/postgresql/data-b

for tmpl in patroni-a patroni-b; do
  sed -e "s/__APP_PASSWORD__/${FC_APP_PASSWORD}/g" \
      -e "s/__REPL_PASSWORD__/${FC_REPL_PASSWORD}/g" \
      -e "s/__SUPER_PASSWORD__/${FC_SUPER_PASSWORD}/g" \
      -e "s/__REWIND_PASSWORD__/${FC_REWIND_PASSWORD}/g" \
      "/etc/failovercheck/${tmpl}.yml.tmpl" > "/etc/patroni/${tmpl}.yml"
  chown postgres:postgres "/etc/patroni/${tmpl}.yml"
  chmod 600 "/etc/patroni/${tmpl}.yml"
done

# Create s6 service directories
# 1. etcd
mkdir -p /run/service/etcd
cat > /run/service/etcd/run <<'EOF'
#!/bin/sh
exec /usr/local/bin/etcd \
  --name etcd0 \
  --data-dir /var/lib/etcd \
  --listen-client-urls http://127.0.0.1:2379 \
  --advertise-client-urls http://127.0.0.1:12379 \
  --listen-peer-urls http://127.0.0.1:2380 \
  --initial-advertise-peer-urls http://127.0.0.1:2380 \
  --initial-cluster etcd0=http://127.0.0.1:2380 \
  --quota-backend-bytes=16777216 \
  --snapshot-count=1000 \
  --auto-compaction-retention=1 \
  --log-level=warn
EOF
chmod +x /run/service/etcd/run

# 2. patroni-a (starts down; Go bootstrapper brings it up after etcd is healthy)
mkdir -p /run/service/patroni-a
touch /run/service/patroni-a/down
cat > /run/service/patroni-a/run <<'EOF'
#!/bin/sh
export HOME=/var/lib/postgresql
exec /usr/bin/patroni /etc/patroni/patroni-a.yml
EOF
chmod +x /run/service/patroni-a/run

# 3. patroni-b (starts down; Go bootstrapper brings it up after patroni-a is primary)
mkdir -p /run/service/patroni-b
touch /run/service/patroni-b/down
cat > /run/service/patroni-b/run <<'EOF'
#!/bin/sh
export HOME=/var/lib/postgresql
exec /usr/bin/patroni /etc/patroni/patroni-b.yml
EOF
chmod +x /run/service/patroni-b/run

# 4. haproxy
mkdir -p /run/service/haproxy
cat > /run/service/haproxy/run <<'EOF'
#!/bin/sh
exec /usr/sbin/haproxy -W -db -f /etc/failovercheck/haproxy.cfg
EOF
chmod +x /run/service/haproxy/run

# 5. toxiproxy
mkdir -p /run/service/toxiproxy
cat > /run/service/toxiproxy/run <<'EOF'
#!/bin/sh
exec /usr/local/bin/toxiproxy-server -host 127.0.0.1 -port 8474
EOF
chmod +x /run/service/toxiproxy/run

# 6. Go API
mkdir -p /run/service/api
cat > /run/service/api/run <<'EOF'
#!/bin/sh
exec /usr/local/bin/failovercheck
EOF
chmod +x /run/service/api/run

chown -R postgres:postgres /run/service
exec s6-setuidgid postgres /usr/bin/s6-svscan /run/service
