#!/bin/bash
set -euo pipefail
export LC_ALL=C # macOS 沒設語系時 PostgreSQL 會啟動失敗
cd "$(dirname "$0")/.."
if [[ -d /opt/homebrew/opt/postgresql@17/bin ]]; then export PATH="/opt/homebrew/opt/postgresql@17/bin:$PATH"; fi
d=$(mktemp -d /tmp/kw-pickup.XXXXXX)
trap 'pg_ctl -D "$d/db" -m fast stop >/dev/null 2>&1 || true; rm -rf "$d"' EXIT
initdb -D "$d/db" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$d/db" -o "-c listen_addresses='' -k $d" -l "$d/log" start >/dev/null
export PGHOST="$d" PGDATABASE=postgres
psql -X -v ON_ERROR_STOP=1 -q -f supabase/tests/member_pickup_points.sql
member=$(psql -X -At -c 'select id from profiles')
pids=()
for n in 12 12 13 14; do
  psql -X -v ON_ERROR_STOP=1 -q -c "update orders set status='completed' where n=$n" &
  pids+=($!)
done
# 同一位會員同時保存三次測驗，只能送一次
for n in 1 2 3; do
  psql -X -v ON_ERROR_STOP=1 -q -c "insert into mbti.test_runs values('run$n','$member','INFP')" &
  pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid"; done
psql -X -v ON_ERROR_STOP=1 -q -c "do \$\$ begin
  assert (select points from profiles)=178, (select points::text from profiles);
  assert (select count(*) from point_transactions)=12;
  assert (select count(*) from point_transactions where action='mbti_first_save' and points=5)=1;
  assert (select count(*) from mbti.test_runs)=6;
end \$\$;"
echo 'Shop/map pickup, claimed orders, first MBTI save, payment, rollback and concurrency checks passed'
