-- 1) 地圖站自取訂單比照商城給點（實付每滿 100 元 1 點）。
-- 2) 訪客下單後才登入存進護照的訂單也算，兩站一致；取貨完成後才補存的不算。
-- 3) 會員第一次把 MBTI 測驗結果存進帳號，送一次固定點數。
-- 不回頭補發：只處理本檔套用之後成立、認領或保存的資料。
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.record_shop_pickup_points() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  amount numeric := coalesce(new.final_price, new.total_price);
  earned integer;
  entry public.shop_pickup_points%rowtype;
begin
  if tg_op = 'INSERT' then
    if new.checkout_site in ('shop','map') and new.delivery_method = 'pickup'
       and new.user_id is not null and new.status = 'pending' then
      insert into public.shop_pickup_points(order_id, member_id) values(new.id,new.user_id);
    end if;
    return new;
  end if;

  -- 訪客訂單事後存進護照：只有空白變成有會員時登記；換人不算。
  if old.user_id is null and new.user_id is not null
     and new.checkout_site in ('shop','map') and new.delivery_method = 'pickup'
     and new.created_at >= timestamptz '2026-12-24 09:00:00+08' -- 規則啟用前的舊單不補
     and old.status in ('pending','paid','ready') and new.status = old.status then
    insert into public.shop_pickup_points(order_id, member_id, paid_amount)
    values(new.id, new.user_id,
      case when (new.status = 'paid' or new.payment_date is not null) and amount between 0 and 2147483647 then amount end)
    on conflict (order_id) do nothing;
    return new;
  end if;

  select * into entry from public.shop_pickup_points where order_id = new.id for update;
  if not found then return new; end if;
  if entry.granted_at is not null then
    -- Refunds or edits after pickup require a reviewed adjustment, never a second award.
    if new.status is distinct from 'completed' or new.user_id is distinct from entry.member_id
       or amount is distinct from entry.paid_amount then
      update public.shop_pickup_points set needs_review=true where order_id=new.id;
    end if;
    return new;
  end if;
  if new.user_id is distinct from entry.member_id or new.checkout_site is distinct from old.checkout_site
     or new.checkout_site not in ('shop','map')
     or new.delivery_method is distinct from 'pickup' or new.status in ('cancelled','pending') then
    update public.shop_pickup_points set paid_amount=null where order_id=new.id;
    return new;
  end if;
  if amount is null or amount < 0 or amount > 2147483647 then return new; end if;
  if (new.status = 'paid' and old.status is distinct from 'paid') or (new.payment_date is not null and old.payment_date is null) then
    entry.paid_amount := amount;
    update public.shop_pickup_points set paid_amount=amount where order_id=new.id;
  end if;
  if new.status is distinct from 'completed' then return new; end if;
  if entry.paid_amount is distinct from amount then
    update public.shop_pickup_points set needs_review=true where order_id=new.id;
    return new;
  end if;

  earned := floor(amount/100)::integer;
  if earned > 0 then
    update public.profiles set points=coalesce(points,0)+earned where id=entry.member_id;
    if not found then
      update public.shop_pickup_points set needs_review=true where order_id=new.id;
      return new;
    end if;
    insert into public.point_transactions(device_id,user_id,points,action,description,source)
    values (new.checkout_site || '-server', entry.member_id, earned, 'order_completed',
      case new.checkout_site when 'map' then '地圖站取貨完成' else '商城取貨完成' end, new.checkout_site);
  end if;
  update public.shop_pickup_points set granted_points=earned,granted_at=now(),needs_review=false
    where order_id=new.id;
  return new;
end;
$$;
revoke all on function public.record_shop_pickup_points() from public, anon, authenticated;

-- 每個會員一輩子一列，主鍵擋住重複領取。
create table public.mbti_first_save_points (
  member_id uuid primary key,
  granted_points integer not null check (granted_points > 0),
  granted_at timestamptz not null default now()
);
alter table public.mbti_first_save_points enable row level security;
revoke all on public.mbti_first_save_points from public, anon, authenticated;
grant select on public.mbti_first_save_points to service_role;

create function public.award_first_mbti_save() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  award constant integer := 5;
  member uuid;
begin
  if coalesce(new.result_type,'') !~ '^[EI][NS][FT][JP]$' then return new; end if;
  member := new.uid::uuid;
  -- 還沒有會員資料就先不記，下次保存再送。
  if not exists (select 1 from public.profiles where id = member) then return new; end if;
  insert into public.mbti_first_save_points(member_id, granted_points) values (member, award)
    on conflict (member_id) do nothing;
  if not found then return new; end if;
  update public.profiles set points = coalesce(points,0) + award where id = member;
  insert into public.point_transactions(device_id,user_id,points,action,description,source)
  values ('mbti-server', member, award, 'mbti_first_save', '第一次保存 MBTI 測驗結果', 'mbti');
  return new;
exception when others then
  -- 送點失敗絕不能擋住客人保存測驗。
  raise warning 'award_first_mbti_save failed: %', sqlstate;
  return new;
end;
$$;
revoke all on function public.award_first_mbti_save() from public, anon, authenticated;
create trigger mbti_first_save_points_after_run
after insert on mbti.test_runs for each row execute function public.award_first_mbti_save();

commit;
