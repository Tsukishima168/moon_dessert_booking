-- 商城下單 API（POST /api/order）每分鐘限流表與原子計數函式。
-- 防止惡意短時間連送假單佔滿每日自取名額並外寄確認信。
-- 不儲存原始 IP，僅存放由伺服器密鑰 HMAC-SHA256 產生的每分鐘雜湊鍵，超過 1 小時自動清理。

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.shop_order_rate_limits (
  key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 1
);

COMMENT ON TABLE public.shop_order_rate_limits IS '商城下單 API 每分鐘限流計數（僅存 HMAC 雜湊鍵，不含原始 IP）';

ALTER TABLE public.shop_order_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.shop_order_rate_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.shop_order_rate_limits TO service_role;

CREATE INDEX IF NOT EXISTS shop_order_rate_retention_idx
  ON public.shop_order_rate_limits(created_at);

CREATE OR REPLACE FUNCTION public.consume_shop_order_rate_limit(
  p_rate_key text,
  p_max_requests integer DEFAULT 5
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_max_requests, 5), 100));
  v_count integer;
BEGIN
  IF p_rate_key IS NULL OR char_length(p_rate_key) NOT BETWEEN 16 AND 128 THEN
    RETURN false;
  END IF;

  INSERT INTO public.shop_order_rate_limits(key, request_count)
  VALUES (p_rate_key, 1)
  ON CONFLICT (key) DO UPDATE
    SET request_count = shop_order_rate_limits.request_count + 1
    WHERE shop_order_rate_limits.request_count < v_limit
  RETURNING request_count INTO v_count;

  -- 僅在放行時順手清理超過 1 小時的過期計數鍵，避免超限攻擊放大寫入競爭
  IF v_count IS NOT NULL THEN
    DELETE FROM public.shop_order_rate_limits
    WHERE created_at < now() - interval '1 hour';
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_shop_order_rate_limit(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_shop_order_rate_limit(text, integer) TO service_role;

COMMIT;
