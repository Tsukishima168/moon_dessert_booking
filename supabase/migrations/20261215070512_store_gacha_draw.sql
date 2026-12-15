-- 來店扭蛋：抽獎、核銷、生日禮、店員今日資訊
-- 目標：moon_map（xlqwfaailjyvsycjnzkz）。只新增欄位與函式，不改、不刪舊資料。由 migration 工具包在交易內執行。
-- 所有函式只准後端（service_role）呼叫；店員密碼由後端先驗過，才呼叫 redeem／birthday／staff_today。
SET LOCAL lock_timeout = '3s';

-- [1] 補欄位
ALTER TABLE public.store_members
  ADD COLUMN guardian_consent_at timestamptz;               -- 未滿 18 歲：已取得法定代理人同意的時間
ALTER TABLE public.store_plays
  ADD COLUMN request_id      uuid UNIQUE,                   -- 同一次抽獎斷線重送，回傳同一個結果
  ADD COLUMN rolled_prize_id text,                          -- 系統原本抽到的獎；和 prize_id 不同＝因數量上限改獎
  ADD COLUMN line_bonus      boolean NOT NULL DEFAULT false,-- 這次有加 LINE@ 的那張摸彩券
  ADD COLUMN redeem_from     date;                          -- 最早可兌換日；NULL＝沒有東西要兌換
-- 生日禮、LINE@ 加送：同一活動每人各限 1 次
CREATE UNIQUE INDEX store_plays_birthday_once   ON public.store_plays (event_id, member_id) WHERE kind = 'birthday';
CREATE UNIQUE INDEX store_plays_line_bonus_once ON public.store_plays (event_id, member_id) WHERE line_bonus;

-- [2] 今天（台灣日期）。所有「今天」都從這裡取，避免清晨 0–8 點算成前一天。
CREATE FUNCTION public.store_gacha_today() RETURNS date
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (pg_catalog.now() AT TIME ZONE 'Asia/Taipei')::date
$$;

-- [3] 期限遇店休就順延到下一個營業日。順序和網站一致：加休 ＞ 特別開店 ＞ 每週公休。
CREATE FUNCTION public.store_gacha_next_open_day(p_day date) RETURNS date
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  h jsonb := (SELECT setting_value FROM public.business_settings WHERE setting_key = 'business_hours');
  d date := p_day;
BEGIN
  FOR i IN 1..60 LOOP
    IF NOT coalesce(h->'special_closures' ? d::text, false)
       AND (coalesce(h->'special_openings' ? d::text, false)
            OR NOT coalesce(h->'closed_days', '[1]'::jsonb) @> to_jsonb(extract(dow FROM d)::int)) THEN
      RETURN d;
    END IF;
    d := d + 1;
  END LOOP;
  RETURN p_day;
END $$;

-- [4] 獎池設定檢查：機率合計 1000‰、代號不重複、達上限時改發的獎存在而且本身沒有上限。
--     設定有錯就不能啟用活動。
CREATE FUNCTION public.store_gacha_config_ok(p_prizes jsonb, p_caps jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
    count(*) > 0
    AND sum((p->>'weight')::int) = 1000
    AND bool_and(coalesce((p->>'weight')::int >= 0 AND p->>'id' <> '' AND p->>'label' <> ''
                 AND p->>'redeem' IN ('now', 'later', 'none') AND (p->>'tickets')::int >= 0, false))
    AND count(DISTINCT p->>'id') = count(*)
    AND bool_or(p->>'id' = p_caps->>'fallback')
    AND NOT coalesce(p_caps->'limits' ? (p_caps->>'fallback'), false)
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(coalesce(p_caps->'limits', '{}'::jsonb)) l
      WHERE coalesce(l.value->>'per' NOT IN ('day', 'week'), true)
         OR coalesce((l.value->>'max')::int < 0, true)
         OR NOT p_prizes @> jsonb_build_array(jsonb_build_object('id', l.key))),
    false)
  FROM jsonb_array_elements(p_prizes) p
$$;
ALTER TABLE public.store_events ADD CONSTRAINT store_events_active_config_ok
  CHECK (NOT is_active OR public.store_gacha_config_ok(prizes, caps));

-- [5] 抽獎。認證碼正確才會建立會員，所以沒到店的人無法塞資料進來。
--     p_profile 只有第一次參加才需要：{name, birthday, consent_version, marketing, guardian}
CREATE FUNCTION public.store_gacha_draw(
  p_slug text, p_phone text, p_code text, p_request_id uuid, p_client_key text,
  p_profile jsonb DEFAULT NULL, p_line_bonus boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_today   date := public.store_gacha_today();
  v_bucket  text := 'store_code:' || p_client_key;
  v_event   public.store_events;
  v_member  public.store_members;
  v_play    public.store_plays;
  v_prize   jsonb;
  v_limit   jsonb;
  v_rolled  text;
  v_roll    int;
  v_birth   date;
  v_bonus   boolean;
BEGIN
  IF p_request_id IS NULL OR coalesce(length(p_client_key), 0) < 8 THEN
    RAISE EXCEPTION 'request_id and client_key are required';
  END IF;
  IF p_phone IS NULL OR p_phone !~ '^09[0-9]{8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_phone');
  END IF;

  -- 認證碼：同一來源 15 分鐘內錯 20 次就先擋下；先排隊，避免同時大量送出繞過計數
  PERFORM pg_advisory_xact_lock(hashtextextended(v_bucket, 0));
  IF (SELECT count(*) FROM public.staff_auth_attempts
      WHERE bucket_key = v_bucket AND NOT success AND attempted_at > now() - interval '15 minutes') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_attempts');
  END IF;
  SELECT * INTO v_event FROM public.store_events
    WHERE slug = p_slug AND is_active AND v_today BETWEEN starts_on AND ends_on;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'event_closed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.store_daily_codes
                 WHERE event_id = v_event.id AND valid_on = v_today AND code = p_code) THEN
    INSERT INTO public.staff_auth_attempts (bucket_key, success) VALUES (v_bucket, false);
    RETURN jsonb_build_object('ok', false, 'error', 'bad_code');
  END IF;

  -- 鎖住活動列：同一活動的抽獎一個一個來，最後一個名額不會被兩人同時抽走
  SELECT * INTO v_event FROM public.store_events WHERE id = v_event.id FOR UPDATE;

  -- 斷線重送：同一個請求、同一支手機，回傳原本的結果，不重抽
  SELECT p.* INTO v_play FROM public.store_plays p
    JOIN public.store_members m ON m.id = p.member_id
    WHERE p.request_id = p_request_id AND m.phone = p_phone AND p.event_id = v_event.id;
  IF FOUND THEN
    RETURN public.store_gacha_play_json(v_play) || '{"replayed": true}';
  END IF;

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
      AND played_on BETWEEN date_trunc(v_limit->>'per', v_today::timestamp)::date AND v_today
  ) >= (v_limit->>'max')::int THEN
    SELECT p INTO v_prize FROM jsonb_array_elements(v_event.prizes) p WHERE p->>'id' = v_event.caps->>'fallback';
  END IF;

  INSERT INTO public.store_plays (event_id, member_id, kind, played_on, prize_id, prize_label, raffle_tickets,
                                  request_id, rolled_prize_id, line_bonus, redeem_from, expires_on)
  VALUES (v_event.id, v_member.id, 'draw', v_today, v_prize->>'id', v_prize->>'label',
          (v_prize->>'tickets')::int + v_bonus::int, p_request_id, v_rolled, v_bonus,
          CASE v_prize->>'redeem' WHEN 'now' THEN v_today WHEN 'later' THEN v_today + 1 END,
          CASE WHEN v_prize->>'redeem' <> 'none' THEN public.store_gacha_next_open_day(v_today + 30) END)
  RETURNING * INTO v_play;
  RETURN public.store_gacha_play_json(v_play);
END $$;

-- 給客人看的結果；不含姓名、手機、會員編號，也不含改獎紀錄
CREATE FUNCTION public.store_gacha_play_json(p public.store_plays) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('ok', true, 'play_id', p.id, 'prize_id', p.prize_id, 'prize_label', p.prize_label,
    'raffle_tickets', p.raffle_tickets, 'redeem_from', p.redeem_from, 'expires_on', p.expires_on,
    'redeemed', p.redeemed_at IS NOT NULL)
$$;

-- [6] 核銷：一個條件式更新完成，兩支手機同時按也只會成功一次
CREATE FUNCTION public.store_gacha_redeem(p_play_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_today date := public.store_gacha_today();
  v_play  public.store_plays;
BEGIN
  UPDATE public.store_plays SET redeemed_at = now()
    WHERE id = p_play_id AND redeemed_at IS NULL AND v_today BETWEEN redeem_from AND expires_on
    RETURNING * INTO v_play;
  IF FOUND THEN
    RETURN public.store_gacha_play_json(v_play);
  END IF;
  SELECT * INTO v_play FROM public.store_plays WHERE id = p_play_id;
  RETURN jsonb_build_object('ok', false, 'error', CASE
    WHEN NOT FOUND                   THEN 'not_found'
    WHEN v_play.redeemed_at IS NOT NULL THEN 'already_redeemed'
    WHEN v_play.redeem_from IS NULL  THEN 'nothing_to_redeem'
    WHEN v_today < v_play.redeem_from THEN 'too_early'
    ELSE 'expired' END);
END $$;

-- [7] 生日禮：店員看過證件、交出布丁後登記，當下就算已領
CREATE FUNCTION public.store_gacha_birthday(p_slug text, p_phone text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_today  date := public.store_gacha_today();
  v_event  uuid;
  v_member public.store_members;
BEGIN
  SELECT id INTO v_event FROM public.store_events
    WHERE slug = p_slug AND is_active AND v_today BETWEEN starts_on AND ends_on;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'event_closed'); END IF;
  SELECT * INTO v_member FROM public.store_members WHERE phone = p_phone;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'no_member'); END IF;
  IF extract(month FROM v_member.birthday) <> extract(month FROM v_today) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_birthday_month');
  END IF;
  INSERT INTO public.store_plays (event_id, member_id, kind, played_on, prize_id, prize_label,
                                  redeem_from, expires_on, redeemed_at)
  VALUES (v_event, v_member.id, 'birthday', v_today, 'birthday_pudding', '生日禮：經典烤布丁一個',
          v_today, v_today, now())
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'already_claimed'); END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- [8] 店員頁：今天的認證碼（沒有就產生 6 位數）、今天抽了幾次、有上限的獎還剩幾個
CREATE FUNCTION public.store_gacha_staff_today(p_slug text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_today date := public.store_gacha_today();
  v_event public.store_events;
BEGIN
  SELECT * INTO v_event FROM public.store_events
    WHERE slug = p_slug AND is_active AND v_today BETWEEN starts_on AND ends_on;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'event_closed'); END IF;
  INSERT INTO public.store_daily_codes (event_id, valid_on, code)
  VALUES (v_event.id, v_today,
          lpad((('x' || left(gen_random_uuid()::text, 8))::bit(32)::bigint % 1000000)::text, 6, '0'))
  ON CONFLICT (event_id, valid_on) DO NOTHING;
  RETURN jsonb_build_object('ok', true, 'date', v_today,
    'code', (SELECT code FROM public.store_daily_codes WHERE event_id = v_event.id AND valid_on = v_today),
    'plays', (SELECT count(*) FROM public.store_plays
              WHERE event_id = v_event.id AND played_on = v_today AND kind = 'draw'),
    'remaining', (SELECT coalesce(jsonb_object_agg(l.key, greatest(0, (l.value->>'max')::int - (
        SELECT count(*) FROM public.store_plays s
        WHERE s.event_id = v_event.id AND s.kind = 'draw' AND s.prize_id = l.key
          AND s.played_on BETWEEN date_trunc(l.value->>'per', v_today::timestamp)::date AND v_today))), '{}'::jsonb)
      FROM jsonb_each(coalesce(v_event.caps->'limits', '{}'::jsonb)) l));
END $$;

-- [9] 權限：本庫預設會把新函式開給 anon，逐一收回；最後自我檢查，有漏就整筆回滾
DO $$
DECLARE f regprocedure; n int := 0;
BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'store\_gacha\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION '% 仍對前端開放', f;
    END IF;
    n := n + 1;
  END LOOP;
  IF n <> 8 THEN RAISE EXCEPTION '函式數量應為 8，實際 %', n; END IF;
END $$;

-- 復原（抽獎紀錄保留，只移除這次新增的函式與欄位；執行前先備份 store_plays、store_members）：
-- ALTER TABLE public.store_events DROP CONSTRAINT store_events_active_config_ok;
-- DROP FUNCTION public.store_gacha_draw(text,text,text,uuid,text,jsonb,boolean), public.store_gacha_redeem(uuid),
--   public.store_gacha_birthday(text,text), public.store_gacha_staff_today(text), public.store_gacha_config_ok(jsonb,jsonb),
--   public.store_gacha_next_open_day(date), public.store_gacha_today();
-- DROP FUNCTION public.store_gacha_play_json(public.store_plays);
-- DROP INDEX public.store_plays_birthday_once, public.store_plays_line_bonus_once;
-- ALTER TABLE public.store_plays DROP COLUMN request_id, DROP COLUMN rolled_prize_id, DROP COLUMN line_bonus, DROP COLUMN redeem_from;
-- ALTER TABLE public.store_members DROP COLUMN guardian_consent_at;
