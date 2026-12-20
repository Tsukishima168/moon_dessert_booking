-- Requires 20261215070512_store_gacha_draw from feat/store-gacha-draw.
-- Run in one transaction. No default event, winner, consent or price is inserted.
set local lock_timeout = '3s';
create table public.passport_activity_settings (
 account uuid primary key references auth.users on delete cascade,
 enabled_at timestamptz, disabled_at timestamptz,
 pair_code text unique, pair_until timestamptz, linked_at timestamptz
);
create unique index store_one_passport on public.store_members(user_id) where user_id is not null;
create table public.store_final_entries (
 event_id uuid references public.store_events, member_id uuid references public.store_members,
 tickets bigint not null check(tickets>0), position integer not null check(position>0),
 drawn_at timestamptz not null default now(),
 primary key(event_id,member_id), unique(event_id,position)
);
create table public.store_final_actions (
 event_id uuid, position integer check(position between 1 and 3),
 action text check(action in ('accepted','declined','claimed')),
 acted_at timestamptz not null default now(),
 primary key(event_id,position,action),
 foreign key(event_id,position) references public.store_final_entries(event_id,position)
);
alter table public.store_plays add column makeup_at timestamptz;
alter table public.passport_activity_settings enable row level security;
alter table public.store_final_entries enable row level security;
alter table public.store_final_actions enable row level security;
revoke all on public.passport_activity_settings, public.store_final_entries, public.store_final_actions
 from public, anon, authenticated, service_role;
grant select,update on public.passport_activity_settings to service_role;
grant select,insert on public.store_final_entries, public.store_final_actions to service_role;

create function public.passport_activity(p_account uuid,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 uid uuid := auth.uid();
 pref public.passport_activity_settings;
 linked uuid;
 items jsonb;
begin
 if uid is null or uid is distinct from p_account then raise insufficient_privilege; end if;
 if p_action='enable' then
   insert into public.passport_activity_settings(account,enabled_at) values(uid,now())
   on conflict(account) do update set enabled_at=coalesce(passport_activity_settings.enabled_at,now()),disabled_at=null;
 elsif p_action='disable' then
   update public.passport_activity_settings set enabled_at=null,disabled_at=now(),pair_code=null,pair_until=null,linked_at=null where account=uid;
   update public.store_members set user_id=null where user_id=uid;
 elsif p_action='pair' then
   update public.passport_activity_settings set pair_code=upper(left(replace(gen_random_uuid()::text,'-',''),12)),
    pair_until=now()+interval '5 minutes' where account=uid and enabled_at is not null and linked_at is null;
 elsif p_action is distinct from 'read' then raise invalid_parameter_value; end if;
 select * into pref from public.passport_activity_settings where account=uid;
 if pref.enabled_at is null then return '{"enabled":false,"linked":false,"items":[]}'; end if;
 select id into linked from public.store_members where user_id=uid and marketing_consent and pref.linked_at is not null;
 select coalesce(jsonb_agg(x order by x.at desc),'[]') into items from (
   select created_at as at,site,event_type as action from public.user_events where user_id=uid
    and site in ('passport','kiwimu','map','shop')
    and event_type in ('site_visited','login_success','session_restored','quiz_completed','order_placed','map_checkin')
   union all select created_at,'gacha',kind from public.store_plays where member_id=linked
   union all select redeemed_at,'gacha','redeemed' from public.store_plays where member_id=linked and kind='draw' and redeemed_at is not null
   order by at desc limit 50
 ) x;
 return jsonb_build_object('enabled',true,'linked',linked is not null,'items',items)
   || case when p_action='pair' and pref.pair_until>now() then jsonb_build_object('code',pref.pair_code,'expires',pref.pair_until) else '{}' end;
end $$;
revoke all on function public.passport_activity(uuid,text) from public,anon;
grant execute on function public.passport_activity(uuid,text) to authenticated;

create function public.store_pair_passport(p_code text,p_phone text,p_name text,p_birth date)
returns jsonb language plpgsql set search_path='' as $$
declare uid uuid;
begin
 select account into uid from public.passport_activity_settings where pair_code=p_code
   and pair_until>clock_timestamp() and enabled_at is not null and linked_at is null for update;
 if found then
   update public.store_members set user_id=uid where phone=p_phone and name=p_name and birthday=p_birth
     and marketing_consent and user_id is null and not exists(select from public.store_members where user_id=uid);
   if found then
     update public.passport_activity_settings set pair_code=null,pair_until=null,linked_at=now() where account=uid;
     return '{"ok":true}';
   end if;
 end if;
 return '{"ok":false,"error":"no_match"}';
end $$;

-- The final list is a weighted random permutation without replacement.
-- Persist the entire eligible roster once. Declines advance through the first three only.
create function public.store_final(p_slug text,p_action text,p_position int)
returns jsonb language plpgsql set search_path='' as $$
declare
 ev public.store_events;
 winners jsonb;
 pos int;
 state text;
 drawn boolean;
begin
 select * into ev from public.store_events where slug=p_slug for update;
 if not found then return '{"ok":false,"error":"event_closed"}'; end if;
 select exists(select from public.store_final_entries where event_id=ev.id) into drawn;
 if p_action='draw' and not drawn then
   if not ev.is_active or public.store_gacha_today()<=ev.ends_on+3 or
      now() < timestamptz '2027-02-20 19:30:00+08' then
     return '{"ok":false,"error":"too_early"}';
   end if;
   insert into public.store_final_entries(event_id,member_id,tickets,position)
    select ev.id, member_id, tickets,
      row_number() over(order by -ln((('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint+1)/4294967297.0)/tickets,member_id)
    from (select member_id,sum(raffle_tickets) tickets from public.store_plays
      where event_id=ev.id and kind='draw' group by member_id having sum(raffle_tickets)>0) eligible;
   if not found then return '{"ok":false,"error":"no_entries"}'; end if;
   drawn:=true;
 end if;
 if not drawn then
   return jsonb_build_object('ok',true,'drawn',false,'tickets',
    (select coalesce(sum(raffle_tickets),0) from public.store_plays where event_id=ev.id and kind='draw'));
 end if;
 select min(position) into pos from public.store_final_entries e where e.event_id=ev.id and position<=3
   and not exists(select from public.store_final_actions a where a.event_id=e.event_id and a.position=e.position and a.action='declined');
 select case when bool_or(action='claimed') then 'claimed' when bool_or(action='accepted') then 'accepted' else 'waiting' end
   into state from public.store_final_actions where event_id=ev.id and position=pos;
 if p_action in ('accepted','claimed','declined') then
   if pos is null or p_position is distinct from pos or state='claimed' or
      (p_action='claimed' and state<>'accepted') or (p_action='accepted' and state<>'waiting') then
     return '{"ok":false,"error":"stale_winner"}';
   end if;
   insert into public.store_final_actions(event_id,position,action) values(ev.id,pos,p_action);
   return public.store_final(p_slug,'read',null);
 end if;
 select jsonb_agg(jsonb_build_object('rank',e.position,'name',left(m.name,1)||'○','last',right(m.phone,3))
   order by e.position) into winners from public.store_final_entries e join public.store_members m on m.id=e.member_id
   where e.event_id=ev.id and e.position<=3;
 return jsonb_build_object('ok',true,'drawn',true,'winners',winners,'position',pos,'state',state,
   'drawn_at',(select min(drawn_at) from public.store_final_entries where event_id=ev.id),
   'tickets',(select sum(tickets) from public.store_final_entries where event_id=ev.id),
   'contact',case when p_action='contact' and pos=p_position and state<>'claimed' then
     (select m.phone from public.store_final_entries e join public.store_members m on m.id=e.member_id
       where e.event_id=ev.id and e.position=pos) end);
end $$;

-- Use the original visit date, same daily uniqueness and entire calendar-week cap.
-- Only an authenticated manager may enter a documented outage.
CREATE FUNCTION public.store_makeup(
  p_slug text,p_phone text,p_day date,p_request_id uuid,p_profile jsonb,p_line_bonus boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_today date := p_day;
  v_event public.store_events;
  v_member public.store_members;
  v_play public.store_plays;
  v_prize jsonb;
  v_limit jsonb;
  v_rolled text;
  v_roll int;
  v_birth date;
  v_bonus boolean;
BEGIN
  SELECT * INTO v_event FROM public.store_events WHERE slug=p_slug FOR UPDATE;
  IF NOT FOUND OR NOT v_event.is_active OR p_day IS NULL OR p_request_id IS NULL
     OR p_day NOT BETWEEN v_event.starts_on AND v_event.ends_on
     OR p_day NOT BETWEEN public.store_gacha_today()-3 AND public.store_gacha_today()
     OR public.store_gacha_next_open_day(p_day)<>p_day
     OR EXISTS (SELECT FROM public.store_final_entries WHERE event_id=v_event.id)
  THEN RETURN '{"ok":false,"error":"makeup_closed"}'; END IF;
  IF p_profile->'consent' IS DISTINCT FROM 'true'::jsonb OR p_phone IS NULL OR p_phone !~ '^09[0-9]{8}$'
  THEN RETURN '{"ok":false,"error":"consent_required"}'; END IF;
  SELECT p.* INTO v_play FROM public.store_plays p JOIN public.store_members m ON p.member_id=m.id
   WHERE p.request_id=p_request_id AND p.event_id=v_event.id AND m.phone=p_phone AND p.played_on=p_day AND p.makeup_at IS NOT NULL;
  IF FOUND THEN RETURN public.store_gacha_play_json(v_play) || '{"replayed":true}'; END IF;
  -- 會員：已存在的資料不覆寫，避免別人輸入同一支手機就改掉姓名或同意狀態
  SELECT * INTO v_member FROM public.store_members WHERE phone = p_phone;
  IF NOT FOUND THEN
    IF p_profile IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'profile_required');
    END IF;
    BEGIN
      v_birth := (p_profile->>'birthday')::date;
    EXCEPTION WHEN data_exception THEN v_birth := NULL;
    END;
    IF coalesce(length(btrim(p_profile->>'name')), 0) NOT BETWEEN 1 AND 50
       OR v_birth IS NULL OR v_birth NOT BETWEEN DATE '1900-01-01' AND v_today
       OR coalesce(p_profile->>'consent_version', '') = '' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bad_profile');
    END IF;
    IF v_birth > (v_today - interval '18 years')::date AND p_profile->'guardian' IS DISTINCT FROM 'true'::jsonb THEN
      RETURN jsonb_build_object('ok', false, 'error', 'guardian_required');
    END IF;
    INSERT INTO public.store_members (phone, name, birthday, consent_at, consent_version,
                                      marketing_consent, marketing_consent_at, guardian_consent_at)
    VALUES (p_phone, btrim(p_profile->>'name'), v_birth, now(), p_profile->>'consent_version',
            p_profile->'marketing' IS NOT DISTINCT FROM 'true'::jsonb,
            CASE WHEN p_profile->'marketing' = 'true'::jsonb THEN now() END,
            CASE WHEN v_birth > (v_today - interval '18 years')::date THEN now() END)
    RETURNING * INTO v_member;
  END IF;

  IF v_member.name IS DISTINCT FROM btrim(p_profile->>'name') OR v_member.birthday IS DISTINCT FROM (p_profile->>'birthday')::date THEN
    RETURN '{"ok":false,"error":"no_match"}';
  END IF;
  IF EXISTS (SELECT 1 FROM public.store_plays WHERE event_id = v_event.id AND member_id = v_member.id
             AND played_on = v_today AND kind = 'draw') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_played');
  END IF;
  -- LINE@ 加送：只在第一次參加時有效
  v_bonus := coalesce(p_line_bonus, false) AND NOT EXISTS (
    SELECT 1 FROM public.store_plays WHERE event_id = v_event.id AND member_id = v_member.id AND kind = 'draw');

  -- 抽：gen_random_uuid 用系統的安全亂數，前 8 碼（32 位元）全是隨機值，取 0–999
  v_roll := (('x' || left(gen_random_uuid()::text, 8))::bit(32)::bigint % 1000)::int;
  SELECT x.p INTO v_prize FROM (
    SELECT e.p, sum((e.p->>'weight')::int) OVER (ORDER BY e.n) AS upto
    FROM jsonb_array_elements(v_event.prizes) WITH ORDINALITY e(p, n)) x
  WHERE v_roll < x.upto ORDER BY x.upto LIMIT 1;
  v_rolled := v_prize->>'id';

  -- 數量上限：每天，或每週（週一到週日）
  v_limit := v_event.caps->'limits'->v_rolled;
  IF v_limit IS NOT NULL AND (
    SELECT count(*) FROM public.store_plays
    WHERE event_id = v_event.id AND kind = 'draw' AND prize_id = v_rolled
      AND played_on BETWEEN date_trunc(v_limit->>'per', v_today::timestamp)::date
       AND date_trunc(v_limit->>'per',v_today::timestamp)::date + CASE v_limit->>'per' WHEN 'week' THEN 6 ELSE 0 END
  ) >= (v_limit->>'max')::int THEN
    SELECT p INTO v_prize FROM jsonb_array_elements(v_event.prizes) p WHERE p->>'id' = v_event.caps->>'fallback';
  END IF;

  INSERT INTO public.store_plays (event_id, member_id, kind, played_on, prize_id, prize_label, raffle_tickets,
                                  makeup_at, request_id, rolled_prize_id, line_bonus, redeem_from, expires_on)
  VALUES (v_event.id, v_member.id, 'draw', v_today, v_prize->>'id', v_prize->>'label',
          (v_prize->>'tickets')::int + v_bonus::int, now(), p_request_id, v_rolled, v_bonus,
          CASE v_prize->>'redeem' WHEN 'now' THEN v_today WHEN 'later' THEN v_today + 1 END,
          CASE WHEN v_prize->>'redeem' <> 'none' THEN public.store_gacha_next_open_day(v_today + 30) END)
  RETURNING * INTO v_play;
  RETURN public.store_gacha_play_json(v_play);
END $$;


revoke all on function public.store_makeup(text,text,date,uuid,jsonb,boolean), public.store_pair_passport(text,text,text,date),
 public.store_final(text,text,int) from public,anon,authenticated;
grant execute on function public.store_makeup(text,text,date,uuid,jsonb,boolean), public.store_pair_passport(text,text,text,date),
 public.store_final(text,text,int) to service_role;
