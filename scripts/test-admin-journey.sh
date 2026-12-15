#!/bin/bash
set -eu
export LC_ALL=C # macOS: PostgreSQL refuses to start without a locale
cd "$(dirname "$0")/.."
tmp=$(mktemp -d /tmp/journey.XXXXXX)
trap 'pg_ctl -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
initdb -D "$tmp/data" -A trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$tmp/data" -l "$tmp/server.log" -o "-k $tmp -c listen_addresses=''" start
psql -X -h "$tmp" -d postgres -v ON_ERROR_STOP=1 <<'SQL'
create role anon;
create role authenticated;
create role service_role;
create table user_events(site text,event_type text,metadata jsonb,created_at timestamptz default now());
create table orders(checkout_site text,status text,order_id text,mbti_type text,created_at timestamptz default now());
create table store_plays(member_id int,kind text,raffle_tickets integer,redeemed_at timestamptz,created_at timestamptz default now());
grant select on user_events,orders,store_plays to service_role;
\i supabase/migrations/20261215144451_admin_journey.sql
insert into orders values ('shop','paid','a','INFP',default),('map','completed','b',null,default),('map','cancelled','c',null,'2026-12-01');
insert into user_events values ('shop','order_placed','{"order_id":"a"}'),('shop','order_placed','{"order_id":"a"}'),('shop','order_placed','{"order_id":"b"}'),('kiwimu','quiz_completed','{}'),('gacha','store_staff_login','{}'),('map','session_restored','{}');
insert into store_plays values (1,'draw',2,null,default),(1,'draw',0,now(),default),(1,'birthday',0,now(),default),(2,'draw',1,now(),now()-interval '12 days');
set role service_role;
do $$
begin
  assert not has_function_privilege('anon','admin_journey_counts(integer)','execute');
  assert not has_function_privilege('authenticated','admin_journey_counts(integer)','execute');
  assert admin_journey_counts(7) = '{"staffIn":1,"staffFailed":0,"staffOut":0,"lookup":0,"mapLogins":0,"mapRestores":1,"logins":0,"restores":0,"quizzes":1,"checkins":0,"shop":1,"map":1,"missing":1,"duplicates":1,"attributed":1,"cancelled":0,"draws":2,"repeat":1,"raffle":2,"redeemed":2}'::jsonb;
  assert admin_journey_counts(0) @> '{"map":2,"cancelled":1,"missing":1}';
end $$;
SQL
