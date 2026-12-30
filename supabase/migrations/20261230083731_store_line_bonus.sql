-- LINE friend review: one additional in-store draw per Taipei date, with a staff-issued code.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.store_plays ADD COLUMN draw_slot smallint NOT NULL DEFAULT 1;
ALTER TABLE public.store_plays ADD CONSTRAINT store_plays_draw_slot_check CHECK (draw_slot=1 OR (kind='draw' AND draw_slot=2));
ALTER TABLE public.store_plays DROP CONSTRAINT store_plays_event_id_member_id_played_on_kind_key;
ALTER TABLE public.store_plays ADD CONSTRAINT store_plays_daily_slot_unique UNIQUE(event_id,member_id,played_on,kind,draw_slot);

CREATE TABLE public.store_line_approvals (
  event_id uuid NOT NULL REFERENCES public.store_events(id) ON DELETE RESTRICT,
  member_id uuid NOT NULL REFERENCES public.store_members(id) ON DELETE CASCADE,
  approved_on date NOT NULL,
  code text NOT NULL CHECK(code ~ '^[0-9A-F]{8}$'),
  approved_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  PRIMARY KEY(event_id,member_id,approved_on)
);
ALTER TABLE public.store_line_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_line_approvals FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.store_line_approvals TO service_role;

CREATE FUNCTION public.store_gacha_approve_line(p_slug text,p_phone text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  ev public.store_events;
  member public.store_members;
  approval public.store_line_approvals;
  d date := public.store_gacha_today();
BEGIN
  SELECT * INTO ev FROM public.store_events WHERE slug=p_slug AND is_active AND d BETWEEN starts_on AND ends_on FOR UPDATE;
  IF NOT FOUND OR public.store_gacha_next_open_day(d)<>d THEN RETURN '{"ok":false,"error":"event_closed"}'; END IF;
  SELECT * INTO member FROM public.store_members WHERE phone=p_phone;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.store_plays WHERE event_id=ev.id AND member_id=member.id AND played_on=d AND kind='draw' AND draw_slot=1) THEN
    RETURN '{"ok":false,"error":"line_base_required"}';
  END IF;
  IF EXISTS(SELECT 1 FROM public.store_plays WHERE event_id=ev.id AND member_id=member.id AND played_on=d AND kind='draw' AND draw_slot=2) THEN
    RETURN '{"ok":false,"error":"line_bonus_used"}';
  END IF;
  INSERT INTO public.store_line_approvals(event_id,member_id,approved_on,code)
  VALUES(ev.id,member.id,d,upper(left(gen_random_uuid()::text,8))) ON CONFLICT DO NOTHING;
  SELECT * INTO approval FROM public.store_line_approvals WHERE event_id=ev.id AND member_id=member.id AND approved_on=d;
  RETURN jsonb_build_object('ok',true,'code',approval.code,'date',d);
END $$;

CREATE FUNCTION public.store_gacha_draw_with_line(
  p_slug text, p_phone text, p_code text, p_request_id uuid, p_client_key text,
  p_profile jsonb DEFAULT NULL, p_bonus_code text DEFAULT NULL)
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
  v_bonus   boolean := false;
  v_slot    smallint := 1;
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
    IF p_bonus_code IS NOT NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_bonus_required');
    END IF;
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

  IF p_bonus_code IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.store_plays WHERE event_id = v_event.id AND member_id = v_member.id
               AND played_on = v_today AND kind = 'draw') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_played');
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM public.store_plays WHERE event_id=v_event.id AND member_id=v_member.id
                   AND played_on=v_today AND kind='draw' AND draw_slot=1) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_bonus_required');
    END IF;
    IF EXISTS (SELECT 1 FROM public.store_plays WHERE event_id=v_event.id AND member_id=v_member.id
               AND played_on=v_today AND kind='draw' AND draw_slot=2) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_bonus_used');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.store_line_approvals WHERE event_id=v_event.id AND member_id=v_member.id
                   AND approved_on=v_today AND code=p_bonus_code AND consumed_at IS NULL) THEN
      INSERT INTO public.staff_auth_attempts(bucket_key,success) VALUES(v_bucket,false);
      RETURN jsonb_build_object('ok', false, 'error', 'line_bonus_required');
    END IF;
    v_slot := 2;
    -- Retain the original first-participation raffle ticket, now staff verified.
    v_bonus := NOT EXISTS (SELECT 1 FROM public.store_plays WHERE event_id=v_event.id AND member_id=v_member.id
                              AND kind='draw' AND (played_on<v_today OR line_bonus));
  END IF;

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
                                  request_id, rolled_prize_id, line_bonus, redeem_from, expires_on, draw_slot)
  VALUES (v_event.id, v_member.id, 'draw', v_today, v_prize->>'id', v_prize->>'label',
          (v_prize->>'tickets')::int + v_bonus::int, p_request_id, v_rolled, v_bonus,
          CASE v_prize->>'redeem' WHEN 'now' THEN v_today WHEN 'later' THEN v_today + 1 END,
          CASE WHEN v_prize->>'redeem' <> 'none' THEN public.store_gacha_next_open_day(v_today + 30) END, v_slot)
  RETURNING * INTO v_play;
  IF v_slot=2 THEN
    UPDATE public.store_line_approvals SET consumed_at=now() WHERE event_id=v_event.id AND member_id=v_member.id AND approved_on=v_today;
  END IF;
  RETURN public.store_gacha_play_json(v_play);
END $$;

-- Old deployed clients may still send the self-declared raffle checkbox; keep the old API stable, without granting bonus.
CREATE OR REPLACE FUNCTION public.store_gacha_draw(
  p_slug text,p_phone text,p_code text,p_request_id uuid,p_client_key text,
  p_profile jsonb DEFAULT NULL,p_line_bonus boolean DEFAULT false)
RETURNS jsonb LANGUAGE sql SET search_path='' AS $$
 SELECT public.store_gacha_draw_with_line(p_slug,p_phone,p_code,p_request_id,p_client_key,p_profile,NULL)
$$;
REVOKE ALL ON FUNCTION public.store_gacha_approve_line(text,text), public.store_gacha_draw_with_line(text,text,text,uuid,text,jsonb,text), public.store_gacha_draw(text,text,text,uuid,text,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.store_gacha_approve_line(text,text), public.store_gacha_draw_with_line(text,text,text,uuid,text,jsonb,text), public.store_gacha_draw(text,text,text,uuid,text,jsonb,boolean) TO service_role;
