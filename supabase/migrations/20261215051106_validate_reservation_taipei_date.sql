-- Penso 2026-12-15 確認執行，已套用正式庫 moon_map。
-- validate_reservation 改用台灣日期計算預訂天數；原本用 CURRENT_DATE（UTC），台灣 00:00–08:00 會差一天。
-- 只改 today 這一行，參數、回傳、權限、其他判斷不變。復原＝把該行改回 today := CURRENT_DATE;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.validate_reservation(pickup_date date, is_rush_order boolean DEFAULT false)
 RETURNS TABLE(valid boolean, reason text, min_date date, max_date date)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  settings JSONB;
  min_days INTEGER;
  max_days INTEGER;
  allow_rush BOOLEAN;
  today DATE;
  days_diff INTEGER;
BEGIN
  SELECT setting_value INTO settings FROM business_settings WHERE setting_key = 'reservation_rules';
  min_days := (settings->>'min_advance_days')::INTEGER;
  max_days := (settings->>'max_advance_days')::INTEGER;
  allow_rush := (settings->>'allow_rush_orders')::BOOLEAN;
  
  today := (now() AT TIME ZONE 'Asia/Taipei')::date;
  days_diff := pickup_date - today;
  
  IF pickup_date < today THEN RETURN QUERY SELECT false, '無法預訂過去的日期', today + min_days, today + max_days; RETURN; END IF;
  
  IF days_diff < min_days THEN
    IF allow_rush AND is_rush_order THEN
      RETURN QUERY SELECT true, format('急單預訂(需加價 %s%%)', (settings->>'rush_order_fee_percentage')::INTEGER), today + min_days, today + max_days;
    ELSE
      RETURN QUERY SELECT false, format('請至少提前 %s 天預訂', min_days), today + min_days, today + max_days;
    END IF;
    RETURN;
  END IF;
  
  IF days_diff > max_days THEN RETURN QUERY SELECT false, format('最多只能提前 %s 天預訂', max_days), today + min_days, today + max_days; RETURN; END IF;
  
  RETURN QUERY SELECT true, '符合預訂規則'::TEXT, today + min_days, today + max_days;
END;
$function$;
