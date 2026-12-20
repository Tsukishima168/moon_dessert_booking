#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -d /opt/homebrew/opt/postgresql@17/bin ]]; then export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"; fi
d=$(mktemp -d /tmp/kw-pickup.XXXXXX)
trap 'pg_ctl -D "$d/db" -m fast stop >/dev/null 2>&1 || true; rm -rf "$d"' EXIT
initdb -D "$d/db" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$d/db" -o "-c listen_addresses='' -k $d" -l "$d/log" start >/dev/null
export PGHOST="$d" PGDATABASE=postgres
psql -X -v ON_ERROR_STOP=1 -q -f supabase/tests/member_pickup_points.sql
pids=()
for n in 12 12 13 14; do
  psql -X -v ON_ERROR_STOP=1 -q -c "update orders set status='completed' where n=$n" &
  pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid"; done
psql -X -v ON_ERROR_STOP=1 -q -c 'do $$ begin assert (select points from profiles)=158; assert (select count(*) from point_transactions)=6; end $$;'
echo 'Pickup balance, payment, rollback and concurrency checks passed'
