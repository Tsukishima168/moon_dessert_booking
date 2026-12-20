-- Disposable DB only, run via scripts/test-pickup-points.sh
create role anon;
create role authenticated;
create role service_role;
create table public.orders(
  id uuid primary key default gen_random_uuid(), n int unique, user_id uuid,
  status text default 'pending', payment_date timestamptz, final_price numeric, total_price int default 5000,
  checkout_site text default 'shop', delivery_method text default 'pickup');
create table public.profiles(id uuid primary key default gen_random_uuid(), points integer);
create table public.point_transactions(id uuid default gen_random_uuid(), device_id text not null,
  user_id uuid, points int not null, action text not null, description text, source text);
insert into profiles(points) values (137);
insert into orders(n,user_id,final_price) select 0,id,500 from profiles;
\ir ../migrations/20261220080233_member_pickup_points.sql
insert into orders(n,user_id,final_price,checkout_site,delivery_method)
 select n, case when n<>5 then id end, amount, case when n=6 then 'map' else 'shop' end,
 case when n=7 then 'delivery' else 'pickup' end
 from profiles cross join (values(1,0),(2,99),(3,100),(4,299),(5,500),(6,500),(7,500),
 (8,500),(9,500),(10,500),(11,500),(12,300),(13,500),(14,500)) t(n,amount);
update orders set status='paid' where n not in (8,11);
update orders set status='ready' where n=4;
update orders set status='cancelled' where n=9;
update orders set final_price=900 where n=10;
update orders set status='ready', payment_date=now() where n=11;
update orders set status='completed' where n<12;
update orders set status='completed' where n<12;
update orders set status='cancelled' where n=3;
update orders set status='completed' where n=3;
do $$
begin
  assert (select points from profiles)=145;
  assert (select count(*) from point_transactions)=3;
  assert (select sum(points) from point_transactions)=8;
  assert (select count(*) from shop_pickup_points where granted_points=0)=2;
  assert (select needs_review from shop_pickup_points join orders on orders.id=shop_pickup_points.order_id where n=3);
  assert not has_table_privilege('authenticated','shop_pickup_points','insert');
  assert not has_function_privilege('anon','record_shop_pickup_points()','execute');
end $$;
begin;
update orders set status='completed' where n=12;
rollback;
do $$ begin assert (select points from profiles)=145; end $$;
