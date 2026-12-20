-- Counts only. No customer joins by phone, cookie or MBTI type.
-- orders.status is not maintained for payment or completion (the order sheet is), so neither is reported here.
-- Guest orders only started to record order_placed at noon on 2026-12-15; older orders are not "missing" events.
create or replace function public.admin_journey_counts(p_days integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
with since as (
  select case when p_days=0 then '-infinity'::timestamptz
    else ((now() at time zone 'Asia/Taipei')::date -
      (case when p_days in (7,30,90) then p_days else 30 end - 1))::timestamp
      at time zone 'Asia/Taipei' end as t
), events as (
  select site,event_type,metadata->>'order_id' as order_id
  from public.user_events,since where created_at >= t and event_type in
    ('login_success','session_restored','quiz_completed','map_checkin','order_placed',
    'store_staff_login','store_staff_login_failed','store_staff_logout','store_staff_lookup')
), orders_in_range as (
  select checkout_site, status, order_id::text as id, mbti_type,
    created_at >= timestamptz '2026-12-15 12:00:00+08' as tracked
  from public.orders,since where created_at >= t and checkout_site in ('map','shop')
), matched as (
  select o.*, coalesce(e.n,0) as n from orders_in_range o
  left join (select site,order_id,count(*) n from events where event_type='order_placed'
             group by site,order_id) e on e.site=o.checkout_site and e.order_id=o.id
), plays as (
  select member_id,raffle_tickets from public.store_plays,since
  where kind='draw' and created_at>=t
)
select jsonb_build_object(
  'staffIn',(select count(*) from events where site='gacha' and event_type='store_staff_login'),
  'staffFailed',(select count(*) from events where site='gacha' and event_type='store_staff_login_failed'),
  'staffOut',(select count(*) from events where site='gacha' and event_type='store_staff_logout'),
  'lookup',(select count(*) from events where site='gacha' and event_type='store_staff_lookup'),
  'mapLogins',(select count(*) from events where site='map' and event_type='login_success'),
  'mapRestores',(select count(*) from events where site='map' and event_type='session_restored'),
  'logins',(select count(*) from events where site='kiwimu' and event_type='login_success'),
  'restores',(select count(*) from events where site='kiwimu' and event_type='session_restored'),
  'quizzes',(select count(*) from events where site='kiwimu' and event_type='quiz_completed'),
  'checkins',(select count(*) from events where site='map' and event_type='map_checkin'),
  'shop',(select count(*) from matched where checkout_site='shop'),
  'map',(select count(*) from matched where checkout_site='map'),
  'missing',(select count(*) from matched where n=0 and tracked),
  'duplicates',(select count(*) from matched where n>1),
  'attributed',(select count(*) from matched where nullif(mbti_type,'') is not null),
  'cancelled',(select count(*) from matched where status='cancelled'),
  'draws',(select count(*) from plays),
  'repeat',(select count(*) from (select member_id from plays group by member_id having count(*)>1) r),
  'raffle',(select coalesce(sum(raffle_tickets),0) from plays),
  'redeemed',(select count(*) from public.store_plays,since where kind='draw' and redeemed_at>=t)
);
$$;
revoke all on function public.admin_journey_counts(integer) from public,anon,authenticated;
grant execute on function public.admin_journey_counts(integer) to service_role;
