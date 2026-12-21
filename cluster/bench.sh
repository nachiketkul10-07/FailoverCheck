#!/usr/bin/env bash
set -euo pipefail

echo "=== CGROUP ==="
cat /sys/fs/cgroup/memory.max 2>/dev/null || true
cat /sys/fs/cgroup/cpu.max 2>/dev/null || true

echo "=== 1. WAIT FOR ETCD ==="
T0=$(date +%s%3N)
for i in $(seq 1 30); do
  if curl -sf http://127.0.0.1:2379/health >/dev/null; then break; fi
  sleep 0.5
done
T1=$(date +%s%3N)
echo "etcd ready in $((T1-T0))ms, mem_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo unknown)"

echo "=== 2. START PATRONI-A (PRIMARY) ==="
s6-svc -u /run/service/patroni-a
for i in $(seq 1 60); do
  if curl -sf http://127.0.0.1:8008/primary >/dev/null; then break; fi
  sleep 0.5
done
T2=$(date +%s%3N)
echo "patroni-a primary in $((T2-T1))ms, mem_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo unknown)"

echo "=== 3. START PATRONI-B (REPLICA) ==="
s6-svc -u /run/service/patroni-b
for i in $(seq 1 60); do
  if curl -sf http://127.0.0.1:8009/replica >/dev/null; then break; fi
  sleep 0.5
done
T3=$(date +%s%3N)
echo "patroni-b replica in $((T3-T2))ms, mem_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo unknown)"

echo "=== 4. VERIFY STREAMING REPLICATION ==="
su - postgres -c 'psql -h 127.0.0.1 -p 5432 -c "SELECT application_name, state, sync_state, sent_lsn, write_lsn, replay_lsn FROM pg_stat_replication;"'
su - postgres -c 'psql -h 127.0.0.1 -p 5433 -c "SELECT status, sender_host, sender_port, latest_end_lsn FROM pg_stat_wal_receiver;"'

echo "=== 5. CONFIGURE TOXIPROXY ==="
curl -sf -X POST http://127.0.0.1:8474/proxies -H "Content-Type: application/json" -d '{"name":"pg","listen":"127.0.0.1:15432","upstream":"127.0.0.1:6432"}' || true
echo ""

echo "=== 6. UNEXPECTED PRIMARY CRASH & PROMOTION ==="
T4=$(date +%s%3N)
s6-svc -o /run/service/patroni-a
pkill -9 -f "/etc/patroni/patroni-a.yml" || true
pkill -9 -f "/var/lib/postgresql/data-a" || true
for i in $(seq 1 60); do
  if curl -sf http://127.0.0.1:8009/primary >/dev/null; then break; fi
  sleep 0.5
done
T5=$(date +%s%3N)
echo "patroni-b promoted in $((T5-T4))ms, mem_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo unknown), mem_peak=$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo unknown)"

echo "=== 7. VERIFY HAPROXY ROUTING TO NEW PRIMARY ==="
su - postgres -c 'psql -h 127.0.0.1 -p 15432 -c "SELECT inet_server_port(), pg_is_in_recovery();"'

echo "=== 8. REJOIN OLD PRIMARY (PATRONI-A) ==="
s6-svc -u /run/service/patroni-a
for i in $(seq 1 60); do
  if curl -sf http://127.0.0.1:8008/replica >/dev/null; then break; fi
  sleep 0.5
done
T6=$(date +%s%3N)
echo "patroni-a rejoined as replica in $((T6-T5))ms"
su - postgres -c 'psql -h 127.0.0.1 -p 5433 -c "SELECT application_name, state, sent_lsn, replay_lsn FROM pg_stat_replication;"'

echo "=== 9. MEMORY & PROCESS BREAKDOWN ==="
echo "mem_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo unknown) mem_peak=$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo unknown)"
ps -eo pid,ppid,rss,vsz,comm --sort=-rss | head -n 20
