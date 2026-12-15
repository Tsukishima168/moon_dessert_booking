-- Penso 2026-12-15 確認執行，已套用正式庫 moon_map。
-- 補強兩個事件寫入 RPC。參數、權限不變，不動任何既有資料。
SET LOCAL lock_timeout = '3s';

-- [1] 前端版：下單、付款、來店扭蛋只能由後端記錄，前端自報一律拒絕
CREATE OR REPLACE FUNCTION public.insert_user_event(
  p_event_type text, p_site text, p_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_id uuid;
  v_re constant text := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
BEGIN
  IF p_event_type IN ('order_placed', 'order_paid', 'line_friend_added') OR p_event_type LIKE 'store\_%' THEN
    RAISE EXCEPTION 'event type % is server-only', p_event_type USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.user_events (user_id, event_type, site, metadata, anon_id)
  VALUES (auth.uid(), p_event_type, p_site,
    CASE WHEN jsonb_typeof(p_metadata) = 'object' THEN p_metadata - 'member_id' ELSE p_metadata END,
    CASE WHEN p_metadata->>'anon_id' ~ v_re THEN (p_metadata->>'anon_id')::uuid END)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- [2] 後端版：會員編號不存在時欄位存 NULL，事件照樣留下；
--     編號只存在欄位、不留在 metadata，會員刪除後就不會殘留
CREATE OR REPLACE FUNCTION public.insert_user_event_for_user(
  p_user_id uuid, p_event_type text, p_site text, p_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  v_id uuid;
  v_member uuid;
  v_re constant text := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
BEGIN
  IF p_metadata->>'member_id' ~ v_re THEN
    SELECT id INTO v_member FROM public.store_members WHERE id = (p_metadata->>'member_id')::uuid;
  END IF;
  INSERT INTO public.user_events (user_id, event_type, site, metadata, anon_id, member_id)
  VALUES (p_user_id, p_event_type, p_site,
    CASE WHEN jsonb_typeof(p_metadata) = 'object' THEN p_metadata - 'member_id' ELSE p_metadata END,
    CASE WHEN p_metadata->>'anon_id' ~ v_re THEN (p_metadata->>'anon_id')::uuid END,
    v_member)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- [3] 自我檢查：版本數或權限不對就整筆回滾
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('insert_user_event','insert_user_event_for_user')) <> 2
  OR NOT has_function_privilege('anon','public.insert_user_event(text,text,jsonb)','EXECUTE')
  OR has_function_privilege('anon','public.insert_user_event_for_user(uuid,text,text,jsonb)','EXECUTE')
  OR has_function_privilege('authenticated','public.insert_user_event_for_user(uuid,text,text,jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'insert_user_event RPC 版本或權限不正確';
  END IF;
END $$;

-- 復原：把兩個函式改回 20261215023847_store_gacha_identity.sql [7] 的內容。
