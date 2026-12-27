-- Run only in the disposable database created by test-order-sheet-sync-db.sh.
\ir member_pickup_points.sql
-- The production Supabase service_role has BYPASSRLS; mirror it in this disposable cluster.
alter role service_role bypassrls;
create table public.business_settings (setting_key text primary key, setting_value jsonb, updated_at timestamptz);
grant select, update on public.business_settings to service_role;
insert into public.business_settings values ('daily_capacity', '{"default_limit":5,"special_dates":{},"offline_orders":{}}', '2026-12-27 00:00+08');
\ir ../migrations/20261227031040_shop_order_sheet_sync_state.sql

do $$ begin
  assert not has_table_privilege('anon','shop_order_sheet_links','select');
  assert not has_table_privilege('authenticated','shop_order_sheet_sync_state','update');
  assert not has_function_privilege('authenticated','apply_shop_sheet_offline_capacity(jsonb,timestamptz,date[])','execute');
  assert has_function_privilege('service_role','apply_shop_sheet_offline_capacity(jsonb,timestamptz,date[])','execute');
end $$;

set role service_role;
insert into public.shop_order_sheet_links values ('synthetic-row-1','ORD-SYNTHETIC',now());
do $$ begin
  begin
    insert into public.shop_order_sheet_links values ('synthetic-row-1','ORD-OTHER',now());
    raise exception 'duplicate row link accepted';
  exception when unique_violation then null;
  end;
  assert public.apply_shop_sheet_offline_capacity('{"default_limit":5,"special_dates":{"2027-01-05":3},"offline_orders":{"2027-01-05":2}}', '2026-12-27 00:00+08', array[date '2027-01-05']);
  assert not public.apply_shop_sheet_offline_capacity('{"default_limit":5,"special_dates":{},"offline_orders":{}}', '2026-12-27 00:00+08', array[date '2027-01-05']);
  assert (select setting_value->'offline_orders'->>'2027-01-05' from public.business_settings)='2';
  assert (select setting_value->'special_dates'->>'2027-01-05' from public.business_settings)='3';
end $$;
reset role;

-- The two writes performed by the integration must trigger precisely one real grant.
insert into public.orders(n,user_id,final_price,checkout_site,delivery_method)
  select 99,id,1690,'shop','pickup' from public.profiles;
update public.orders set status='paid', payment_date=now() where n=99;
do $$ begin assert (select granted_at is null from public.shop_pickup_points p join public.orders o on p.order_id=o.id where n=99); end $$;
update public.orders set status='completed' where n=99;
update public.orders set status='completed' where n=99;
do $$ begin
  assert (select granted_points from public.shop_pickup_points p join public.orders o on p.order_id=o.id where n=99)=16;
  assert (select count(*) from public.point_transactions where points=16 and action='order_completed')=1;
  assert (select points from public.profiles)=176;
end $$;
