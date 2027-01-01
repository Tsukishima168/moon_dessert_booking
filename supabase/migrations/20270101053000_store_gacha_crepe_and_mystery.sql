-- 2027-01-01: 來店扭蛋獎池調整（tsuki-daily-2027）
-- 1. 原提拉米蘇（3%、日限 2、當場領）改為「經典十勝低糖千層一片」（3%、日限 2、當場領）
-- 2. 新增神秘隱藏獎項（代號 mystery，2%、週限 3、當場領），公開列表遮罩為「神秘隱藏獎項」
--    label 在此只放佔位字；實際品名於上線時另行以 DML 寫入，不進版控
-- 3. Kiwimu 祝福由 615 調整為 595，總權重維持 1000，達上限降級維持 classic pudding
SET LOCAL lock_timeout = '3s';

UPDATE public.store_events
SET
  prizes = '[
    {"id":"basque","label":"北海道經典巴斯克 6 吋","weight":5,"redeem":"later","tickets":0},
    {"id":"crepe","label":"經典十勝低糖千層一片","weight":30,"redeem":"now","tickets":0},
    {"id":"mystery","label":"神秘獎項","weight":20,"redeem":"now","tickets":0,"hidden":true,"public_label":"神秘隱藏獎項"},
    {"id":"pudding","label":"經典烤布丁一個","weight":100,"redeem":"later","tickets":0},
    {"id":"drink20","label":"飲品折 NT$20","weight":250,"redeem":"later","tickets":0},
    {"id":"blessing","label":"Kiwimu 祝福","weight":595,"redeem":"none","tickets":1}
  ]'::jsonb,
  caps = '{
    "limits": {
      "basque": {"max": 1, "per": "week"},
      "crepe": {"max": 2, "per": "day"},
      "mystery": {"max": 3, "per": "week"}
    },
    "fallback": "pudding"
  }'::jsonb
WHERE slug = 'tsuki-daily-2027';
