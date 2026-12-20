-- Only purchases registered by the insert trigger participate. No historical backfill.
create table public.shop_pickup_points (
  order_id uuid primary key,
  member_id uuid not null,
  paid_amount numeric,
  granted_points integer check (granted_points >= 0),
  granted_at timestamptz,
  needs_review boolean not null default false
);
alter table public.shop_pickup_points enable row level security;
revoke all on public.shop_pickup_points from public, anon, authenticated;
grant select on public.shop_pickup_points to service_role;

create function public.record_shop_pickup_points() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  amount numeric := coalesce(new.final_price, new.total_price);
  earned integer;
  entry public.shop_pickup_points%rowtype;
begin
  if tg_op = 'INSERT' then
    if new.checkout_site = 'shop' and new.delivery_method = 'pickup'
       and new.user_id is not null and new.status = 'pending' then
      insert into public.shop_pickup_points(order_id, member_id) values(new.id,new.user_id);
    end if;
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
  if new.user_id is distinct from entry.member_id or new.checkout_site is distinct from 'shop'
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
    values ('shop-server', entry.member_id, earned, 'order_completed', '商城取貨完成', 'shop');
  end if;
  update public.shop_pickup_points set granted_points=earned,granted_at=now(),needs_review=false
    where order_id=new.id;
  return new;
end;
$$;
revoke all on function public.record_shop_pickup_points() from public, anon, authenticated;
create trigger shop_pickup_points_after_order
after insert or update of status, payment_date, final_price, total_price, user_id, delivery_method, checkout_site
on public.orders for each row execute function public.record_shop_pickup_points();
