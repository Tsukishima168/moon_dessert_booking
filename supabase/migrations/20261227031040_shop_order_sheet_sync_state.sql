-- Internal Sheet integration: one leased snapshot at a time, stable row-to-order links.
begin;

create table public.shop_order_sheet_sync_state (
  id integer primary key check (id = 1),
  last_snapshot_ms bigint not null default 0,
  lease_token uuid,
  lease_until timestamptz,
  last_report jsonb,
  updated_at timestamptz not null default now()
);
insert into public.shop_order_sheet_sync_state(id) values (1);

create table public.shop_order_sheet_links (
  sheet_row_uuid text primary key check (length(sheet_row_uuid) between 1 and 128),
  order_id text not null,
  created_at timestamptz not null default now()
);
create index shop_order_sheet_links_order_id on public.shop_order_sheet_links(order_id);

alter table public.shop_order_sheet_sync_state enable row level security;
alter table public.shop_order_sheet_links enable row level security;
revoke all on public.shop_order_sheet_sync_state, public.shop_order_sheet_links from public, anon, authenticated;
grant select, update on public.shop_order_sheet_sync_state to service_role;
grant select, insert on public.shop_order_sheet_links to service_role;

-- Use the same per-date advisory lock as insert_order_with_capacity_check.
-- This prevents a simultaneous checkout from reading the old limit while a sheet update commits.
create function public.apply_shop_sheet_offline_capacity(
  p_value jsonb,
  p_expected_updated_at timestamptz,
  p_dates date[]
) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  v_date date;
begin
  foreach v_date in array p_dates loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(pg_catalog.format('shop-capacity:%s:pickup', v_date)));
  end loop;
  update public.business_settings
  set setting_value = p_value, updated_at = pg_catalog.clock_timestamp()
  where setting_key = 'daily_capacity' and updated_at is not distinct from p_expected_updated_at;
  return found;
end;
$$;
revoke all on function public.apply_shop_sheet_offline_capacity(jsonb,timestamptz,date[]) from public, anon, authenticated;
grant execute on function public.apply_shop_sheet_offline_capacity(jsonb,timestamptz,date[]) to service_role;

commit;
