#!/usr/bin/env python3
"""來店扭蛋 SQL 測試。自建一次性 PostgreSQL（只開 Unix socket），不接受連線字串，也不讀任何 env。"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json, os, shutil, subprocess, sys, tempfile, uuid

repo = Path(__file__).resolve().parents[1]
migration = Path(sys.argv[1]) if len(sys.argv) > 1 else repo / 'supabase/migrations/20261215070512_store_gacha_draw.sql'
for name in ('initdb', 'pg_ctl', 'psql'):
    if not shutil.which(name): raise SystemExit(f'{name} unavailable: database verification NOT RUN')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')} | {'LC_ALL': 'en_US.UTF-8'}
passed = 0
def check(name, cond):
    global passed
    assert cond, f'FAIL: {name}'
    passed += 1; print('ok', name)

PRIZES = [
    {'id': 'basque', 'label': '北海道經典巴斯克 6 吋', 'weight': 5, 'redeem': 'later', 'tickets': 0},
    {'id': 'tiramisu', 'label': '提拉米蘇 200ml 一個', 'weight': 30, 'redeem': 'now', 'tickets': 0},
    {'id': 'pudding', 'label': '經典烤布丁一個', 'weight': 100, 'redeem': 'later', 'tickets': 0},
    {'id': 'drink20', 'label': '飲品折 NT$20', 'weight': 250, 'redeem': 'later', 'tickets': 0},
    {'id': 'blessing', 'label': 'Kiwimu 祝福', 'weight': 615, 'redeem': 'none', 'tickets': 1}]
CAPS = {'fallback': 'pudding', 'limits': {'basque': {'per': 'week', 'max': 1}, 'tiramisu': {'per': 'day', 'max': 2}}}
def only(pid): return [p | {'weight': 1000 if p['id'] == pid else 0} for p in PRIZES]

with tempfile.TemporaryDirectory(prefix='gacha-', dir='/tmp') as directory:
    root = Path(directory); data = root / 'd'
    subprocess.run(['initdb', '-D', str(data), '-A', 'trust', '--locale=C', '--encoding=UTF8'], env=env, check=True, capture_output=True)
    subprocess.run(['pg_ctl', '-D', str(data), '-l', str(root / 'log'), '-o', f"-h '' -k {root} -p 55441", '-w', 'start'], env=env, check=True, capture_output=True)
    args = ['psql', '-X', '-h', str(root), '-p', '55441', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1']
    def sql(text):
        r = subprocess.run(args + ['-c', text], env=env, capture_output=True, text=True)
        if r.returncode: raise RuntimeError(r.stderr)
        return r.stdout.strip()
    def fails(text):
        try: sql(text); return False
        except RuntimeError: return True
    def call(expr): return json.loads(sql(f'SET ROLE service_role; SELECT public.{expr}'))
    q = lambda v: 'NULL' if v is None else "'" + (json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v)).replace("'", "''") + "'"
    try:
        # 正式庫現況：預設權限全開給 anon，新物件必須自己收回
        sql('''CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
          CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
          CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
          CREATE TABLE public.user_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, event_type text, site text, metadata jsonb, created_at timestamptz DEFAULT now());
          CREATE TABLE public.orders(order_id text);
          CREATE TABLE public.business_settings(setting_key text UNIQUE, setting_value jsonb);
          CREATE TABLE public.staff_auth_attempts(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, bucket_key text NOT NULL, attempted_at timestamptz NOT NULL DEFAULT now(), success boolean NOT NULL);
          CREATE FUNCTION public.insert_user_event_for_user(uuid,text,text,jsonb) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
          DROP FUNCTION public.insert_user_event_for_user(uuid,text,text,jsonb);
          ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
          ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;''')
        hours = {'closed_days': [1], 'special_closures': ['2027-01-21', '2027-01-22'], 'special_openings': ['2027-02-08']}
        sql(f"INSERT INTO public.business_settings VALUES ('business_hours', {q(hours)})")
        def apply(path): subprocess.run(args + ['-1', '-f', str(path)], env=env, check=True, capture_output=True, text=True)
        apply(repo / 'supabase/migrations/20261215023847_store_gacha_identity.sql')
        sql('''ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;
          ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;''')
        apply(migration)
        today = lambda d: sql(f"CREATE OR REPLACE FUNCTION public.store_gacha_today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT DATE '{d}' $$")
        check('今天用台灣日期', sql('SELECT public.store_gacha_today()') == sql("SELECT (now() AT TIME ZONE 'Asia/Taipei')::date"))

        # 權限
        for role in ('anon', 'authenticated'):
            for expr in ("store_gacha_staff_today('t')", 'store_gacha_redeem(gen_random_uuid())', "store_gacha_birthday('t','0912345678')",
                         "store_gacha_draw('t','0912345678','1',gen_random_uuid(),'12345678')"):
                check(f'{role} 不能呼叫 {expr.split("(")[0]}', fails(f'SET ROLE {role}; SELECT public.{expr}'))

        # 設定檢查
        def event(prizes, caps, active='true'):
            return f"INSERT INTO public.store_events(slug,name,starts_on,ends_on,is_active,prizes,caps) VALUES ({q(uuid.uuid4())},'t','2027-01-06','2027-02-16',{active},{q(prizes)},{q(caps)})"
        nw = [dict(p) for p in PRIZES]; del nw[0]['weight']; nw[4]['weight'] = 620
        for name, p, c in [('機率合計不是 100%', PRIZES[:4], CAPS), ('獎項漏填機率', nw, CAPS), ('代號重複', only('pudding') + [PRIZES[0] | {'weight': 0}], CAPS),
                           ('改發的獎不存在', PRIZES, {'fallback': 'x', 'limits': {}}), ('改發的獎本身有上限', PRIZES, {'fallback': 'basque', 'limits': CAPS['limits']}),
                           ('上限週期寫錯', PRIZES, {'fallback': 'pudding', 'limits': {'basque': {'per': 'month', 'max': 1}}}),
                           ('上限寫給不存在的獎', PRIZES, {'fallback': 'pudding', 'limits': {'zzz': {'per': 'day', 'max': 1}}}), ('沒有獎池', [], {})]:
            check(f'不能啟用：{name}', fails(event(p, c)))
        check('錯誤設定可以先存成未啟用', not fails(event([], {}, 'false')))
        sql(f"INSERT INTO public.store_events(slug,name,starts_on,ends_on,is_active,prizes,caps) VALUES ('t','月島每日一抽','2027-01-06','2027-02-16',true,{q(PRIZES)},{q(CAPS)})")
        pool_set = lambda p: sql(f"UPDATE public.store_events SET prizes={q(p)} WHERE slug='t'")
        reset = lambda: sql('DELETE FROM public.store_plays; DELETE FROM public.store_members; DELETE FROM public.staff_auth_attempts; DELETE FROM public.store_daily_codes')

        today('2027-01-05'); check('活動前一天不能抽', call("store_gacha_staff_today('t')")['error'] == 'event_closed')
        today('2027-02-17'); check('活動結束隔天不能抽', call("store_gacha_staff_today('t')")['error'] == 'event_closed')
        today('2027-01-06')
        st = call("store_gacha_staff_today('t')"); code = st['code']
        check('認證碼 6 位數，重看不變', len(code) == 6 and code.isdigit() and call("store_gacha_staff_today('t')")['code'] == code)
        check('店員頁剩餘數量', st['remaining'] == {'basque': 1, 'tiramisu': 2})

        prof = {'name': ' 測試客人 ', 'birthday': '1990-01-15', 'consent_version': 'v2', 'marketing': False}
        def draw(phone, code_=None, profile=prof, rid=None, bonus=False, key='ip-hash-1'):
            return call(f"store_gacha_draw('t',{q(phone)},{q(code if code_ is None else code_)},{q(rid or uuid.uuid4())},{q(key)},{q(profile)},{str(bonus).lower()})")
        members = lambda: int(sql('SELECT count(*) FROM public.store_members'))
        check('手機格式錯', draw('0212345678')['error'] == 'bad_phone')
        check('認證碼錯，不留下任何個資', draw('0912000001', 'nope00')['error'] == 'bad_code' and members() == 0)
        check('第一次要填資料', draw('0912000001', profile=None)['error'] == 'profile_required')
        for name, p in [('沒有姓名', {'name': '  '}), ('生日不存在', {'birthday': '2000-02-31'}), ('生日在未來', {'birthday': '2030-01-01'}), ('生日不是日期', {'birthday': 'abc'}), ('沒有同意版本', {'consent_version': ''})]:
            check(f'資料錯誤：{name}', draw('0912000001', profile=prof | p)['error'] == 'bad_profile')
        check('未滿 18 要法定代理人', draw('0912000001', profile=prof | {'birthday': '2009-01-07'})['error'] == 'guardian_required')
        check('以上失敗都沒有留下個資', members() == 0)
        check('今天滿 18 可以抽', draw('0912000018', profile=prof | {'birthday': '2009-01-06'})['ok'])
        check('未滿 18 有同意可以抽並記時間', draw('0912000017', profile=prof | {'birthday': '2012-01-06', 'guardian': True})['ok']
              and sql("SELECT guardian_consent_at IS NOT NULL FROM public.store_members WHERE phone='0912000017'") == 't')
        rid = uuid.uuid4(); a = draw('0912000001', rid=rid)
        check('抽獎成功，姓名去空白', a['ok'] and sql("SELECT name||marketing_consent FROM public.store_members WHERE phone='0912000001'") == '測試客人false')
        check('結果不含個資', not {'name', 'phone', 'member_id', 'rolled_prize_id'} & set(a))
        b = draw('0912000001', rid=rid)
        check('斷線重送拿到同一個結果', b['play_id'] == a['play_id'] and b['replayed'])
        check('別支手機不能用別人的請求編號', fails(f"SET ROLE service_role; SELECT public.store_gacha_draw('t','0912000099',{q(code)},{q(rid)},'ip-hash-1',{q(prof)})"))
        check('同一天第二次被擋，且不透露紀錄', draw('0912000001') == {'ok': False, 'error': 'already_played'})
        draw('0912000001', profile=prof | {'name': '別人', 'marketing': True})
        check('不能用同一支手機改掉原本資料', sql("SELECT name||marketing_consent FROM public.store_members WHERE phone='0912000001'") == '測試客人false')
        today('2027-01-07'); check('昨天的認證碼今天不能用', draw('0912000001')['error'] == 'bad_code')
        code = call("store_gacha_staff_today('t')")['code']
        c = draw('0912000001', profile=None, bonus=True)
        check('隔天可以再抽，不用重填', c['ok'])
        check('第二次參加沒有 LINE@ 加送', sql(f"SELECT line_bonus FROM public.store_plays WHERE id='{c['play_id']}'") == 'f')

        # 以下測「同時」：寫入刻意放慢，逼請求真的重疊，否則拿掉鎖也測不出來
        slow = lambda t: sql(f"CREATE TRIGGER slow BEFORE INSERT ON public.{t} FOR EACH ROW EXECUTE FUNCTION public.slow_insert()")
        fast = lambda t: sql(f'DROP TRIGGER slow ON public.{t}')
        sql('''CREATE FUNCTION public.slow_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.05); RETURN NEW; END $$;
          GRANT EXECUTE ON FUNCTION public.slow_insert() TO service_role''')

        # 錯誤次數
        reset(); code = call("store_gacha_staff_today('t')")['code']
        slow('staff_auth_attempts')
        with ThreadPoolExecutor(30) as ex: r = list(ex.map(lambda i: draw('0912000001', 'nope00')['error'], range(60)))
        fast('staff_auth_attempts')
        check('同時猜 60 次只有 20 次被受理', r.count('bad_code') == 20 and r.count('too_many_attempts') == 40)
        check('被擋的來源連正確碼也不行', draw('0912000001')['error'] == 'too_many_attempts')
        check('其他來源不受影響', draw('0912000001', key='ip-hash-2')['ok'])

        # 上限與同時搶獎
        reset(); code = call("store_gacha_staff_today('t')")['code']; pool_set(only('tiramisu'))
        slow('store_plays')
        with ThreadPoolExecutor(20) as ex: r = list(ex.map(lambda i: draw(f'09120001{i:02d}', key=f'ip-hash-{i:02d}'), range(40)))
        fast('store_plays')
        ids = [x['prize_id'] for x in r]
        check('40 人同時搶每天 2 個：剛好 2 個，其餘改三獎', ids.count('tiramisu') == 2 and ids.count('pudding') == 38)
        check('有留下改獎紀錄', sql("SELECT count(*) FROM public.store_plays WHERE rolled_prize_id='tiramisu' AND prize_id='pudding'") == '38')
        check('店員頁顯示剩 0', call("store_gacha_staff_today('t')")['remaining'] == {'basque': 1, 'tiramisu': 0} and call("store_gacha_staff_today('t')")['plays'] == 40)
        today('2027-01-08'); code = call("store_gacha_staff_today('t')")['code']
        check('隔天每日上限重新計算', draw('0912000100')['prize_id'] == 'tiramisu')
        reset(); pool_set(only('basque')); got = []
        for i, d in enumerate(['2027-01-06', '2027-01-10', '2027-01-12', '2027-01-17']):  # 三、日｜二、日
            today(d); code = call("store_gacha_staff_today('t')")['code']; got.append(draw(f'091200020{i}')['prize_id'])
        check('大獎每週一到週日只有 1 個', got == ['basque', 'pudding', 'basque', 'pudding'])
        reset(); code = call("store_gacha_staff_today('t')")['code']; pool_set(PRIZES)
        slow('store_plays')
        with ThreadPoolExecutor(20) as ex: r = list(ex.map(lambda i: draw('0912000300', key=f'ip-hash-{i:02d}'), range(20)))
        fast('store_plays')
        check('同一支手機同時送 20 次只成功 1 次', sum(x['ok'] for x in r) == 1 and sum(x.get('error') == 'already_played' for x in r) == 19)

        # 期限
        nxt = lambda d: sql(f"SELECT public.store_gacha_next_open_day('{d}')")
        check('期限：營業日不動', nxt('2027-01-20') == '2027-01-20')
        check('期限：週一順延到週二', nxt('2027-01-11') == '2027-01-12')
        check('期限：1/21、1/22 店休順延到 1/23', nxt('2027-01-21') == '2027-01-23')
        check('期限：2/8 週一有開不順延', nxt('2027-02-08') == '2027-02-08')
        check('期限：2/15 週一順延', nxt('2027-02-15') == '2027-02-16')

        # 核銷
        reset(); today('2027-01-09'); code = call("store_gacha_staff_today('t')")['code']
        pool_set(only('tiramisu')); now_ = draw('0912000001', bonus=True)
        pool_set(only('drink20')); later = draw('0912000002')
        pool_set(only('blessing')); bless = draw('0912000003', bonus=True)
        redeem = lambda p: call(f"store_gacha_redeem('{p['play_id']}')")
        check('LINE@ 加送 1 張，祝福合計 2 張', now_['raffle_tickets'] == 1 and later['raffle_tickets'] == 0 and bless['raffle_tickets'] == 2)
        check('當場獎今天可領，期限 30 天（2/8 有開）', now_['redeem_from'] == '2027-01-09' and now_['expires_on'] == '2027-02-08')
        with ThreadPoolExecutor(10) as ex: r = list(ex.map(lambda i: redeem(now_), range(10)))
        check('同時核銷 10 次只成功 1 次', sum(x['ok'] for x in r) == 1 and sum(x.get('error') == 'already_redeemed' for x in r) == 9)
        check('下次來店的獎當天不能用', redeem(later)['error'] == 'too_early')
        check('祝福沒有東西要核銷', redeem(bless)['error'] == 'nothing_to_redeem')
        check('不存在的兌換編號', redeem({'play_id': uuid.uuid4()})['error'] == 'not_found')
        today('2027-02-09'); check('過期不能用', redeem(later)['error'] == 'expired')
        today('2027-02-08'); check('最後一天可以用', redeem(later)['ok'])

        # 生日禮
        reset(); today('2027-01-29'); code = call("store_gacha_staff_today('t')")['code']; pool_set(PRIZES)
        draw('0912000001'); draw('0912000002', profile=prof | {'birthday': '1990-02-01'})
        bday = lambda p: call(f"store_gacha_birthday('t','{p}')")
        check('沒登記過不能領生日禮', bday('0912000009')['error'] == 'no_member')
        check('不是生日當月', bday('0912000002')['error'] == 'not_birthday_month')
        with ThreadPoolExecutor(10) as ex: r = list(ex.map(lambda i: bday('0912000001'), range(10)))
        check('生日禮同時按 10 次只登記 1 次', sum(x['ok'] for x in r) == 1)
        today('2027-01-30'); check('生日禮換一天也不能再領', bday('0912000001')['error'] == 'already_claimed')
        code = call("store_gacha_staff_today('t')")['code']; check('領生日禮不影響扭蛋', draw('0912000001')['ok'])

        # 機率：關掉上限，用正式函式抽 6 萬次
        reset(); sql("UPDATE public.store_events SET caps='{\"fallback\":\"pudding\"}' WHERE slug='t'")
        n = 60000
        sql(f'''SET session_replication_role = replica;
          INSERT INTO public.store_members(phone,name,birthday,consent_at,consent_version) SELECT '09'||lpad(i::text,8,'0'),'x','1990-01-01',now(),'v2' FROM generate_series(1,{n}) i;''')
        c = call("store_gacha_staff_today('t')")['code']
        sql(f"SELECT count(public.store_gacha_draw('t','09'||lpad(i::text,8,'0'),'{c}',gen_random_uuid(),'12345678')) FROM generate_series(1,{n}) i")
        rows = dict(l.split('|') for l in sql("SELECT prize_id,count(*) FROM public.store_plays GROUP BY 1").splitlines())
        chi = 0
        for p in PRIZES:
            got, exp = int(rows.get(p['id'], 0)), n * p['weight'] / 1000; chi += (got - exp) ** 2 / exp
            print(f"   {p['id']:<9} 設定 {p['weight']/10:>5.1f}%  實測 {got/n*100:>6.2f}%")
        check(f'機率符合設定（{n} 次，卡方 {chi:.1f} < 23.5）', sum(map(int, rows.values())) == n and chi < 23.5)
        print(f'{passed} 項全過')
    finally:
        subprocess.run(['pg_ctl', '-D', str(data), '-m', 'immediate', 'stop'], env=env, capture_output=True)
