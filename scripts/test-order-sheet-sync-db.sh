#!/bin/bash
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")/.."
if [[ -d /opt/homebrew/opt/postgresql@17/bin ]]; then export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"; fi
test_dir=$(mktemp -d /tmp/kw-sheet-sync.XXXXXX)
trap 'pg_ctl -D "$test_dir/db" -m fast stop >/dev/null 2>&1 || true; rm -rf "$test_dir"' EXIT
initdb -D "$test_dir/db" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$test_dir/db" -o "-c listen_addresses='' -k $test_dir" -l "$test_dir/log" start >/dev/null
export PGHOST="$test_dir" PGDATABASE=postgres
psql -X -v ON_ERROR_STOP=1 -q -f supabase/tests/order_sheet_sync.sql

# Simulate simultaneous snapshots: exactly one can lease the singleton row.
for stamp in 1001 1002; do
  psql -X -At -v ON_ERROR_STOP=1 -c "update public.shop_order_sheet_sync_state set last_snapshot_ms=$stamp,lease_until=now()+interval '2 minutes' where id=1 and last_snapshot_ms<$stamp and (lease_until is null or lease_until<now()) returning last_snapshot_ms" > "$test_dir/$stamp.out" &
done
wait
test "$(cat "$test_dir"/*.out | grep -cE '^(1001|1002)$')" -eq 1
echo 'Sheet migration, RLS grants, capacity CAS, paid→completed exactly-once grant and concurrent snapshot lease passed'
