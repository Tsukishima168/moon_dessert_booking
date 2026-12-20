-- 來店扭蛋四張表＋跨站匿名足跡欄位（Penso 2026-12-15 確認執行）
-- 目標：moon_map（xlqwfaailjyvsycjnzkz）。只新增，不改、不刪舊資料。由 migration 工具包在交易內執行。
SET LOCAL lock_timeout = '3s';

-- [1] 活動設定（獎池、每日／每週上限）
CREATE TABLE public.store_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       text NOT NULL UNIQUE,
  name       text NOT NULL,
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  is_active  boolean NOT NULL DEFAULT false,
  prizes     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(prizes) = 'array'),
  caps       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(caps) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);

-- [2] 來店會員（手機為主鍵值；含個資）
CREATE TABLE public.store_members (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone                text NOT NULL UNIQUE CHECK (phone ~ '^09[0-9]{8}$'),
  name                 text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 50),
  birthday             date NOT NULL CHECK (birthday >= DATE '1900-01-01'),
  consent_at           timestamptz NOT NULL,
  consent_version      text NOT NULL,
  marketing_consent    boolean NOT NULL DEFAULT false,
  marketing_consent_at timestamptz,
  line_user_id         text UNIQUE,
  user_id              uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_members_user_id_idx ON public.store_members (user_id) WHERE user_id IS NOT NULL;

-- [3] 每日認證碼
CREATE TABLE public.store_daily_codes (
  event_id   uuid NOT NULL REFERENCES public.store_events(id) ON DELETE CASCADE,
  valid_on   date NOT NULL,
  code       text NOT NULL CHECK (length(code) BETWEEN 4 AND 12),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, valid_on)
);

-- [4] 抽獎與核銷紀錄（同一活動、同一會員、同一天只能抽 1 次；生日禮另計）
CREATE TABLE public.store_plays (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       uuid NOT NULL REFERENCES public.store_events(id) ON DELETE RESTRICT,
  member_id      uuid NOT NULL REFERENCES public.store_members(id) ON DELETE CASCADE,
  kind           text NOT NULL DEFAULT 'draw' CHECK (kind IN ('draw', 'birthday')),
  played_on      date NOT NULL DEFAULT (now() AT TIME ZONE 'Asia/Taipei')::date,
  prize_id       text NOT NULL,
  prize_label    text NOT NULL,
  raffle_tickets integer NOT NULL DEFAULT 0 CHECK (raffle_tickets >= 0),
  expires_on     date,
  redeemed_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, member_id, played_on, kind)
);
CREATE INDEX store_plays_member_idx ON public.store_plays (member_id);
CREATE INDEX store_plays_cap_idx ON public.store_plays (event_id, prize_id, played_on);

-- [5] 只准後端（service_role）存取。本庫預設會把新表全開給 anon，必須明確收回。
ALTER TABLE public.store_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_members     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_daily_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_plays       ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_events, public.store_members, public.store_daily_codes, public.store_plays
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.store_events, public.store_members, public.store_daily_codes, public.store_plays TO service_role;

-- [6] 足跡與訂單加欄位（皆可空，舊資料不動）
ALTER TABLE public.user_events
  ADD COLUMN anon_id uuid,
  ADD COLUMN member_id uuid REFERENCES public.store_members(id) ON DELETE SET NULL;
CREATE INDEX idx_user_events_anon_id   ON public.user_events (anon_id, created_at DESC) WHERE anon_id IS NOT NULL;
CREATE INDEX idx_user_events_member_id ON public.user_events (member_id, created_at DESC) WHERE member_id IS NOT NULL;
ALTER TABLE public.orders ADD COLUMN anon_id uuid;
CREATE INDEX idx_orders_anon_id ON public.orders (anon_id) WHERE anon_id IS NOT NULL;

-- [7] RPC：參數不變，從 p_metadata 讀 anon_id。格式錯就存 NULL，不擋寫入。
--     若改成多一個參數，會與舊版並存，舊呼叫可能因無法判斷版本而失敗。
CREATE OR REPLACE FUNCTION public.insert_user_event(
  p_event_type text, p_site text, p_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_id uuid;
  v_re constant text := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
BEGIN
  -- 前端可呼叫，所以不接受 member_id
  INSERT INTO public.user_events (user_id, event_type, site, metadata, anon_id)
  VALUES (auth.uid(), p_event_type, p_site, p_metadata,
    CASE WHEN p_metadata->>'anon_id' ~ v_re THEN (p_metadata->>'anon_id')::uuid END)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.insert_user_event_for_user(
  p_user_id uuid, p_event_type text, p_site text, p_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_id uuid;
  v_re constant text := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
BEGIN
  INSERT INTO public.user_events (user_id, event_type, site, metadata, anon_id, member_id)
  VALUES (p_user_id, p_event_type, p_site, p_metadata,
    CASE WHEN p_metadata->>'anon_id'   ~ v_re THEN (p_metadata->>'anon_id')::uuid END,
    CASE WHEN p_metadata->>'member_id' ~ v_re THEN (p_metadata->>'member_id')::uuid END)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- [8] 自我檢查：有任何對外權限或 RPC 雙版本，整筆回滾
DO $$
DECLARE t text; r text; p text;
BEGIN
  FOREACH t IN ARRAY ARRAY['store_events','store_members','store_daily_codes','store_plays'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.'||t)::regclass) THEN
      RAISE EXCEPTION 'RLS 未開啟：%', t;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      FOREACH p IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
        IF has_table_privilege(r, 'public.'||t, p) THEN
          RAISE EXCEPTION '% 仍有 % 的 % 權限', r, t, p;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('insert_user_event','insert_user_event_for_user')) <> 2 THEN
    RAISE EXCEPTION 'insert_user_event RPC 出現多個版本';
  END IF;
  IF has_function_privilege('anon','public.insert_user_event_for_user(uuid,text,text,jsonb)','EXECUTE')
  OR has_function_privilege('authenticated','public.insert_user_event_for_user(uuid,text,text,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'insert_user_event_for_user 不可對前端開放';
  END IF;
END $$;

-- 復原（會刪除 store_ 表內所有資料，執行前先備份）：
-- 1) 先把兩個 RPC 還原成 20260318000001_phase2_user_events.sql 的 INSERT（不含 anon_id／member_id），參數與權限不變
-- 2) ALTER TABLE public.user_events DROP COLUMN member_id, DROP COLUMN anon_id;
-- 3) ALTER TABLE public.orders DROP COLUMN anon_id;
-- 4) DROP TABLE public.store_plays, public.store_daily_codes, public.store_members, public.store_events;
