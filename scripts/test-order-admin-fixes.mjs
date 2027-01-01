import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

// 2026-12-22 檢核修正。全部用記憶體假資料：不連資料庫、不寄信、不發通知。
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const nativeRequire = createRequire(import.meta.url);
const quiet = { log() {}, info() {}, warn() {}, error() {} };

function load(file, stubs = {}, { env = {}, globals = {}, cache = new Map(), console = quiet } = {}) {
  const path = resolve(root, file);
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} };
  cache.set(path, module.exports);
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), { fileName: path, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX,
  } });
  vm.runInNewContext(outputText, {
    module, exports: module.exports, process: { env }, console, Buffer, URL, URLSearchParams, Response, Request, AbortController, ...globals,
    require: name => {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      if (['crypto', 'react/jsx-runtime', 'lucide-react'].includes(name)) return nativeRequire(name);
      const target = name.startsWith('@/') ? resolve(root, name.slice(2)) : name.startsWith('.') ? resolve(dirname(path), name) : null;
      assert.ok(target, `Unexpected external dependency: ${name}`);
      const alias = `@/${target.slice(root.length + 1)}`;
      return Object.hasOwn(stubs, alias) ? stubs[alias] : load(existsSync(`${target}.ts`) ? `${target}.ts` : `${target}.tsx`, stubs, { env, globals, cache, console });
    },
  }, { filename: file });
  return module.exports;
}
const plain = value => JSON.parse(JSON.stringify(value));
const next = { NextResponse: { json(body, options = {}) {
  const response = Response.json(body, { status: options.status ?? 200 });
  response.cookieWrites = [];
  response.cookies = { set: (...args) => response.cookieWrites.push(args) };
  return response;
} } };

/** 夠用的記憶體 orders 表：真的照篩選條件過濾與更新。 */
function memoryDb(tables, hooks = {}) {
  return { from: table => {
    const filters = [];
    let changes = null, sort = null, max = Infinity;
    const run = () => {
      if (hooks.fail?.(table, changes, filters)) return { data: null, error: { message: 'fixture failure' } };
      let rows = (tables[table] ??= []).filter(row => filters.every(([, , test]) => test(row)));
      if (changes) rows.forEach(row => Object.assign(row, changes));
      if (sort) rows = [...rows].sort((a, b) => (a[sort.key] < b[sort.key] ? -1 : 1) * (sort.ascending ? 1 : -1));
      return { data: rows.slice(0, max).map(row => ({ ...row })), error: null };
    };
    const add = (key, value, test) => { filters.push([key, value, test]); return builder; };
    const builder = {
      select: () => builder, update: data => { changes = data; return builder; },
      eq: (key, value) => add(key, value, row => row[key] === value),
      neq: (key, value) => add(key, value, row => row[key] !== value),
      is: (key, value) => add(key, value, row => (row[key] ?? null) === value),
      in: (key, values) => add(key, values, row => values.includes(row[key])),
      gte: (key, value) => add(key, value, row => key === 'pickup_time' ? row[key] >= value : Date.parse(row[key]) >= Date.parse(value)),
      lte: (key, value) => add(key, value, row => Date.parse(row[key]) <= Date.parse(value)),
      order: (key, options = {}) => { sort ??= { key, ascending: options.ascending ?? true }; return builder; },
      limit: count => { max = count; return builder; }, range: () => builder,
      maybeSingle: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; },
      then: (yes, no) => Promise.resolve(run()).then(yes, no),
    };
    return builder;
  } };
}

/** 重複執行元件函式並保留 hook 狀態，讓後台頁面可以離線渲染。 */
async function mountPage(file, stubs, globals, props) {
  const slots = [], effects = [];
  let cursor = 0;
  const hooks = {
    useState: initial => {
      const at = cursor++;
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? initial() : initial;
      return [slots[at], value => { slots[at] = typeof value === 'function' ? value(slots[at]) : value; }];
    },
    useEffect: fn => { const at = cursor++; if (!(at in slots)) { slots[at] = true; effects.push(fn); } },
    useMemo: fn => { cursor++; return fn(); },
    useRef: value => { const at = cursor++; return slots[at] ??= { current: value }; },
  };
  const Page = load(file, { react: hooks, ...stubs }, { globals }).default;
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(done => setImmediate(done)); };
  const tree = () => { cursor = 0; return Page(props); };
  tree();
  effects.splice(0).forEach(fn => fn());
  await settle();
  const find = (node, test) => {
    if (Array.isArray(node)) return node.flatMap(child => find(child, test));
    if (!node || typeof node !== 'object') return [];
    return [...(test(node) ? [node] : []), ...find(node.props?.children, test)];
  };
  const { renderToStaticMarkup } = nativeRequire('react-dom/server');
  return { html: () => renderToStaticMarkup(tree()), find: test => find(tree(), test), settle };
}
const text = node => Array.isArray(node) ? node.map(text).join('')
  : node && typeof node === 'object' ? text(node.props?.children) : typeof node === 'boolean' ? '' : String(node ?? '');

const failures = [];
async function test(name, run) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}\n     ${String(error.message).slice(0, 300).split('\n').join('\n     ')}`); }
}

// ── 建單 ─────────────────────────────────────────────
function shop({ user = null, fail, capacity = Infinity, promoCodes = [] } = {}) {
  const orders = [], events = [], promoUsages = [], state = { user };
  let promoReservations = 0;
  const tables = { orders, promo_codes: promoCodes, shop_promo_usages: promoUsages,
    menu_items: [{ id: 'menu', name: '測試蛋糕', is_available: true }],
    menu_variants: [{ id: 'variant', menu_item_id: 'menu', variant_name: '標準', price: 99 }] };
  const db = { ...memoryDb(tables, { fail }), rpc: (name, args) => {
    if (name === 'check_daily_capacity' && orders.length >= capacity) {
      return { data: [{ available: false, reason: '當日額滿' }], error: null };
    }
    if (name === 'reserve_shop_promo_usage') {
      const promo = promoCodes.find(row => row.code === args.p_code);
      promo.used_count = Number(promo.used_count ?? 0) + 1;
      promoReservations += 1;
      const id = `usage-${promoReservations}`;
      promoUsages.push({ id, promo_code_id: promo.id, user_id: args.p_user_id, order_id: args.p_order_id, state: 'reserved' });
      return Promise.resolve({ data: { ok: true, id }, error: null });
    }
    if (name !== 'insert_order_with_capacity_check') {
      return Promise.resolve({ data: [name === 'validate_reservation' ? { valid: true } : { available: true }], error: null });
    }
    const row = { ...plain(args.order_payload), created_at: new Date().toISOString() };
    orders.push(row);
    return { maybeSingle: async () => ({ data: { ...row }, error: null }) };
  } };
  const route = load('app/api/order/route.ts', {
    'next/server': { ...next, after() { throw new Error('no request scope'); } },
    '@/lib/supabase-admin': { createAdminClient: () => db },
    '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user } }) } }) },
    '@/src/repositories/marketing.repository': { setConsent: async () => {} },
    '@/src/lib/event-bus': { EventBus: { emit: async (_, payload) => { events.push(payload.order.order_id); } } },
    '@/src/services/settings.service': {
      getDeliverySettings: async () => ({ pickup_available: true, delivery_available: true, delivery_fee: 150, free_delivery_threshold: 2000 }),
      getOrderRules: async () => ({ minimum_order_amount: 0 }),
      getBusinessHours: async () => ({ closed_days: [], special_closures: [], special_openings: [] }),
    },
  }, { env: { ORDER_SUCCESS_TOKEN_SECRET: 'offline-only-fixture-signing-key' } });
  const send = async (extra = {}) => {
    const response = await route.POST(new Request('https://shop.kiwimu.com/api/order', {
      method: 'POST', headers: { origin: 'https://shop.kiwimu.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ customer_name: '測試客人', phone: '0900000000', email: 'a@example.invalid', delivery_notes: '',
        pickup_time: '2099-01-02 13:00-14:00', items: [{ id: 'menu-variant', name: '測試蛋糕', quantity: 1, price: 99 }],
        total_price: 99, delivery_method: 'pickup', delivery_address: '門市', ...extra }),
    }));
    return { status: response.status, claimCookie: (response.cookieWrites ?? []).some(([, , o]) => o.path === '/api/order/claim'), ...(await response.json()) };
  };
  return { orders, events, state, send, getPromoReservations: () => promoReservations };
}

await test('單次優惠碼斷線重送可取回原訂單，更正內容或他人重送仍受限', async () => {
  const promo = {
    id: 'promo-once', code: 'ONCE', description: '', discount_type: 'fixed', discount_value: 20,
    min_order_amount: 0, used_count: 0, max_uses: 1, valid_from: null, valid_until: null,
    is_active: true, member_only: true, per_member_limit: 1,
  };
  const { send, orders, events, state, getPromoReservations } = shop({ user: { id: 'member-a' }, promoCodes: [promo] });
  const first = await send({ promo_code: 'once' });
  assert.equal(first.status, 200);
  assert.equal(first.final_price, 79);
  assert.equal(getPromoReservations(), 1);
  // 同一位會員 10 分鐘內重送相同內容：即使優惠碼次數已用完，仍可取回原單且不重複核銷
  const retry = await send({ promo_code: 'ONCE' });
  assert.equal(retry.status, 200);
  assert.equal(retry.order_id, first.order_id);
  assert.equal(retry.final_price, 79);
  assert.equal(retry.member_linked, true);
  assert.equal(orders.length, 1);
  assert.deepEqual(events, [first.order_id]);
  assert.equal(getPromoReservations(), 1);
  // 更正備註視同新單，仍受單次優惠碼上限限制
  const changed = await send({ promo_code: 'ONCE', delivery_notes: '更正備註' });
  assert.equal(changed.status, 400);
  assert.match(changed.message, /上限/);
  // 其他會員或訪客不能藉由重送沿用 member-a 的訂單
  for (const otherUser of [{ id: 'member-b' }, null]) {
    state.user = otherUser;
    const other = await send({ promo_code: 'ONCE' });
    assert.equal(other.status, 400);
    assert.match(other.message, /上限/);
  }
  assert.equal(orders.length, 1);
});

await test('最後一個名額可取回原訂單，更正後的新單仍受限', async () => {
  const { send, orders, events } = shop({ capacity: 1 });
  const first = await send();
  const retry = await send();
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  assert.equal(retry.order_id, first.order_id);
  const changed = await send({ delivery_notes: '更正備註' });
  assert.equal(changed.status, 400);
  assert.match(changed.message, /額滿/);
  assert.equal(orders.length, 1);
  assert.deepEqual(events, [first.order_id]);
});

await test('更正姓名、Email、備註、地址後重送：建立新單並保留新內容', async () => {
  for (const [field, value] of [['customer_name', '更正姓名'], ['email', 'b@example.invalid'], ['delivery_notes', '花生過敏'], ['delivery_address', '新地址']]) {
    const { orders, events, send } = shop();
    const first = await send();
    const second = await send({ [field]: value });
    assert.equal(second.status, 200);
    assert.notEqual(second.order_id, first.order_id, `${field} 改了卻沿用舊單`);
    assert.equal(orders.at(-1)[field], value);
    assert.deepEqual(events, [first.order_id, second.order_id]);
  }
});
await test('內容相同（只差空值、前後空白）仍沿用原單，不重發通知', async () => {
  const { orders, events, send } = shop();
  const first = await send({ delivery_notes: undefined });
  const again = await send({ delivery_notes: '  ', customer_name: ' 測試客人 ' });
  assert.equal(again.order_id, first.order_id);
  assert.equal(orders.length, 1);
  assert.equal(events.length, 1);
});
await test('訪客單登入後重送：沿用原單並真的綁上會員', async () => {
  const { orders, state, send } = shop();
  const first = await send();
  assert.equal(first.member_linked, false);
  assert.equal(first.claimCookie, true);
  state.user = { id: 'member-a' };
  const again = await send();
  assert.equal(again.order_id, first.order_id);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].user_id, 'member-a');
  assert.equal(again.member_linked, true);
});
await test('舊單屬於別的會員：不沿用、不改舊單會員', async () => {
  const { orders, state, send } = shop({ user: { id: 'member-a' } });
  const first = await send();
  for (const user of [{ id: 'member-b' }, null]) {
    state.user = user;
    const other = await send();
    assert.notEqual(other.order_id, first.order_id);
    assert.equal(other.member_linked, Boolean(user));
  }
  assert.deepEqual(orders.map(order => order.user_id), ['member-a', 'member-b', null]);
});
await test('補會員失敗時不說已存進護照，並留下存入憑證', async () => {
  const { orders, state, send } = shop({ fail: (_, changes) => Boolean(changes) });
  const first = await send();
  state.user = { id: 'member-a' };
  const again = await send();
  assert.equal(again.order_id, first.order_id);
  assert.equal(orders[0].user_id, null);
  assert.equal(again.member_linked, false);
  assert.equal(again.claimCookie, true);
});
await test('建單 API 擋下過大數量與過長欄位，正常上限放行', async () => {
  const item = { id: 'menu-variant', name: '測試蛋糕', price: 99 };
  const refused = [
    [{ items: Array(101).fill({ ...item, quantity: 1 }) }, /100/],
    [{ items: [{ ...item, quantity: 600 }, { ...item, id: '', quantity: 401 }] }, /1000/],
    [{ items: [{ ...item, id: {}, quantity: 1 }] }, /格式/],
    [{ items: [{ ...item, quantity: 1001 }] }, /1000/], [{ customer_name: '名'.repeat(101) }, /姓名.*100/],
    [{ phone: '0'.repeat(31) }, /電話.*30/], [{ email: 'a'.repeat(255) }, /Email.*254/],
    [{ delivery_notes: '備'.repeat(1001) }, /備註.*1000/], [{ delivery_address: '址'.repeat(501) }, /地址.*500/],
    [{ customer_name: { a: 1 } }, /姓名格式/], [{ phone: 912345678 }, /電話格式/],
  ];
  for (const [extra, message] of refused) {
    const { orders, send } = shop();
    const result = await send(extra);
    assert.equal(result.status, 400, `應擋下 ${JSON.stringify(extra).slice(0, 40)}`);
    assert.match(result.message, message);
    assert.equal(orders.length, 0);
  }
  for (const extra of [{ items: [{ ...item, quantity: 1000 }] }, { delivery_notes: '備'.repeat(300) }, { email: null, delivery_notes: null }]) {
    assert.equal((await shop().send(extra)).status, 200);
  }
});

await test('合計上限放行，只保存核對過的品項欄位與標準取貨時間', async () => {
  const { orders, send } = shop();
  const item = { id: 'menu-variant', name: '測試蛋糕', quantity: 500, price: 99, extra: 'drop' };
  const result = await send({ items: [item, item], pickup_time: ' 2099-01-02   13:00-14:00 extra ' });
  assert.equal(result.status, 200);
  assert.equal(orders[0].pickup_time, '2099-01-02 13:00-14:00');
  assert.deepEqual(Object.keys(orders[0].items[0]).sort(), ['id', 'name', 'price', 'quantity', 'variant_name']);
});

// ── 返回網址 ─────────────────────────────────────────
await test('返回網址不能導到外站', () => {
  const { getSafeRedirectPath } = load('src/lib/safe-redirect.ts');
  for (const bad of ['/.//evil.example/x', '/a/..//evil.example/x', '/.\\/evil.example', '//evil.example/x', '/\\evil.example', 'https://evil.example', '/%2e//evil.example']) {
    assert.equal(getSafeRedirectPath(bad), '/account', bad);
  }
  assert.equal(getSafeRedirectPath('/checkout?a=1#b'), '/checkout?a=1#b');
  assert.equal(getSafeRedirectPath('/account?next=//x'), '/account?next=//x');
  for (const page of ['app/auth/login/page.tsx', 'app/auth/callback/page.tsx']) {
    const source = readFileSync(resolve(root, page), 'utf8');
    assert.equal(source.match(/get\('redirect'\)/g).length, source.match(/getSafeRedirectPath\([^;]*get\('redirect'\)\)/g).length, page);
  }
});

await test('n8n 失敗紀錄只留訂單編號與錯誤', async () => {
  const logs = [];
  const record = (...args) => logs.push(args.join(' '));
  const { syncOrderEventToN8n } = load('lib/integrations/n8n.ts', {}, {
    env: { N8N_ORDER_WEBHOOK_URL: 'https://example.invalid', N8N_ORDER_SYNC_ENABLED: 'true' }, console: { log: record, warn: record, error: record },
    globals: { fetch: async () => new Response('', { status: 404 }), setTimeout, clearTimeout },
  });
  assert.equal(await syncOrderEventToN8n('order.created', { order_id: 'ORD-N8N', status: 'pending', customer_name: '王測試',
    phone: '0911222333', email: 'pii@example.invalid', pickup_time: 'x', total_price: 1, items: [] }), false);
  const output = logs.join('\n');
  assert.match(output, /ORD-N8N/);
  assert.match(output, /404/);
  assert.doesNotMatch(output, /王測試|0911222333|pii@/);
});

await test('n8n 沒有明確開啟時，不把訂單送出去也不留錯誤', async () => {
  for (const env of [{}, { N8N_ORDER_WEBHOOK_URL: 'https://example.invalid' }, { N8N_ORDER_WEBHOOK_URL: 'https://example.invalid', N8N_ORDER_SYNC_ENABLED: 'false' }]) {
    let calls = 0;
    const { syncOrderEventToN8n } = load('lib/integrations/n8n.ts', {}, {
      env, console: { log() { calls++; }, warn() { calls++; }, error() { calls++; } }, globals: { fetch: async () => { calls++; } },
    });
    assert.equal(await syncOrderEventToN8n('order.created', { order_id: 'X', items: [] }), false);
    assert.equal(calls, 0);
  }
});

await test('函式跑在新加坡，排程與標頭設定保留', () => {
  const config = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf8'));
  assert.deepEqual(config.regions, ['sin1']);
  assert.deepEqual(config.crons.map(cron => cron.path), ['/api/cron/pickup-reminder', '/api/cron/campaign-runner']);
  assert.equal(config.headers.length, 1);
});

// ── 後台 API ─────────────────────────────────────────
const admin = { ensureAdmin: async () => true };
const adminRoute = (file, db, extra = {}) => load(file, {
  'next/server': { NextResponse: Response }, '@/app/api/admin/_utils/ensureAdmin': admin,
  '@/lib/supabase-admin': { createAdminClient: () => db }, ...extra,
});
const get = search => ({ nextUrl: new URL(`https://shop.kiwimu.com/?${search}`) });

await test('客戶名單：顯示最新姓名、排除已取消，人數與總覽相同', async () => {
  const ago = days => new Date(Date.now() - days * 86400000).toISOString();
  const order = (phone, customer_name, days, status, final_price) => ({ checkout_site: 'shop', phone, customer_name, created_at: ago(days), status, final_price, total_price: final_price });
  const db = memoryDb({ orders: [
    order('1', '舊名', 40, 'paid', 3000), order('1', '新名', 5, 'paid', 3000), order('1', '', 1, 'pending', 10),
    order('2', '只取消過', 3, 'cancelled', 900),
    order('3', '老客', 200, 'paid', 1500), order('3', '老客', 2, 'cancelled', 500),
    order('4', '很久沒付款', 120, 'paid', 1200), order('4', '很久沒付款', 4, 'pending', 1200),
    order('5', '新客', 2, 'paid', 1100),
  ] });
  const list = adminRoute('app/api/admin/customer-analytics/customers/route.ts', db);
  const all = (await (await list.GET(get('segment='))).json()).customers;
  assert.equal(all.find(c => c.phone === '1').name, '新名');
  assert.equal(all.some(c => c.phone === '2'), false, '只有取消單的客人不應出現');
  const overview = await (await adminRoute('app/api/admin/customer-analytics/route.ts', db).GET(get('range=all'))).json();
  for (const [index, key] of ['high_value', 'active', 'new', 'at_risk'].entries()) {
    const { customers } = await (await list.GET(get(`segment=${key}`))).json();
    assert.equal(customers.length, overview.segments[index].count, key);
  }
});

await test('後台存已付款會記收款時間，退回待付款會清掉', async () => {
  const patch = async (existing, status) => {
    let sent;
    const route = adminRoute('app/api/admin/orders/[orderId]/route.ts', null, {
      '../../_utils/ensureAdmin': admin,
      '@/src/repositories/order.repository': { findAdminOrderById: async () => existing },
      '@/src/services/order-capacity-warning.service': { getCapacityWarning: async () => null },
      '@/src/lib/business-days': { parseDeliveryTime: () => null },
      '@/src/services/order-status-transition.service': {
        OrderConflictError: class extends Error {},
        updateAdminOrderWithStatusEffects: async (_order, payload) => { sent = payload; return { updatedOrder: {}, notificationResult: null }; },
      },
    });
    const response = await route.PATCH({ json: async () => ({ status }) }, { params: Promise.resolve({ orderId: 'QA' }) });
    assert.equal(response.status, 200);
    return sent;
  };
  assert.ok(Date.parse((await patch({ status: 'pending', payment_date: null }, 'paid')).payment_date));
  assert.equal('payment_date' in await patch({ status: 'ready', payment_date: '2026-12-24T00:00:00Z' }, 'paid'), false, '不覆蓋原本的收款時間');
  assert.equal((await patch({ status: 'paid', payment_method: 'transfer', payment_date: '2026-12-24T00:00:00Z' }, 'pending')).payment_date, null);
  assert.equal('payment_date' in await patch({ status: 'paid', payment_method: 'line_pay', payment_date: '2026-12-24T00:00:00Z' }, 'pending'), false, 'LINE Pay 的付款時間要保留');
  assert.equal('payment_date' in await patch({ status: 'paid', payment_date: null }, 'completed'), false);
});

await test('CSV 建立時間是台灣時間', async () => {
  const db = memoryDb({ orders: [{ checkout_site: 'shop', order_id: 'TW', created_at: '2026-12-17T16:30:05.123456+00:00', items: [], final_price: 0, total_price: 9 }] });
  const csv = await (await adminRoute('app/api/admin/orders/export/route.ts', db).GET(get('site=shop'))).text();
  assert.equal(csv.split('\n')[1].split(',')[1], '2026-12-18 00:30:05');
});

await test('設定 API 拒絕空值、小數、超出範圍，保留合法的 0', async () => {
  const saved = [];
  const { PUT } = adminRoute('app/api/admin/settings/route.ts', null, {
    '@/src/repositories/settings.repository': { fetchBusinessSettings: async () => ({}), updateBusinessSetting: async (key, value) => { saved.push(key); return value; } },
  });
  const put = (setting_key, setting_value) => PUT({ json: async () => plain({ setting_key, setting_value }) });
  const rules = { min_advance_days: 3, max_advance_days: 60, allow_rush_orders: false, rush_order_fee_percentage: 20 };
  const delivery = { delivery_fee: 150, free_delivery_threshold: 2000 };
  for (const [key, value] of [
    ['reservation_rules', { ...rules, min_advance_days: NaN }], ['reservation_rules', { ...rules, max_advance_days: null }],
    ['reservation_rules', { ...rules, min_advance_days: 1.5 }], ['reservation_rules', { ...rules, min_advance_days: '3' }],
    ['reservation_rules', { ...rules, max_advance_days: 366 }], ['reservation_rules', { ...rules, min_advance_days: 20, max_advance_days: 10 }],
    ['daily_capacity', { default_limit: null, special_dates: {} }], ['daily_capacity', { default_limit: -1, special_dates: {} }],
    ['daily_capacity', { default_limit: 5, special_dates: { '2027-01-01': null } }], ['daily_capacity', null],
    ['delivery_settings', { ...delivery, delivery_fee: NaN }], ['order_rules', { minimum_order_amount: -5 }],
  ]) {
    const response = await put(key, value);
    assert.equal(response.status, 400, `${key} ${JSON.stringify(value)}`);
    assert.match((await response.json()).error, /[一-龥]/);
  }
  assert.equal(saved.length, 0);
  for (const [key, value] of [
    ['reservation_rules', { ...rules, min_advance_days: 0 }], ['daily_capacity', { default_limit: 5, special_dates: { '2027-01-01': 0 } }],
    ['delivery_settings', { delivery_fee: 0, free_delivery_threshold: 0 }], ['order_rules', { minimum_order_amount: 0 }],
    ['business_hours', { closed_days: [1] }],
  ]) assert.equal((await put(key, value)).status, 200, key);
  assert.equal(saved.length, 5);
});

await test('菜單排序部分失敗要回報失敗', async () => {
  const run = async (ids, fail) => {
    const menu = [{ id: 'a', sort_order: 9 }, { id: 'b', sort_order: 9 }];
    const { PATCH } = adminRoute('app/api/admin/menu/reorder/route.ts', memoryDb({ menu_items: menu }, { fail }));
    const response = await PATCH({ json: async () => ({ items: ids.map((id, sort_order) => ({ id, sort_order })) }) });
    return { status: response.status, body: await response.json(), menu };
  };
  assert.equal((await run(['a', 'b'])).status, 200);
  for (const result of [await run(['a', 'b'], (_, __, filters) => filters.some(([, value]) => value === 'b')), await run(['a', 'gone'])]) {
    assert.equal(result.status, 500);
    assert.equal(result.body.failed_ids.length, 1);
    assert.match(result.body.error, /1 項/);
  }
});

// ── 後台頁面 ─────────────────────────────────────────
const box = ({ children }) => (typeof children === 'function' ? children({ draggableProps: {}, dragHandleProps: {}, droppableProps: {} }, {}) : children);
const dashboardStubs = { 'next/image': { __esModule: true, default: () => null }, '@hello-pangea/dnd': { DragDropContext: box, Droppable: box, Draggable: box } };
const click = (page, label) => page.find(node => typeof node.props?.onClick === 'function' && text(node).includes(label))[0].props.onClick();

await test('看板讀取失敗或登入過期：顯示原因與重試，不顯示成沒有訂單', async () => {
  let reply = () => new Response(JSON.stringify({ success: false }), { status: 500 });
  const page = await mountPage('app/admin/page.tsx', dashboardStubs, { window: {}, fetch: async url => url.includes('/orders') ? reply() : new Response('{}') });
  assert.match(page.html(), /訂單讀取失敗/);
  assert.doesNotMatch(page.html(), /今日訂單/, '失敗時不該顯示 0 筆統計');
  for (const [next, message] of [
    [() => new Response(JSON.stringify({ success: false }), { status: 401 }), /登入已過期/],
    [() => { throw new TypeError('offline'); }, /檢查網路/],
    [() => new Response('<html>', { status: 502 }), /訂單讀取失敗/],
  ]) {
    reply = next;
    click(page, '重試');
    await page.settle();
    assert.match(page.html(), message);
  }
  click(page, '訂單看板');
  assert.doesNotMatch(page.html(), /沒有訂單</);
  reply = () => Response.json({ success: true, data: [] });
  click(page, '重試');
  await page.settle();
  assert.doesNotMatch(page.html(), /role="alert"/);
  assert.match(page.html(), /沒有訂單/);
});
await test('看板最終金額 0 顯示 0', async () => {
  const order = { id: '1', order_id: 'ZERO', checkout_site: 'shop', customer_name: 'x', phone: '1', pickup_time: '2099-01-01 13:00-14:00',
    items: [], total_price: 777, final_price: 0, status: 'pending', delivery_method: 'pickup', created_at: '2026-12-20T00:00:00Z' };
  const page = await mountPage('app/admin/page.tsx', dashboardStubs, { window: {}, fetch: async url => url.includes('/orders')
    ? Response.json({ success: true, data: [order, { ...order, order_id: 'CANCEL', status: 'cancelled' }] }) : new Response('{}') });
  click(page, '訂單看板');
  assert.match(page.html(), /ZERO/);
  assert.match(page.html(), /\$0</);
  assert.doesNotMatch(page.html(), /777/);
  assert.doesNotMatch(readFileSync(resolve(root, 'app/admin/page.tsx'), 'utf8'), /final_price \|\|/);
});
await test('設定頁清空數字欄：不送出並提示', async () => {
  const puts = [];
  const pass = ({ children }) => children ?? null;
  const page = await mountPage('app/admin/settings/page.tsx', {
    '@/components/shared/empty-state': { EmptyState: () => null }, '@/components/shared/loading-state': { LoadingState: () => null },
    '@/components/shared/page-header': { PageHeader: () => null }, '@/components/admin/settings/ExtendedSettings': { __esModule: true, default: pass },
  }, { setTimeout() {}, document: {}, fetch: async (_, options) => {
    if (options?.method === 'PUT') { puts.push(JSON.parse(options.body)); return Response.json({ success: true }); }
    return Response.json({ reservation_rules: { min_advance_days: 3, max_advance_days: 60, allow_rush_orders: false, rush_order_fee_percentage: 20 },
      daily_capacity: { default_limit: 5, special_dates: { '2027-01-01': 0 } } });
  } });
  const input = value => page.find(node => node.type === 'input' && node.props.type === 'number' && node.props.value === value)[0];
  input(3).props.onChange({ target: { value: '' } });
  click(page, '儲存預訂規則');
  await page.settle();
  assert.equal(puts.length, 0, '空值不應送出');
  assert.match(page.html(), /最少提前天數請填 0 到 30 的整數/);
  input('').props.onChange({ target: { value: '0' } });
  click(page, '儲存預訂規則');
  await page.settle();
  assert.equal(puts[0].setting_value.min_advance_days, 0);
  assert.doesNotMatch(readFileSync(resolve(root, 'components/admin/settings/ExtendedSettings.tsx'), 'utf8'), /parseInt/);
});
await test('客戶分析標明僅計算商城訂單', async () => {
  const page = await mountPage('app/admin/customer-analytics/page.tsx', { './Journey': { Journey: () => null }, '@/app/admin/customer-analytics/Journey': { Journey: () => null } }, {
    fetch: async () => Response.json({ stats: { total_customers: 1 }, segments: [] }) });
  assert.match(page.html(), /僅計算商城訂單/);
});

// ── 客人端畫面：日期區、灰字對比、金額格式 ────────────────
const source = file => readFileSync(resolve(root, file), 'utf8');
await test('結帳日期區：沒有內層捲動；不能選的日期看得清楚也分得出來', () => {
  const checkout = source('app/checkout/page.tsx');
  const grid = checkout.slice(checkout.indexOf('grid grid-cols-7'), checkout.indexOf('已選：'));
  assert.ok(grid.length > 0, '找不到日期區');
  assert.match(grid, /gridColumnStart: weekdayOf\(date\) \+ 1/, '第一天要依星期對齊，同一個星期幾才會在同一欄');
  assert.doesNotMatch(grid, /max-h-|overflow-y/, '日期不該被切在內層捲動區');
  assert.doesNotMatch(grid, /text-\[\d+px\]|text-moon-muted\/|opacity-30/, '原因字太小或太淡');
  assert.match(grid, /border-dashed[^']*cursor-not-allowed/);
  assert.match(grid, /disabled \? '[^']*line-through/);
  assert.match(grid, /text-xs">\{reason\}/);
});
await test('結帳時段：自取先選日期才列時段；換日期清掉時段時說明原因', () => {
  const checkout = source('app/checkout/page.tsx');
  assert.match(checkout, /deliveryMethod === 'pickup' && !watchedPickupDate \? \(\s*<p[^>]*>先選上面的日期，再選時段。/);
  assert.match(checkout, /setUnavailableSlot\(\/\^\\d\/\.test\(watchedPickupTime\) \? watchedPickupTime : ''\);\s+setValue\('pickup_time', ''\);/);
  assert.match(checkout, /role="status"[^>]*>這天沒有 \{unavailableSlot\}，請重新選一個時段。/);
});
await test('淺色底的次要文字對比至少 4.5；深色模式色值不變', () => {
  const css = source('app/globals.css');
  const luminance = rgb => rgb.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const tokens = selector => {
    const start = css.indexOf(`\n  ${selector} {\n`);
    assert.ok(start >= 0, `找不到 ${selector}`);
    return Object.fromEntries([...css.slice(start, css.indexOf('\n  }', start)).matchAll(/--([\w-]+): (\d+) (\d+) (\d+);/g)]
      .map(([, name, ...rgb]) => [name, rgb.map(Number)]));
  };
  for (const selector of ["html[data-theme='light']", '.shop-home']) {
    const color = tokens(selector);
    for (const surface of ['moon-black', 'moon-dark', 'moon-gray']) for (const alpha of [1, 0.9]) {
      const seen = color['moon-muted'].map((v, i) => v * alpha + color[surface][i] * (1 - alpha));
      const ratio = contrast(seen, color[surface]);
      assert.ok(ratio >= 4.5, `${selector} 次要文字（${alpha * 100}%）在 ${surface} 上只有 ${ratio.toFixed(2)}`);
    }
  }
  assert.match(css, /--moon-black: 31 47 31;\n[^}]*?--moon-muted: 215 221 208;[^}]*?--muted-foreground: 215 221 208;/);
});
await test('前台預設淺色；只有客人自己切換過的深色才記住，舊的自動寫入值不沿用', () => {
  const [layout, toggle] = ['app/layout.tsx', 'components/ThemeToggle.tsx'].map(file => readFileSync(resolve(root, file), 'utf8'));
  assert.match(layout, /<html lang="zh-TW" data-theme="light"/);
  const script = layout.match(/__html: `\s*(\(function\(\) \{\s*try \{\s*var theme[\s\S]*?\}\)\(\);)/)[1];
  const themeFor = storage => {
    const root = { dataset: {}, style: {} };
    new Function('localStorage', 'document', script)(storage, { documentElement: root });
    return [root.dataset.theme, root.style.colorScheme];
  };
  const stored = values => ({ getItem: key => values[key] ?? null });
  assert.deepEqual(themeFor(stored({})), ['light', 'light']);
  assert.deepEqual(themeFor(stored({ 'moonmoon-theme': 'dark' })), ['light', 'light']);
  assert.deepEqual(themeFor(stored({ 'moonmoon-theme-choice': 'dark' })), ['dark', 'dark']);
  assert.deepEqual(themeFor({ getItem() { throw new Error('blocked'); } }), ['light', 'light']);
  assert.match(toggle, /const STORAGE_KEY = 'moonmoon-theme-choice';/);
  assert.equal(toggle.match(/localStorage\.setItem/g).length, 1, '只有按下切換才寫入');
});
await test('過季節日款停售後不列出；一般商品停售、節日款開賣時照常列出', () => {
  const { isPastSeasonItem } = load('lib/orderable.ts');
  assert.equal(isPastSeasonItem({ name: '母親節限定｜北海道十勝戚風千層', is_available: false }), true);
  assert.equal(isPastSeasonItem({ name: '母親節限定｜北海道十勝戚風千層', is_available: true }), false);
  assert.equal(isPastSeasonItem({ name: '格雷伯爵奶蓋｜千層蛋糕', is_available: false }), false);
  assert.equal(isPastSeasonItem({ name: '草莓季限定｜草莓戚風', is_available: false }), false, '當季款暫時停售要照常顯示已售完');
  assert.equal(isPastSeasonItem({ name: '經典｜限定提拉米蘇', is_available: false }), false);
  assert.match(source('components/HomePageClient.tsx'), /const listedMenuItems = menuItems\.filter\(item => !isPastSeasonItem\(item\)\);/);
});
await test('版面細節：關著的購物車沒有陰影；結帳步驟手機也有字；付款狀態頁先佔住高度', () => {
  assert.match(source('components/CartSidebar.tsx'), /isOpen \? 'translate-x-0 shadow-2xl' : 'translate-x-full'/);
  const checkout = source('app/checkout/page.tsx');
  for (const step of ['選商品', '填資料', '確認訂單']) assert.doesNotMatch(checkout, new RegExp(`hidden sm:inline">${step}<`));
  assert.doesNotMatch(checkout, /🏪|🚚/);
  for (const page of ['cancel', 'error']) {
    const code = source(`app/order/${page}/page.tsx`);
    assert.match(code, /<Suspense fallback=\{<div className="min-h-screen/);
    assert.doesNotMatch(code, /#00B900/);
  }
});
await test('客人端金額統一為 NT$1,990；追蹤送出的數值不變', async () => {
  const events = [];
  const item = { id: 'cake', name: '蛋糕', price: 1990, quantity: 1, variant_name: '九吋' };
  const stubs = {
    'next/link': { __esModule: true, default: 'a' }, 'next/navigation': { usePathname: () => '/' },
    '@/store/cartStore': { useCartStore: pick => {
      const cart = { items: [item], getTotalItems: () => 1, getFinalPrice: () => 1990, promoCode: '', discountAmount: 0, openCart() {}, addItem() {} };
      return pick ? pick(cart) : cart;
    } },
    '@/lib/shop-analytics': { trackShopEvent: (name, data) => events.push(plain({ name, ...data })) },
  };
  const bar = await mountPage('components/MobileCartBar.tsx', stubs, {});
  assert.match(bar.html(), />NT\$1,990</);
  assert.equal(bar.find(node => node.props?.href === '/checkout').length, 1);
  await mountPage('components/checkout/checkout-view-tracker.tsx', {
    ...stubs,
    '@/lib/shop-analytics': { trackShopEvent: (name, data) => { events.push(plain({ name, ...data })); return true; } },
  }, {}, { items: [item], value: 1990, coupon: null, discount: 0 });
  assert.equal(events[0].name, 'begin_checkout');
  assert.equal(events[0].value, 1990);
  assert.equal(events[0].items[0].price, 1990);

  const { default: Actions } = load('components/ProductPageActions.tsx', { react: { useState: value => [value, () => {}] }, ...stubs }, { globals: { setTimeout() {} } });
  const tree = Actions({ item: { id: 'cake', name: '蛋糕', is_available: true, category: 'mille_crepe',
    variants: [{ id: 'a', variant_name: '九吋', price: 1990 }, { id: 'b', variant_name: '四吋', price: 450 }] } });
  assert.match(text(tree), /四吋 · NT\$450九吋 · NT\$1,990/);
  assert.match(text(tree), /加入購物車 · NT\$450/);
});
await test('客人端畫面沒有殘留舊金額寫法；登入頁用中文', () => {
  const files = ['app/checkout/page.tsx', 'app/account/page.tsx', 'app/account/order/[orderId]/page.tsx', 'app/product/[idOrSlug]/page.tsx',
    'src/services/order.service.ts', 'src/services/promo-checkout.service.ts', 'components/shared/member-offers.tsx', 'components/shared/order-summary-card.tsx',
    ...['CartSidebar', 'MobileCartBar', 'HomePageClient', 'ProductCard', 'ProductListItem', 'ProductPageActions', 'ProductRow'].map(name => `components/${name}.tsx`)];
  for (const file of files) {
    // 樣板字串裡的 ${…} 是正常寫法，先拿掉；剩下的 $ 緊接大括號就是直接印在畫面上的舊格式
    const old = source(file).match(/NT\$ |\$\$\{|>\$<|NT\$\$?\{|\.toFixed\(0\)/);
    assert.ok(!old, `${file} 還有舊金額寫法：${old?.[0]}`);
    assert.doesNotMatch(source(file).replace(/`[^`]*`/g, ''), /[>\s×=+-]\$\{/, `${file} 還有直接印出的 $ 金額`);
  }
  assert.doesNotMatch(source('app/auth/login/page.tsx'), /Back to Home/);
  assert.match(source('app/auth/login/page.tsx'), /回首頁/);
});
await test('會員優惠與最低消費訊息用同一種金額格式', async () => {
  const promo = { id: 'p', code: 'SAVE', description: '', discount_type: 'fixed', discount_value: 1200, min_order_amount: 3000, used_count: 0,
    max_uses: null, valid_from: null, valid_until: null, is_active: true, member_only: true, per_member_limit: null };
  const service = load('src/services/promo-checkout.service.ts', { '@/lib/supabase-admin': { createAdminClient: () => memoryDb({ promo_codes: [promo] }) } });
  assert.equal((await service.listMemberOffers('u'))[0].discount_label, '折抵 NT$1,200');
  const low = await service.validateCheckoutPromo('SAVE', 2999, 'u');
  assert.deepEqual([low.valid, low.message], [false, '商品小計未達最低消費 NT$3,000。']);
  const ok = await service.validateCheckoutPromo('SAVE', 3000, 'u');
  assert.deepEqual([ok.valid, ok.discount_amount, ok.final_amount], [true, 1200, 1800]);
});

// ── 2026-12-23 後台修正 ────────────────────────────────
/** 展開函式子元件，才點得到卡片裡的按鈕（只用於沒有 hook 的元件）。 */
const expand = node => {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
};
const buttons = (node, label) => Array.isArray(node) ? node.flatMap(child => buttons(child, label))
  : !node || typeof node !== 'object' ? []
  : [...(node.type === 'button' && text(node).includes(label) ? [node] : []), ...buttons(node.props?.children, label)];

await test('菜單上下架、刪除失敗：提示且畫面不變；成功才更新', async () => {
  const alerts = [];
  let ok = false;
  const pass = { __esModule: true, default: () => null };
  const page = await mountPage('app/admin/menu/page.tsx', { 'next/image': pass,
    '@/components/shared/empty-state': { EmptyState: () => null }, '@/components/shared/loading-state': { LoadingState: () => null },
    '@/components/shared/page-header': { PageHeader: () => null }, '@/components/shared/search-filter-bar': { SearchFilterBar: () => null },
  }, { alert: message => alerts.push(message), confirm: () => true, fetch: async (_, options) => options
    ? Response.json({}, { status: ok ? 200 : 500 })
    : Response.json({ items: [{ id: 'a', name: '測試蛋糕', category: 'c', price: 1, is_active: true, variants: [] }] }) });
  const handler = name => page.find(node => node.type === 'button' && String(node.props.onClick).includes(name))[0].props.onClick;
  const event = { stopPropagation() {}, preventDefault() {} };
  const before = page.html();
  for (const name of ['toggleActive', 'deleteItem']) {
    handler(name)(event);
    await page.settle();
    assert.equal(page.html(), before, `${name} 失敗後畫面不該改變`);
  }
  assert.equal(alerts.length, 2);
  assert.match(alerts[0], /下架失敗/);
  assert.match(alerts[1], /刪除失敗/);
  ok = true;
  handler('toggleActive')(event);
  await page.settle();
  assert.notEqual(page.html(), before);
  handler('deleteItem')(event);
  await page.settle();
  assert.doesNotMatch(page.html(), /測試蛋糕/);
  assert.equal(alerts.length, 2);
});

const boardOrder = { id: '1', order_id: 'PAID', checkout_site: 'shop', customer_name: '客', phone: '1', email: 'a@example.invalid', pickup_time: '2099-01-01 13:00-14:00',
  items: [], total_price: 100, final_price: 100, status: 'paid', delivery_method: 'pickup', created_at: '2026-12-20T00:00:00Z', updated_at: null };
await test('改成可取貨（按鈕與拖曳）先確認，取消就不送出', async () => {
  const sent = [], asked = [];
  let answer = false;
  const page = await mountPage('app/admin/page.tsx', dashboardStubs, {
    window: { alert() {}, confirm: message => { asked.push(message); return answer; } },
    fetch: async (url, options) => {
      if (options?.method === 'PATCH') { sent.push(JSON.parse(options.body).status); return Response.json({ success: true }); }
      return url.includes('/orders') ? Response.json({ success: true, data: [boardOrder] }) : new Response('{}');
    } });
  click(page, '訂單看板');
  const drag = to => page.find(node => node.props?.onDragEnd)[0].props.onDragEnd({ source: { droppableId: 'paid' }, destination: { droppableId: to }, draggableId: 'PAID' });
  const press = () => buttons(expand(page.find(node => node.props?.onDragEnd)[0]), '可取貨')[0].props.onClick({ stopPropagation() {} });
  drag('ready'); press();
  await page.settle();
  assert.equal(asked.length, 2);
  assert.match(asked[0], /寄/);
  assert.deepEqual(sent, []);
  answer = true;
  drag('ready');
  await page.settle();
  press();
  await page.settle();
  assert.deepEqual(sent, ['ready', 'ready']);
  drag('completed');
  await page.settle();
  assert.equal(asked.length, 4, '其他狀態不多問');
});
await test('儀表板金額標明不是實際營收', async () => {
  const page = await mountPage('app/admin/page.tsx', dashboardStubs, { window: {}, fetch: async url => url.includes('/orders') ? Response.json({ success: true, data: [] }) : new Response('{}') });
  assert.equal(page.html().match(/非實際營收，以試算表為準/g)?.length, 2);
});

/** 名額 RPC 用假資料照資料庫函式的規則計算：兩站合計、分取貨方式、排除已取消。 */
function capacityDb(orders, settings) {
  const tables = { orders, business_settings: Object.entries(settings).map(([setting_key, setting_value]) => ({ setting_key, setting_value, updated_at: 'v1' })) };
  const setting = key => tables.business_settings.find(row => row.setting_key === key)?.setting_value;
  return { tables, setting, db: { ...memoryDb(tables), rpc: async (name, args) => {
    assert.equal(name, 'check_daily_capacity');
    if (settings.rpcFails) return { data: null, error: { message: 'down' } };
    const capacity = setting('daily_capacity');
    const limit = capacity.special_dates[args.check_date] ?? capacity.default_limit;
    const count = tables.orders.filter(o => o.pickup_time.slice(0, 10) === args.check_date && o.delivery_method === args.delivery_method_param && o.status !== 'cancelled').length;
    return { data: [{ date: args.check_date, current_count: count, capacity_limit: limit, available: count < limit, reason: '' }], error: null };
  } } };
}
const seat = (order_id, day, extra = {}) => ({ order_id, checkout_site: 'shop', customer_name: '客', phone: '1', email: null, items: [], final_price: 1, total_price: 1,
  pickup_time: `${day} 13:00-14:00`, delivery_method: 'pickup', status: 'pending', created_at: '2026-12-20T00:00:00Z', updated_at: null, ...extra });
// 2099-01-06 週二、01-07 週三、01-05 週一（固定公休）
const FULL = '2099-01-06', FREE = '2099-01-07', MONDAY = '2099-01-05';
const hours = { closed_days: [1], special_closures: ['2099-01-09'], special_openings: ['2099-01-12'] };
await test('改取貨日／恢復已取消：滿單或公休先回 409，確認後才放行', async () => {
  const run = async (order, body, settings = {}) => {
    const { db, tables } = capacityDb([order, seat('A', FULL), seat('B', FULL, { checkout_site: 'map' }), seat('C', FREE), seat('X', FREE, { status: 'cancelled' })],
      { daily_capacity: { default_limit: 2, special_dates: {} }, business_hours: hours, ...settings });
    const { PATCH } = adminRoute('app/api/admin/orders/[orderId]/route.ts', db, { '@/lib/supabase-server': {},
      '@/src/services/order-status-side-effects.service': { runOrderStatusSideEffects: async () => ({ channels: {} }) } });
    const response = await PATCH({ json: async () => body }, { params: Promise.resolve({ orderId: order.order_id }) });
    return { status: response.status, ...(await response.json()), saved: tables.orders[0] };
  };
  const moving = () => seat('ME', '2099-01-08');
  const full = await run(moving(), { pickup_time: `${FULL} 13:00-14:00` });
  assert.deepEqual([full.status, full.code], [409, 'CAPACITY_WARNING']);
  assert.match(full.message, /已有 2 張訂單，上限 2 張/);
  assert.equal(full.saved.pickup_time.slice(0, 10), '2099-01-08', '警告時不能寫入');
  assert.equal((await run(moving(), { pickup_time: `${FULL} 13:00-14:00`, override_capacity: 'true' })).status, 409);
  const forced = await run(moving(), { pickup_time: `${FULL} 13:00-14:00`, override_capacity: true });
  assert.deepEqual([forced.status, forced.saved.pickup_time.slice(0, 10)], [200, FULL]);
  assert.equal((await run(moving(), { pickup_time: `${FREE} 13:00-14:00` })).status, 200, '已取消的不佔名額');
  assert.match((await run(moving(), { pickup_time: `${MONDAY} 13:00-14:00` })).message, /公休/);
  assert.match((await run(moving(), { pickup_time: '2099-01-09 13:00-14:00' })).message, /店休/);
  assert.equal((await run(moving(), { pickup_time: '2099-01-12 13:00-14:00' })).status, 200, '特別開店日可接');
  assert.match((await run(moving(), { pickup_time: `${FREE} 13:00-14:00` }, { daily_capacity: { default_limit: 2, special_dates: { [FREE]: 0 } } })).message, /上限是 0/);
  assert.equal((await run(seat('ME', '2099-01-08', { status: 'cancelled' }), { status: 'pending' })).status, 200);
  assert.equal((await run(seat('ME', FULL, { status: 'cancelled' }), { status: 'pending' })).code, 'CAPACITY_WARNING');
  assert.equal((await run(seat('ME', FULL), { pickup_time: `${FULL} 15:00-16:00` })).status, 200, '同一天改時段不算自己');
  assert.equal((await run(seat('ME', FULL), { status: 'cancelled' })).status, 200);
  assert.equal((await run(seat('ME', FULL), { status: 'paid' })).status, 200);
  assert.equal((await run(seat('ME', '2099-01-08', { status: 'cancelled' }), { pickup_time: `${FULL} 13:00-14:00` })).status, 200, '仍是取消狀態不佔名額');
  assert.equal((await run(seat('ME', '2099-01-08', { delivery_method: 'delivery' }), { pickup_time: `${FULL} 上午` })).status, 200, '宅配與自取分開算');
  assert.match((await run(moving(), { pickup_time: `${FREE} 13:00-14:00` }, { rpcFails: true })).message, /無法確認/);
});
await test('訂單編輯頁：名額警告顯示原因，確認才帶 override 重送', async () => {
  const run = async answer => {
    const sent = [], asked = [], routes = [];
    const none = () => null;
    const page = await mountPage('app/admin/orders/[orderId]/page.tsx', {
      'next/navigation': { useRouter: () => ({ push: to => routes.push(to) }), useParams: () => ({ orderId: 'ME' }) },
      '@/components/shared/empty-state': { EmptyState: none }, '@/components/shared/loading-state': { LoadingState: none },
      '@/components/shared/page-header': { PageHeader: none }, '@/components/shared/status-badge': { StatusBadge: none },
    }, { window: { alert() {}, confirm: message => { asked.push(message); return answer; } }, fetch: async (_, options) => {
      if (!options) return Response.json({ success: true, data: seat('ME', FULL, { status: 'cancelled' }) });
      const body = JSON.parse(options.body);
      sent.push(body);
      return body.override_capacity ? Response.json({ success: true }) : Response.json({ success: false, code: 'CAPACITY_WARNING', message: '那天滿了。' }, { status: 409 });
    } });
    page.find(node => node.type === 'select' && node.props.value === 'cancelled')[0].props.onChange({ target: { value: 'pending' } });
    click(page, '儲存');
    click(page, '確認儲存');
    await page.settle();
    return { sent, asked, routes, html: page.html() };
  };
  const no = await run(false);
  assert.match(no.asked[0], /那天滿了/);
  assert.deepEqual([no.sent.length, no.routes.length], [1, 0]);
  assert.match(no.html, /尚未儲存：那天滿了/);
  const yes = await run(true);
  assert.deepEqual(yes.sent.map(body => body.override_capacity), [undefined, true]);
  assert.deepEqual(yes.routes, ['/admin/orders']);
});

await test('站外已接張數：扣當日上限、可復原，不碰店休與手動關閉', async () => {
  const { db, setting } = capacityDb([], { daily_capacity: { default_limit: 8, special_dates: { '2098-12-31': 0, '2099-02-03': 3 }, note: 'keep' },
    business_hours: { closed_days: [1], special_closures: ['2099-01-21', '2099-01-22'], special_openings: ['2099-02-09'] } });
  const route = adminRoute('app/api/admin/capacity/offline/route.ts', db);
  const put = async (date, count) => { const response = await route.PUT({ json: async () => ({ date, count }) }); return { status: response.status, ...(await response.json()) }; };
  assert.equal((await put(FREE, 3)).status, 200);
  assert.deepEqual(plain(setting('daily_capacity')), { default_limit: 8, note: 'keep', special_dates: { '2098-12-31': 0, '2099-02-03': 3, [FREE]: 5 }, offline_orders: { [FREE]: 3 } });
  await put(FREE, 10);
  assert.equal(setting('daily_capacity').special_dates[FREE], 0, '最低 0');
  assert.equal((await put('2099-02-09', 2)).status, 200, '特別營業日（週一）可扣');
  assert.equal(setting('daily_capacity').special_dates['2099-02-09'], 6);
  const before = plain(setting('daily_capacity'));
  for (const [date, count, reason] of [['2099-01-21', 1, /店休/], ['2099-01-22', 1, /店休/], [MONDAY, 1, /公休/], ['2098-12-31', 1, /關閉/], ['2098-12-31', 0, /關閉/],
    ['2099-02-03', 1, /上限 3/], ['2020-01-01', 1, /過去/], ['2099-02-30', 1, /日期/], [FREE, 1.5, /整數/], [FREE, -1, /整數/], [FREE, '2', /整數/], [undefined, 1, /日期/]]) {
    const result = await put(date, count);
    assert.equal(result.status, 400, `${date} ${count}`);
    assert.match(result.error, reason);
  }
  assert.deepEqual(plain(setting('daily_capacity')), before, '被拒絕時不能改設定');
  for (const date of [FREE, '2099-02-09']) assert.equal((await put(date, 0)).status, 200);
  assert.deepEqual(plain(setting('daily_capacity')), { default_limit: 8, note: 'keep', special_dates: { '2098-12-31': 0, '2099-02-03': 3 }, offline_orders: {} });
});
await test('設定剛被別人改過：站外張數不覆蓋', async () => {
  const { replaceSettingVersion } = load('src/repositories/settings.repository.ts', { '@/lib/supabase-admin': { createAdminClient: () => memoryDb({ business_settings: [{ setting_key: 'k', setting_value: 1, updated_at: 'v2' }] }) } });
  assert.equal(await replaceSettingVersion('k', 9, 'v1'), false);
  assert.equal(await replaceSettingVersion('k', 9, 'v2'), true);
});
await test('儲存產能設定：站外張數隨新上限重算，舊分頁不洗掉紀錄，手動關閉優先', () => {
  const { mergeDailyCapacity } = load('src/lib/offline-capacity.ts');
  const merge = (submitted, current) => { const { special_dates, offline_orders } = plain(mergeDailyCapacity(submitted, current)); return { special_dates, offline_orders }; };
  const current = { default_limit: 8, special_dates: { a: 6, z: 0 }, offline_orders: { a: 2 } };
  assert.deepEqual(merge({ ...current, default_limit: 10 }, current), { special_dates: { a: 8, z: 0 }, offline_orders: { a: 2 } });
  assert.deepEqual(merge({ default_limit: 8, special_dates: { z: 0 } }, current), { special_dates: { a: 6, z: 0 }, offline_orders: { a: 2 } });
  assert.deepEqual(merge({ default_limit: 8, special_dates: { a: 0 } }, current), { special_dates: { a: 0 }, offline_orders: {} });
  assert.deepEqual(merge(current, { default_limit: 8, special_dates: { z: 0 } }), { special_dates: { z: 0 }, offline_orders: {} }, '已復原的不能被舊分頁帶回來');
});
await test('設定 API 與設定頁：儲存產能不洗掉站外紀錄；鎖定清單只列手動鎖定', async () => {
  const current = { default_limit: 8, special_dates: { '2099-01-07': 5, '2099-03-03': 0 }, offline_orders: { '2099-01-07': 3 } };
  let written;
  const { PUT } = adminRoute('app/api/admin/settings/route.ts', null, { '@/src/repositories/settings.repository': {
    fetchBusinessSettings: async () => ({ daily_capacity: current }), updateBusinessSetting: async (_, value) => { written = plain(value); return value; } } });
  await PUT({ json: async () => ({ setting_key: 'daily_capacity', setting_value: { default_limit: 10, special_dates: { '2099-03-03': 0 } } }) });
  assert.deepEqual(written, { default_limit: 10, special_dates: { '2099-03-03': 0, '2099-01-07': 7 }, offline_orders: { '2099-01-07': 3 } });

  const page = await mountPage('app/admin/settings/page.tsx', {
    '@/components/shared/empty-state': { EmptyState: () => null }, '@/components/shared/loading-state': { LoadingState: () => null },
    '@/components/shared/page-header': { PageHeader: () => null }, '@/components/admin/settings/ExtendedSettings': { __esModule: true, default: () => null },
    '@/components/admin/settings/OfflineOrders': { __esModule: true, default: () => null },
  }, { setTimeout() {}, document: {}, fetch: async () => Response.json({ reservation_rules: { min_advance_days: 3, max_advance_days: 60, allow_rush_orders: false, rush_order_fee_percentage: 20 }, daily_capacity: current }) });
  assert.match(page.html(), /2099-03-03/);
  assert.doesNotMatch(page.html(), /2099-01-07/);
  const panel = () => page.find(node => node.props?.onSaved)[0].props;
  panel().onSaved({ default_limit: 8, special_dates: { '2099-01-08': 6, '2099-03-03': 0 }, offline_orders: { '2099-01-08': 2 } });
  assert.deepEqual(plain(panel().capacity), { default_limit: 8, special_dates: { '2099-01-08': 6, '2099-03-03': 0 }, offline_orders: { '2099-01-08': 2 } });
});
await test('站外接單區塊：送出日期張數、列出紀錄、可復原', async () => {
  const sent = [], saved = [];
  const capacity = { default_limit: 8, special_dates: { '2099-01-07': 5, '2099-03-03': 0 }, offline_orders: { '2099-01-07': 3 } };
  const page = await mountPage('components/admin/settings/OfflineOrders.tsx', {}, { fetch: async (url, options) => { sent.push([url, JSON.parse(options.body)]); return Response.json({ success: true, data: capacity }); } },
    { capacity, onSaved: value => saved.push(value) });
  assert.match(page.html(), /2099-01-07：站外 3 張，網站還可接上限 5 張/);
  assert.doesNotMatch(page.html(), /2099-03-03/, '手動關閉的日期不在這裡，不會被復原');
  click(page, '扣除名額');
  assert.equal(sent.length, 0);
  page.find(node => node.props?.type === 'date')[0].props.onChange({ target: { value: '2099-01-08' } });
  page.find(node => node.props?.type === 'number')[0].props.onChange({ target: { value: '2' } });
  click(page, '扣除名額');
  await page.settle();
  click(page, '復原');
  await page.settle();
  assert.deepEqual(plain(sent.map(([, body]) => body)), [{ date: '2099-01-08', count: 2 }, { date: '2099-01-07', count: 0 }]);
  assert.equal(saved.length, 2);
});

await test('未付款佔名額：只列今天起取貨的待付款單，確認後才取消', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date());
  const db = memoryDb({ orders: [seat('LATER', '2099-02-01', { checkout_site: 'map' }), seat('TODAY', today), seat('PAST', '2020-01-01'), seat('PAID', '2099-01-01', { status: 'paid' }),
    seat('GONE', '2099-01-01', { status: 'cancelled' }), seat('OTHER', '2099-01-01', { checkout_site: 'hidden' })] });
  const listed = await (await adminRoute('app/api/admin/orders/unpaid/route.ts', db).GET({})).json();
  assert.deepEqual(listed.data.map(row => row.order_id), ['TODAY', 'LATER']);
  assert.equal((await adminRoute('app/api/admin/orders/unpaid/route.ts', db, { '@/app/api/admin/_utils/ensureAdmin': { ensureAdmin: async () => false } }).GET({})).status, 401);

  const { waitedLabel } = load('components/admin/UnpaidHolds.tsx', { react: {} });
  assert.equal(waitedLabel('2026-12-20T00:00:00Z', Date.parse('2026-12-22T05:30:00Z')), '2 天 5 小時');
  const sent = [];
  let answer = false, refreshed = 0;
  const page = await mountPage('components/admin/UnpaidHolds.tsx', {}, { window: { alert() {}, confirm: () => answer }, fetch: async (url, options) => {
    if (options) { sent.push([url, JSON.parse(options.body)]); return Response.json({ success: true }); }
    return Response.json({ success: true, data: [seat('HOLD', '2099-01-01', { updated_at: 'v1' })] });
  } }, { onCancelled: () => { refreshed++; } });
  assert.match(page.html(), /已等/);
  click(page, '取消並釋放');
  await page.settle();
  assert.equal(sent.length, 0);
  answer = true;
  click(page, '取消並釋放');
  await page.settle();
  assert.deepEqual(plain(sent), [['/api/admin/orders/HOLD', { status: 'cancelled', expected_updated_at: 'v1' }]]);
  assert.equal(refreshed, 1);
});

await test('會員優惠次數排除已取消的單，恢復後重新計入', async () => {
  const promo = { id: 'p', code: 'ONCE', description: '', discount_type: 'fixed', discount_value: 20, min_order_amount: 0, used_count: 0,
    max_uses: null, valid_from: null, valid_until: null, is_active: true, member_only: true, per_member_limit: 1 };
  const order = { order_id: 'O', promo_code: 'ONCE', user_id: 'u', checkout_site: 'shop', status: 'pending' };
  const service = load('src/services/promo-checkout.service.ts', { '@/lib/supabase-admin': { createAdminClient: () => memoryDb({ promo_codes: [promo], orders: [order],
    shop_promo_usages: [{ promo_code_id: 'p', order_id: 'O', user_id: 'u', state: 'reserved' }] }) } });
  for (const [status, valid] of [['pending', false], ['cancelled', true], ['paid', false], [null, false]]) {
    order.status = status;
    assert.equal((await service.validateCheckoutPromo('ONCE', 100, 'u')).valid, valid, String(status));
    const [offer] = await service.listMemberOffers('u');
    assert.deepEqual([offer.used_count, offer.available], [valid ? 0 : 1, valid]);
  }
});

await test('不影響前台的設定欄位有標明，且程式沒有其他讀取處', () => {
  const settings = source('components/admin/settings/ExtendedSettings.tsx');
  assert.equal(settings.match(/僅供內部紀錄，不會改變前台/g)?.length, 4);
  assert.doesNotMatch(source('lib/notifications.ts'), /store\.(phone|line_id)|weekday_hours|weekend_hours/);
});

if (failures.length) { console.error(`${failures.length} 項失敗`); process.exit(1); }
