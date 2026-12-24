-- Disposable DB only, run via scripts/test-pickup-points.sh
create role anon;
create role authenticated;
create role service_role;
create table public.orders(
  id uuid primary key default gen_random_uuid(), n int unique, user_id uuid,
  status text default 'pending', payment_date timestamptz, final_price numeric, total_price int default 5000,
  checkout_site text default 'shop', delivery_method text default 'pickup', created_at timestamptz default now());
create table public.profiles(id uuid primary key default gen_random_uuid(), points integer);
create schema mbti;
create table mbti.test_runs(id text primary key, uid text not null, result_type text);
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

-- 地圖站與事後認領、第一次保存測驗（同一個暫時資料庫，接在商城案例之後）
\ir ../migrations/20261224014500_map_pickup_and_first_mbti_points.sql
insert into orders(n,user_id,final_price,checkout_site,delivery_method)
 select n, case when claimed then null else id end, amount, site, method
 from profiles cross join (values
  (20,250,'map','pickup',false),(21,300,'map','pickup',true),(22,300,'shop','pickup',true),
  (23,400,'map','pickup',true),(24,300,'map','pickup',true),(25,300,'map','delivery',false),
  (26,300,'map','pickup',false),(27,300,'other','pickup',false),(28,300,'map','pickup',true),(29,300,'map','pickup',true),(30,300,'map','pickup',true)) t(n,amount,site,method,claimed);
update orders set created_at='2026-12-01' where n=29;                    -- 啟用前的舊單
update orders set user_id=(select id from profiles) where n in (21,22,29);
update orders set status='paid' where n in (20,21,22,23,24,25,27,29);
update orders set user_id=(select id from profiles) where n=23;          -- 付款後、取貨前認領
update orders set status='ready' where n=28;
update orders set status='paid',payment_date=now() where n=30;            -- 後台存已付款會寫收款時間
update orders set status='ready' where n=30;
update orders set user_id=(select id from profiles) where n=30;          -- 可取貨後才認領：照給
update orders set user_id=(select id from profiles) where n=28;          -- 沒登記收款就認領：要核對
update orders set status='completed' where n between 20 and 30;          -- 26 沒先存已付款
update orders set user_id=(select id from profiles) where n=24;          -- 取貨後才認領：不給
update orders set status='completed' where n between 20 and 30;
do $$
begin
  assert (select points from profiles)=145+2+3+3+4+3, (select points::text from profiles);
  assert (select count(*) from point_transactions where source='map' and device_id='map-server')=4;
  assert (select count(*) from shop_pickup_points p join orders o on o.id=p.order_id where o.n in (24,25,27,29))=0;
  assert (select needs_review and granted_at is null from shop_pickup_points p join orders o on o.id=p.order_id where o.n=26);
  assert (select needs_review and granted_at is null from shop_pickup_points p join orders o on o.id=p.order_id where o.n=28);
  assert not has_function_privilege('authenticated','award_first_mbti_save()','execute');
  assert not has_table_privilege('authenticated','mbti_first_save_points','select');
end $$;
insert into mbti.test_runs select 'bad', id::text, 'XXXX' from profiles;
insert into mbti.test_runs values ('noid','not-a-uuid','INFP'),('nomember',gen_random_uuid()::text,'INFP');
do $$ begin
  assert (select count(*) from mbti_first_save_points)=0;
  assert (select count(*) from mbti.test_runs)=3;
end $$;
