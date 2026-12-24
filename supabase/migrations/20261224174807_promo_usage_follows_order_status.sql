-- 2026-12-25 已套用正式庫。
-- 限次優惠碼：訂單取消時退回使用次數，取消後又恢復時重新算回。
-- 以 shop_promo_usages.state 為準，只有狀態真的改變才增減 used_count，重複取消不會重複退回。
-- 復原＝DROP TRIGGER sync_shop_promo_usage_on_order_status ON public.orders，並還原 20261013230000 的 reserve_shop_promo_usage；
-- 已退回的次數不會自動扣回。
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.sync_shop_promo_usage_on_order_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  promo_id uuid;
  now_cancelled boolean := coalesce(NEW.status = 'cancelled', false);
BEGIN
  SELECT promo_code_id INTO promo_id FROM public.shop_promo_usages WHERE order_id = NEW.order_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- 鎖定順序與 reserve／release 相同：先優惠碼、再使用紀錄。
  PERFORM 1 FROM public.promo_codes WHERE id = promo_id FOR UPDATE;
  UPDATE public.shop_promo_usages
    SET state = CASE WHEN now_cancelled THEN 'released' ELSE 'reserved' END
    WHERE order_id = NEW.order_id
      AND state = CASE WHEN now_cancelled THEN 'reserved' ELSE 'released' END;
  IF FOUND THEN
    -- 恢復的單本來就享有折扣，即使名額已被別人用掉仍照實計入。
    UPDATE public.promo_codes
      SET used_count = greatest(coalesce(used_count, 0) + CASE WHEN now_cancelled THEN -1 ELSE 1 END, 0)
      WHERE id = promo_id;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sync_shop_promo_usage_on_order_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sync_shop_promo_usage_on_order_status ON public.orders;
CREATE TRIGGER sync_shop_promo_usage_on_order_status AFTER UPDATE OF status ON public.orders
  FOR EACH ROW
  WHEN (coalesce(OLD.status = 'cancelled', false) IS DISTINCT FROM coalesce(NEW.status = 'cancelled', false))
  EXECUTE FUNCTION public.sync_shop_promo_usage_on_order_status();

-- 與 20261013230000 相同，只多一行：會員次數不計已取消的舊訂單。
CREATE OR REPLACE FUNCTION public.reserve_shop_promo_usage(
  p_code text, p_subtotal numeric, p_user_id uuid, p_order_id text, p_expected_discount numeric
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  promo public.promo_codes%ROWTYPE;
  usage public.shop_promo_usages%ROWTYPE;
  member_count bigint;
  discount numeric;
BEGIN
  IF p_order_id IS NULL OR p_order_id !~ '^ORD-[A-F0-9]{16}$'
    OR p_subtotal IS NULL OR p_subtotal < 0 OR p_subtotal > 100000000 OR trunc(p_subtotal) <> p_subtotal THEN
    RETURN jsonb_build_object('ok', false, 'reason', '訂單資訊格式不正確。');
  END IF;
  SELECT * INTO promo FROM public.promo_codes WHERE code = upper(btrim(p_code)) FOR UPDATE;
  IF NOT FOUND OR NOT coalesce(promo.is_active, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', '找不到此優惠碼或活動已停用。');
  END IF;
  IF promo.valid_from IS NOT NULL AND promo.valid_from > now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', '此優惠碼尚未生效。');
  END IF;
  IF promo.valid_until IS NOT NULL AND promo.valid_until < now() THEN
    RETURN jsonb_build_object('ok', false, 'reason', '此優惠碼已過期。');
  END IF;
  IF p_subtotal < coalesce(promo.min_order_amount, 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', '訂單未達此優惠的最低消費。');
  END IF;
  IF promo.discount_value IS NULL OR promo.discount_value <= 0
    OR promo.discount_type IS NULL OR promo.discount_type NOT IN ('fixed', 'percentage')
    OR (promo.discount_type = 'percentage' AND (promo.discount_value > 100 OR trunc(promo.discount_value * 100) <> promo.discount_value * 100))
    OR (promo.discount_type = 'fixed' AND trunc(promo.discount_value) <> promo.discount_value) THEN
    RETURN jsonb_build_object('ok', false, 'reason', '此優惠設定有誤，請聯繫我們確認。');
  END IF;
  discount := least(p_subtotal, CASE WHEN promo.discount_type = 'percentage'
    THEN round(p_subtotal * promo.discount_value / 100) ELSE promo.discount_value END);
  IF p_expected_discount IS NULL OR discount <> p_expected_discount THEN
    RETURN jsonb_build_object('ok', false, 'reason', '優惠內容已變更，請重新確認折扣。');
  END IF;
  IF promo.member_only AND p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', '這是會員限定優惠，請先登入。');
  END IF;
  -- Retrying the same server-generated reservation is idempotent; it cannot change owner/pricing.
  SELECT * INTO usage FROM public.shop_promo_usages WHERE order_id = p_order_id;
  IF FOUND THEN
    IF usage.promo_code_id = promo.id AND usage.user_id IS NOT DISTINCT FROM p_user_id
      AND usage.subtotal = p_subtotal AND usage.discount_amount = discount AND usage.state = 'reserved' THEN
      RETURN jsonb_build_object('ok', true, 'id', usage.id);
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', '此訂單優惠紀錄需重新確認。');
  END IF;
  IF promo.max_uses IS NOT NULL AND coalesce(promo.used_count, 0) >= promo.max_uses THEN
    RETURN jsonb_build_object('ok', false, 'reason', '此優惠碼已達使用上限。');
  END IF;
  IF promo.per_member_limit IS NOT NULL THEN
    IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', '請先登入使用此優惠。'); END IF;
    -- Include pre-migration orders and remove the overlap with new reservation rows.
    SELECT count(*) INTO member_count FROM (
      SELECT order_id FROM public.shop_promo_usages
        WHERE promo_code_id = promo.id AND user_id = p_user_id AND state = 'reserved'
      UNION
      SELECT order_id FROM public.orders
        WHERE user_id = p_user_id AND promo_code = promo.code AND checkout_site = 'shop'
          AND status IS DISTINCT FROM 'cancelled'
    ) history;
    IF member_count >= promo.per_member_limit THEN
      RETURN jsonb_build_object('ok', false, 'reason', '你已達此優惠的使用次數上限。');
    END IF;
  END IF;
  INSERT INTO public.shop_promo_usages(promo_code_id, order_id, user_id, subtotal, discount_amount)
    VALUES(promo.id, p_order_id, p_user_id, p_subtotal, discount) RETURNING * INTO usage;
  UPDATE public.promo_codes SET used_count = coalesce(used_count, 0) + 1 WHERE id = promo.id;
  RETURN jsonb_build_object('ok', true, 'id', usage.id);
END $$;

-- 一次性補正：過去已取消、但次數還沒退回的單。重跑不會重複退。
DO $$ BEGIN
  PERFORM 1 FROM public.promo_codes WHERE id IN (
    SELECT u.promo_code_id FROM public.shop_promo_usages u JOIN public.orders o USING (order_id)
      WHERE o.status = 'cancelled' AND u.state = 'reserved'
  ) ORDER BY id FOR UPDATE;
  WITH released AS (
    UPDATE public.shop_promo_usages u SET state = 'released' FROM public.orders o
      WHERE o.order_id = u.order_id AND o.status = 'cancelled' AND u.state = 'reserved'
      RETURNING u.promo_code_id
  ), totals AS (SELECT promo_code_id, count(*) AS n FROM released GROUP BY promo_code_id)
  UPDATE public.promo_codes p SET used_count = greatest(coalesce(p.used_count, 0) - totals.n, 0)
    FROM totals WHERE p.id = totals.promo_code_id;
END $$;
COMMIT;
