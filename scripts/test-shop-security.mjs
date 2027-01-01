import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { createFormControl } from 'react-hook-form';

// Run source with in-memory dependencies only: no database, provider, email or login.
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const nativeRequire = createRequire(import.meta.url);
const quiet = { log() {}, info() {}, warn() {}, error() {} };
function load(file, stubs = {}, env = {}, cache = new Map(), globals = {}) {
  const path = resolve(root, file);
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} };
  cache.set(path, module.exports);
  const source = readFileSync(path, 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } });
  vm.runInNewContext(outputText, {
    module, exports: module.exports, process: { env }, console: quiet,
    Buffer, URL, URLSearchParams, Date, Object, Request, Response, AbortSignal, ...globals,
    require: name => {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      if (['crypto', 'node:crypto', 'parse5'].includes(name)) return nativeRequire(name);
      if (name.startsWith('@/') || name.startsWith('.')) {
        const target = name.startsWith('@/') ? resolve(root, name.slice(2)) : resolve(dirname(path), name);
        const alias = `@/${target.slice(root.length + 1)}`;
        if (Object.hasOwn(stubs, alias)) return stubs[alias];
        return load(`${target}.ts`, stubs, env, cache, globals);
      }
      throw new Error(`Unexpected external dependency: ${name}`);
    },
  }, { filename: file });
  return module.exports;
}
const env = { ORDER_SUCCESS_TOKEN_SECRET: 'offline-only-fixture-signing-key',
  LINEPAY_CHANNEL_ID: 'fixture-id', LINEPAY_CHANNEL_SECRET: 'fixture-secret' };
function request(path, method = 'POST', body = {}, origin = 'https://shop.kiwimu.com', cookies = {}) {
  const req = new Request(`https://shop.kiwimu.com${path}`, {
    method, headers: origin == null ? {} : { origin, 'Content-Type': 'application/json' },
    ...(['GET', 'HEAD'].includes(method) ? {} : { body: JSON.stringify(body) }),
  });
  req.nextUrl = new URL(req.url);
  req.cookies = { get: name => cookies[name] ? { value: cookies[name] } : undefined,
    getAll: () => Object.entries(cookies).map(([name, value]) => ({ name, value })) };
  return req;
}
const next = { NextResponse: {
  json(body, options = {}) {
    const response = new Response(JSON.stringify(body), { status: options.status ?? 200 });
    response.cookieWrites = [];
    response.cookies = { set: (...args) => response.cookieWrites.push(args) };
    return response;
  },
  redirect(url) { return new Response(null, { status: 307, headers: { location: url } }); },
  next() { return { cookies: { set() {} }, headers: new Headers() }; },
} };
function query(result) {
  const builder = { then: (yes, no) => Promise.resolve(result).then(yes, no),
    single: async () => result, maybeSingle: async () => result };
  for (const key of ['select', 'eq', 'lt', 'gt', 'is', 'order', 'limit']) builder[key] = () => builder;
  return builder;
}

const { csvEscape } = load('src/lib/csv-cell.ts');
for (const value of ['=1+1', '+SUM(1,2)', '-1+2', '@SUM(1)', '\t=1', '\r\n+1', '\u0000@1', '\uFEFF=1']) {
  const cell = csvEscape(value);
  const decoded = cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell;
  assert.equal(decoded, `'${value}`);
}
assert.equal(csvEscape(-99), '-99');
assert.equal(csvEscape('正常甜點'), '正常甜點');
assert.equal(csvEscape('a,b"c\r\nd'), '"a,b""c\r\nd"');

let sends = 0;
const dispatcher = load('src/services/marketing/dispatcher.ts', {
  '@/lib/email/resend': { sendEmail: async () => { sends++; return true; } },
});
const hostile = '<a href="https://example.invalid">假通知</a> & $& {order_id}';
const rendered = dispatcher.renderTemplate({ title: '{customer_name}', message: '<p>{customer_name}</p>' }, { customer_name: hostile });
assert.ok(rendered.html.startsWith('<p>&lt;a href=&quot;'));
assert.ok(rendered.html.includes('$&amp; {order_id}'));
assert.equal(rendered.subject, hostile);
assert.equal(dispatcher.renderTemplate({ title: '{constructor}', message: '<b>{missing}</b>' }).html, '<b></b>');
for (const message of ['<a href="{customer_name}">link</a>', '<a title=">{customer_name}">x</a>', '<style>{customer_name}</style>',
  '<a title=foo" href={customer_name}>Read</a>', '<style>{customer_name}', '<script>{customer_name}',
  '<!-- {customer_name} -->', '<svg><text>{customer_name}</text></svg>', '<a title="{customer_name}']) {
  assert.throws(() => dispatcher.renderTemplate({ title: 'test', message }, { customer_name: hostile }));
}
assert.equal(dispatcher.renderTemplate({ title: '{customer_name}', message: '<b>歡迎</b>' }, { customer_name: 'a\r\nb' }).subject, 'a  b');
const { renderEmailTextTemplate } = load('lib/email/html.ts');
assert.equal(renderEmailTextTemplate('<!doctype html><html><body><p>{customer_name}</p></body></html>', { customer_name: '正常顧客 & 測試' }), '<!doctype html><html><body><p>正常顧客 &amp; 測試</p></body></html>');
assert.equal((await dispatcher.sendViaChannel('email', 'fixture@example.invalid', rendered, { unsubscribeToken: '' })).ok, false);
assert.equal(sends, 0);
const enabled = load('src/services/marketing/dispatcher.ts', {
  '@/lib/email/resend': { sendEmail: async () => { sends++; return true; } },
}, { SHOP_MARKETING_SEND_ENABLED: 'true' });
assert.equal((await enabled.sendViaChannel('email', 'fixture@example.invalid', rendered, { unsubscribeToken: 'fixture-token' })).ok, true);
assert.equal(sends, 1);
const noRepository = new Proxy({}, { get() { throw new Error('Disabled engine reached database'); } });
const campaigns = load('src/services/marketing/campaign.service.ts', {
  '@/src/repositories/marketing.repository': noRepository, './dispatcher': dispatcher,
});
assert.equal((await campaigns.runDueCampaigns()).disabled, true);
await assert.rejects(campaigns.runCampaign({ id: 'fixture' }), /暫停/);
const automation = load('src/services/marketing/automation.service.ts', {
  '@/src/repositories/marketing.repository': noRepository, './dispatcher': dispatcher,
});
await automation.runOrderAutomation('fixture@example.invalid', {});

const { isSameOriginMutation } = load('src/lib/request-origin.ts');
for (const origin of ['https://blog.kiwimu.com', 'https://shop.kiwimu.com.evil.invalid', 'null', null, 'https://shop.kiwimu.com/path']) {
  assert.equal(isSameOriginMutation(request('/api/admin/menu', 'POST', {}, origin)), false);
}
assert.equal(isSameOriginMutation(request('/api/admin/menu')), true);
assert.equal(isSameOriginMutation(new Request('http://localhost:5226/api/admin/upload', { method: 'POST', headers: { origin: 'http://localhost:5226', 'Content-Type': 'multipart/form-data' } })), true);
assert.equal(isSameOriginMutation(new Request('https://fixture.vercel.app/api/admin/menu', { method: 'POST', headers: { origin: 'https://fixture.vercel.app' } })), true);
const proxy = load('proxy.ts', {
  'next/server': next, '@supabase/ssr': { createServerClient() { throw new Error('Rejected request reached session'); } },
});
const cross = request('/api/admin/menu', 'POST', {}, 'https://blog.kiwimu.com');
cross.headers.set('rsc', '1');
assert.equal((await proxy.proxy(cross)).status, 403);

const paymentTokens = load('src/lib/order-payment-token.ts', {}, env);
const orderId = 'ORD-ABCDEF0123456789';
const paymentToken = paymentTokens.generateOrderPaymentToken(orderId);
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, paymentToken), true);
assert.equal(paymentTokens.verifyOrderPaymentToken('ORD-OTHER', paymentToken), false);
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, paymentToken.replace(/.$/, 'x')), false);
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, `1000000000000.${'0'.repeat(64)}`), false);
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, '{}'), false);
assert.equal(load('src/lib/order-payment-token.ts').verifyOrderPaymentToken(orderId, paymentToken), false);
assert.equal(load('src/lib/order-success-token.ts', {}, env).verifyOrderSuccessToken(orderId, paymentToken).valid, false);

let providerCalls = 0;
let currentUser = null;
let order = { order_id: orderId, user_id: 'fixture-owner', final_price: 99, total_price: 999,
  status: 'paid', items: [{ name: 'fixture', price: 99, quantity: 1 }], linepay_transaction_id: 'fixture-transaction' };
const paymentStubs = {
  'next/server': next,
  '@/lib/supabase-admin': { createAdminClient: () => ({ from: () => ({
    ...query({ data: order, error: null }), update: () => query({ data: { order_id: orderId }, error: null }),
  }) }) },
  '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) } }) },
  '@/app/api/admin/_utils/ensureAdmin': { ensureAdmin: async () => false },
  '@/src/services/settings.service': { getPaymentSettings: async () => ({}), canUseLinePay: () => true },
  '@/src/lib/site-url': { getPublicSiteUrl: () => 'https://shop.kiwimu.com' },
  '@/lib/notifications': { sendDiscordNotify: async () => true },
  '@/lib/linepay': { getLinePayClient: () => ({
    requestPayment: async payload => { providerCalls++; assert.equal(payload.amount, 99); return { returnCode: '0000', info: { transactionId: 'fixture-transaction', paymentUrl: { web: 'https://example.invalid/payment' } } }; },
    confirmPayment: async () => { providerCalls++; throw new Error('This control must not confirm payment'); },
  }) },
  '@/src/services/order-status-side-effects.service': { runOrderStatusSideEffects: async () => { throw new Error('Unexpected side effect'); } },
};
const paymentRoute = load('app/api/payment/linepay/request/route.ts', paymentStubs, env);
let response = await paymentRoute.POST(request('/api/payment/linepay/request', 'POST', { orderId }));
assert.equal(response.status, 403);
assert.equal((await response.json()).orderSuccessUrl, undefined);
currentUser = { id: 'someone-else' };
assert.equal((await paymentRoute.POST(request('/api/payment/linepay/request', 'POST', { orderId }))).status, 403);
currentUser = { id: 'fixture-owner' };
response = await paymentRoute.POST(request('/api/payment/linepay/request', 'POST', { orderId }));
assert.equal(response.status, 409);
assert.ok((await response.json()).orderSuccessUrl.includes('&t='));
currentUser = null;
const cookie = { [paymentTokens.orderPaymentCookieName(orderId)]: paymentToken };
order = { ...order, status: 'pending', user_id: null };
assert.equal((await paymentRoute.POST(request('/api/payment/linepay/request', 'POST', { orderId, amount: 1 }, undefined, cookie))).status, 400);
assert.equal(providerCalls, 0);
assert.equal((await paymentRoute.POST(request('/api/payment/linepay/request', 'POST', { orderId, amount: 99 }, undefined, cookie))).status, 200);
assert.equal(providerCalls, 1);
order.status = 'cancelled';
assert.equal((await paymentRoute.POST(request('/api/payment/linepay/request', 'POST', { orderId }, undefined, cookie))).status, 422);
const confirm = load('app/api/payment/linepay/confirm/route.ts', paymentStubs, env);
response = await confirm.GET(request(`/api/payment/linepay/confirm?orderId=${orderId}&transactionId=fixture-transaction`, 'GET'));
assert.ok(response.headers.get('location').includes('payment_not_verified'));
assert.equal(providerCalls, 1);

let sessionCalls = 0;
let sessionResult = { data: { user: null, session: null }, error: { message: 'fixture rejection' } };
const sessions = load('app/api/auth/set-session/route.ts', { 'next/server': next, '@supabase/ssr': {
  createServerClient: (_url, _key, options) => ({ auth: { setSession: async () => {
    sessionCalls++; options.cookies.setAll([{ name: 'sb-fixture', value: 'fixture', options: {} }]); return sessionResult;
  } } }),
} });
assert.equal((await sessions.POST(request('/api/auth/set-session', 'POST', { access_token: 'fixture', refresh_token: 'fixture' }, 'https://blog.kiwimu.com'))).status, 403);
assert.equal(sessionCalls, 0);
response = await sessions.POST(request('/api/auth/set-session', 'POST', { access_token: 'fixture', refresh_token: 'fixture' }));
assert.equal(response.status, 401);
assert.equal(response.cookieWrites.length, 0);
sessionResult = { data: { user: { id: 'fixture' }, session: {} }, error: null };
assert.equal((await sessions.POST(request('/api/auth/set-session', 'POST', { access_token: 'fixture', refresh_token: 'fixture' }))).status, 200);
assert.equal((await sessions.DELETE(request('/api/auth/set-session', 'DELETE', {}, null))).status, 403);

// 登出：從原始 Cookie 標頭清掉所有 sb-*。分段切在 %XX 中間時，框架逐筆解碼會直接丟掉，不能靠 request.cookies。
{
  const rawCookie = 'sb-fixture-auth-token=chunks:2; sb-fixture-auth-token.0=abc%E0; sb-fixture-auth-token.1=%A4def; sb-fixture-auth-token-code-verifier=v; sb-other=1; theme=dark; cart=%7B%7D';
  const logout = new Request('https://shop.kiwimu.com/api/auth/set-session', {
    method: 'DELETE', headers: { origin: 'https://shop.kiwimu.com', cookie: rawCookie },
  });
  logout.nextUrl = new URL(logout.url);
  const decodable = {};
  for (const part of rawCookie.split('; ')) {
    const [name, value] = [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)];
    try { decodable[name] = decodeURIComponent(value); } catch { /* Next 會丟掉這筆 */ }
  }
  logout.cookies = { get: name => decodable[name] ? { value: decodable[name] } : undefined,
    getAll: () => Object.entries(decodable).map(([name, value]) => ({ name, value })) };
  const logoutResponse = await sessions.DELETE(logout);
  assert.equal(logoutResponse.status, 200);
  const cleared = logoutResponse.headers.getSetCookie();
  assert.deepEqual(cleared.map(line => line.split('=')[0]).sort(), [
    'sb-fixture-auth-token', 'sb-fixture-auth-token-code-verifier', 'sb-fixture-auth-token.0', 'sb-fixture-auth-token.1', 'sb-other',
  ]);
  assert.ok(cleared.every(line => /Max-Age=0/.test(line) && /Domain=\.kiwimu\.com/.test(line)));
}

const { releasePromoUsage } = load('src/lib/promo-usage.ts');
let count = 1, updates = 0;
const promoDb = { from: () => ({
  select: () => query({ data: { used_count: count }, error: null }),
  update: payload => {
    updates++;
    if (updates === 1) count++; // another order reserves after our read
    let expected;
    const update = { eq: (key, value) => { if (key === 'used_count') expected = value; return update; },
      select: () => update, maybeSingle: async () => {
        if (count !== expected) return { data: null, error: null };
        count = payload.used_count; return { data: { id: 'fixture' }, error: null };
      } };
    return update;
  },
}) };
assert.equal(await releasePromoUsage(promoDb, 'fixture'), true);
assert.equal(count, 1); // other successful order is preserved
let uncertainUpdates = 0;
const ambiguousDb = { from: () => ({ select: () => query({ data: { used_count: 2 }, error: null }),
  update: () => { uncertainUpdates++; return query({ data: null, error: { message: 'Network failure after commit' } }); },
}) };
assert.equal(await releasePromoUsage(ambiguousDb, 'fixture'), false);
assert.equal(uncertainUpdates, 1);

let released = 0, insertMode = 'unknown', persisted;
const fixturePromo = { id: 'fixture-promo', code: 'FIXTURE', member_only: false, per_member_limit: null, description: null, used_count: 1, max_uses: 20, is_active: true,
  valid_from: null, valid_until: null, discount_type: 'fixed', discount_value: 10, min_order_amount: 0 };
const serviceDb = {
  from: table => {
    if (table === 'menu_items') return query({ data: [{ id: 'menu', name: 'fixture-dessert', is_available: true }], error: null });
    if (table === 'menu_variants') return query({ data: [{ id: 'variant', menu_item_id: 'menu', variant_name: '標準', price: 99 }], error: null });
    assert.equal(table, 'promo_codes');
    return { ...query({ data: fixturePromo, error: null }), update: () => query({ data: { id: fixturePromo.id }, error: null }) };
  },
  rpc: async (name, args) => {
    if (name === 'reserve_shop_promo_usage') { assert.equal(args.p_expected_discount, 10); return { data: { ok: true, id: 'fixture-usage' }, error: null }; }
    if (name === 'release_shop_promo_usage') { assert.equal(args.p_id, 'fixture-usage'); released++; return { data: true, error: null }; }
    return { data: [name === 'validate_reservation' ? { valid: true } : { available: true }], error: null };
  },
};
const serviceStubs = {
  'next/server': { after() { throw new Error('No request context in fixture'); } },
  '@/lib/supabase-admin': { createAdminClient: () => serviceDb },
  '@/src/repositories/order.repository': { findRecentDuplicateOrder: async () => null, insertOrder: async payload => {
    persisted = payload;
    if (insertMode === 'unknown') throw new Error('Lost acknowledgment');
    if (insertMode === 'rejected') throw { code: 'P0001' };
    return payload;
  } },
  '@/src/lib/event-bus': { EventBus: { emit: async () => {} } },
  '@/src/services/settings.service': {
    getDeliverySettings: async () => ({ pickup_available: true, delivery_available: true, delivery_fee: 150, free_delivery_threshold: 2000 }),
    getOrderRules: async () => ({ minimum_order_amount: 0 }),
    getBusinessHours: async () => ({ closed_days: [], special_closures: [], special_openings: [] }),
  },
};
const service = load('src/services/order.service.ts', serviceStubs);
const orderInput = { customer_name: 'fixture customer', phone: '1234567890', pickup_time: '2099-01-02 13:00-14:00',
  items: [{ id: 'menu-variant', name: 'fixture-dessert', quantity: 1, price: 1 }],
  promo_code: 'FIXTURE', total_price: 1, payment_date: '2099-01-01' };
await assert.rejects(service.createOrder(orderInput, null), error => error.name === 'OrderPersistenceUncertainError');
assert.equal(released, 0); // unknown commit retains reservation
assert.equal(persisted.payment_date, null);
assert.equal(persisted.final_price, 89);
insertMode = 'rejected';
await assert.rejects(service.createOrder(orderInput, null), error => error.name === 'OrderValidationError');
assert.equal(released, 1); // only a confirmed transactional rejection releases once
insertMode = 'success';
assert.equal((await service.createOrder(orderInput, 'fixture-owner')).finalPrice, 89);
assert.equal(released, 1);
assert.equal(persisted.user_id, 'fixture-owner');

// 連點、逾時重送：10 分鐘內完全相同的待付款單直接沿用，不得再寫第二張、不得預扣優惠碼。
{
  let dupInserted = 0, dupLookup = null;
  const releasedBefore = released;
  const dupService = load('src/services/order.service.ts', { ...serviceStubs,
    '@/src/repositories/order.repository': {
      findRecentDuplicateOrder: async payload => { dupLookup = payload; return { order_id: 'ORD-EXISTING', final_price: 89 }; },
      insertOrder: async payload => { dupInserted++; return payload; },
    },
  });
  const dup = await dupService.createOrder(orderInput, null);
  assert.equal(dup.orderId, 'ORD-EXISTING');
  assert.equal(dup.finalPrice, 89);
  assert.equal(dupInserted, 0);
  assert.equal(dupLookup.phone, orderInput.phone);
  assert.equal(dupLookup.status, 'pending');
  assert.equal(released, releasedBefore);
  console.log('PASS duplicate submission reuses the pending order.');
}

// 營業日規則：加休 ＞ 特別開店日（僅自取） ＞ 每週公休。2027-02-01、02-08、02-15 都是週一。
const days = load('src/lib/business-days.ts');
const dayRules = days.parseBusinessDayRules({ closed_days: [1], special_closures: ['2027-01-21', '2027-02-22'], special_openings: ['2027-02-08', '2027-02-22'] });
assert.equal(days.getDayBlock('2027-02-08', 'pickup', dayRules), null);
assert.equal(days.getDayBlock('2027-02-08', 'delivery', dayRules), 'no_delivery');
for (const monday of ['2027-02-01', '2027-02-15']) assert.equal(days.getDayBlock(monday, 'pickup', dayRules), 'closed_weekday');
assert.equal(days.getDayBlock('2027-02-22', 'pickup', dayRules), 'special_closure'); // 同一天兩邊都有 → 休
assert.equal(days.getDayBlock('2027-01-21', 'pickup', dayRules), 'special_closure');
assert.equal(days.getDayBlock('2027-01-21', 'delivery', dayRules), 'special_closure');
assert.equal(days.getDayBlock('2027-02-07', 'pickup', dayRules), null);
assert.equal(days.getDayBlock('2027-02-07', 'delivery', dayRules), 'no_delivery'); // 週日宅配
assert.deepEqual([...days.parseBusinessDayRules(null).closed_days], [1]);
assert.deepEqual([...days.parseBusinessDayRules({ closed_days: [] }).closed_days], []);
assert.equal(days.pickupSlotsFor('2027-02-08').includes('11:00-12:00'), false); // 平日 13:00 開門
assert.equal(days.pickupSlotsFor('2027-02-08').includes('12:00-13:00'), false);
assert.equal(days.pickupSlotsFor('2027-02-08').includes('18:00-19:00'), false);
assert.equal(days.pickupSlotsFor('2027-02-06').includes('11:00-12:00'), true);  // 週六 11:00–19:00
assert.equal(days.pickupSlotsFor('2027-02-06').includes('12:00-13:00'), true);
assert.equal(days.pickupSlotsFor('2027-02-06').includes('18:00-19:00'), true);
assert.equal(days.pickupSlotsFor('2027-02-07').includes('11:00-12:00'), true);  // 週日 11:00–18:00
assert.equal(days.pickupSlotsFor('2027-02-07').includes('18:00-19:00'), false);
const dateInput = days.parseDateListInput('2027-02-08， 2027-2-9、2027-02-31 2027-02-08');
assert.deepEqual([...dateInput.dates], ['2027-02-08']);
assert.deepEqual([...dateInput.invalid], ['2027-2-9', '2027-02-31']);
// 後台載入後整包寫回，特別開店日不可遺失。
const settingsService = load('src/services/settings.service.ts', { '@/src/repositories/settings.repository': {
  fetchBusinessSettings: async () => ({ business_hours: { closed_days: [1], special_closures: ['2027-01-21'], special_openings: ['2027-02-08'] } }),
} });
const savedHours = JSON.parse(JSON.stringify(await settingsService.getBusinessHours()));
assert.deepEqual(savedHours.special_openings, ['2027-02-08']);
assert.deepEqual(savedHours.special_closures, ['2027-01-21']);
// 建單端也要套用同一套規則。
const dayService = load('src/services/order.service.ts', { ...serviceStubs, '@/src/services/settings.service': {
  ...serviceStubs['@/src/services/settings.service'], getBusinessHours: async () => dayRules } });
const orderOn = (date, extra = {}) => dayService.createOrder({ ...orderInput, promo_code: undefined, total_price: 99, pickup_time: `${date} 14:00-15:00`, ...extra }, null);
assert.equal((await orderOn('2027-02-08')).finalPrice, 99);
await assert.rejects(orderOn('2027-02-15'), error => error.name === 'OrderValidationError' && /公休/.test(error.message));
await assert.rejects(orderOn('2027-01-21'), error => error.name === 'OrderValidationError' && /店休/.test(error.message));
await assert.rejects(orderOn('2027-02-08', { delivery_method: 'delivery', delivery_address: 'fixture' }), error => error.name === 'OrderValidationError' && /宅配/.test(error.message));
// 時段、日期與宅配地址都由伺服器再檢查一次。2027-02-09 週二、02-06 週六、02-07 週日。
const refuses = (promise, pattern) => assert.rejects(promise, error => error.name === 'OrderValidationError' && pattern.test(error.message));
const at = (pickup_time, extra = {}) => orderOn('', { pickup_time, ...extra });
assert.equal((await at('2027-02-06 18:00-19:00')).finalPrice, 99);
assert.equal((await at('2027-02-07 11:00-12:00')).finalPrice, 99);
for (const bad of ['2027-02-09 11:00-12:00', '2027-02-07 18:00-19:00', '2027-02-09 03:00', '2027-02-09 上午', '2027-02-09']) await refuses(at(bad), /取貨時段/);
for (const bad of ['2027-02-31 14:00-15:00', '2027-2-9 14:00-15:00', 'x', 20270209]) await refuses(at(bad), /日期格式/);
const ship = { delivery_method: 'delivery', delivery_address: '台南市安南區測試路 1 號' };
assert.equal((await at('2027-02-09 上午', ship)).finalPrice, 249);
await refuses(at('2027-02-09 14:00-15:00', ship), /到貨時段/);
for (const delivery_address of [undefined, '', '   ', {}]) await refuses(at('2027-02-09 上午', { ...ship, delivery_address }), /宅配地址/);

// 0 元規格＝門市限定：伺服器必須拒絕，且不得寫入訂單（2026-10-17 抹茶拿鐵 $0 可下單）。
let zeroPersisted = 0;
const zeroPriceDb = { ...serviceDb, from: table => {
  if (table === 'menu_items') return query({ data: [{ id: 'menu', name: 'fixture-drink', is_available: true }], error: null });
  if (table === 'menu_variants') return query({ data: [{ id: 'variant', menu_item_id: 'menu', variant_name: '一般', price: 0 }], error: null });
  return serviceDb.from(table);
} };
const zeroService = load('src/services/order.service.ts', { ...serviceStubs,
  '@/lib/supabase-admin': { createAdminClient: () => zeroPriceDb },
  '@/src/repositories/order.repository': { findRecentDuplicateOrder: async () => null, insertOrder: async payload => { zeroPersisted++; return payload; } },
});
await assert.rejects(
  zeroService.createOrder({ ...orderInput, promo_code: undefined, items: [{ id: 'menu-variant', name: 'fixture-drink', quantity: 1, price: 0 }], total_price: 0 }, null),
  error => error.name === 'OrderValidationError' && /門市限定/.test(error.message),
);
assert.equal(zeroPersisted, 0);

// 飲品一律門市供應：即使有價格（菜單 150 元）也不得線上成立訂單（Penso 2026-10-18）。
let drinkPersisted = 0, drinkMenuColumns = '';
const drinkDb = { ...serviceDb, from: table => {
  if (table === 'menu_items') {
    const builder = query({ data: [{ id: 'menu', name: 'fixture-latte', is_available: true, category_id: 'drinks' }], error: null });
    builder.select = columns => { drinkMenuColumns = columns; return builder; };  // 防止查詢漏掉 category_id 時防線無聲失效
    return builder;
  }
  if (table === 'menu_variants') return query({ data: [{ id: 'variant', menu_item_id: 'menu', variant_name: '一般', price: 150 }], error: null });
  return serviceDb.from(table);
} };
const drinkService = load('src/services/order.service.ts', { ...serviceStubs,
  '@/lib/supabase-admin': { createAdminClient: () => drinkDb },
  '@/src/repositories/order.repository': { findRecentDuplicateOrder: async () => null, insertOrder: async payload => { drinkPersisted++; return payload; } },
});
await assert.rejects(
  drinkService.createOrder({ ...orderInput, promo_code: undefined, items: [{ id: 'menu-variant', name: 'fixture-latte', quantity: 1, price: 150 }], total_price: 150 }, null),
  error => error.name === 'OrderValidationError' && /門市供應/.test(error.message),
);
assert.equal(drinkPersisted, 0);
assert.match(drinkMenuColumns, /\bcategory_id\b/);

const createRoute = load('app/api/order/route.ts', {
  'next/server': next,
  '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) },
  '@/src/services/order.service': { ...service, createOrder: async () => ({ orderId, finalPrice: 99 }) },
  '@/src/repositories/marketing.repository': { setConsent: async () => {} },
}, { ...env, NODE_ENV: 'production' });
response = await createRoute.POST(request('/api/order', 'POST', orderInput));
assert.equal(response.status, 200);
assert.equal(response.cookieWrites.length, 2);
const [claimName, claimValue, claimOptions] = response.cookieWrites[1];
assert.equal(claimName, paymentTokens.orderPaymentCookieName(orderId, 'claim'));
assert.equal(claimOptions.httpOnly && claimOptions.secure && claimOptions.sameSite === 'strict', true);
assert.equal(claimOptions.path, '/api/order/claim');
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, claimValue), false, 'claim token must not pay');
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, response.cookieWrites[0][1], 'claim'), false, 'payment token must not claim');
{
  // 存進護照：要同站、已登入、有本單憑證；已屬於別人的訂單不改。
  let member = null, owner = null;
  const claimRoute = load('app/api/order/claim/route.ts', {
    'next/server': next,
    '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: member } }) } }) },
    '@/src/repositories/order.repository': { claimGuestOrder: async (id, userId) => { assert.equal(id, orderId); owner ??= userId; return owner === userId; } },
  }, env);
  const claim = (cookies, origin, id = orderId) => claimRoute.POST(request('/api/order/claim', 'POST', { orderId: id }, origin, cookies));
  const good = { [claimName]: claimValue };
  assert.equal((await claim(good, 'https://evil.invalid')).status, 403);
  assert.equal((await claim(good)).status, 401);
  member = { id: 'member-a' };
  assert.equal((await claim({})).status, 403);
  assert.equal((await claim({ [paymentTokens.orderPaymentCookieName('ORD-OTHER', 'claim')]: claimValue }, undefined, 'ORD-OTHER')).status, 403);
  assert.equal(owner, null);
  assert.equal((await claim(good)).status, 200);
  assert.equal((await claim(good)).status, 200);
  member = { id: 'member-b' };
  assert.equal((await claim(good)).status, 409);
  assert.equal(owner, 'member-a');
}
const [cookieName, value, options] = response.cookieWrites[0];
assert.equal(cookieName, paymentTokens.orderPaymentCookieName(orderId));
assert.equal(paymentTokens.verifyOrderPaymentToken(orderId, value), true);
assert.equal(options.httpOnly, true);
assert.equal(options.secure, true);
assert.equal(options.sameSite, 'strict');
assert.equal(options.path, '/api/payment/linepay/request');
assert.equal((await response.json()).payment_token, undefined);
const postWriteErrorRoute = load('app/api/order/route.ts', {
  'next/server': next,
  '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) },
  '@/src/services/order.service': { ...service, createOrder: async () => ({ orderId, finalPrice: 99 }) },
  '@/src/repositories/marketing.repository': { setConsent: async () => {} },
  '@/src/lib/order-payment-token': { generateOrderPaymentToken() { throw new service.OrderValidationError('post-write failure'); } },
}, env);
response = await postWriteErrorRoute.POST(request('/api/order', 'POST', orderInput));
assert.equal(response.status, 500);
assert.ok((await response.json()).message.includes('避免重複下單'));

// MBTI cookie -> checkout attribution -> persisted order -> registered Discord handler.
// Use the installed Next.js after()/AfterContext implementation, not a pretend timer.
nativeRequire('next/dist/server/node-environment');
const { after } = nativeRequire('next/server');
const { AfterContext } = nativeRequire('next/dist/server/after/after-context');
const { workAsyncStorage } = nativeRequire('next/dist/server/app-render/work-async-storage.external');
const { workUnitAsyncStorage } = nativeRequire('next/dist/server/app-render/work-unit-async-storage.external');
const linkageCache = new Map(), sharedGlobals = {}, discordRequests = [], memberEvents = [];
let emailEvents = 0, discordMode = 'ok', memberEventError = null;
const linkageEnv = { ...env, DISCORD_TOKEN: 'offline-only-fixture-token', DISCORD_ORDER_CHANNEL_ID: 'fixture-channel' };
const linkageStubs = {
  ...serviceStubs,
  'next/server': { ...next, after },
  '@/lib/supabase-admin': { createAdminClient: () => ({ ...serviceDb, rpc: (...args) => {
    if (args[0] !== 'insert_user_event_for_user') return serviceDb.rpc(...args);
    memberEvents.push(args);
    return { abortSignal: async signal => { assert.ok(signal instanceof AbortSignal); return { error: memberEventError }; } };
  } }) },
  '@/lib/email/resend': { sendEmail: async () => { throw new Error('Unexpected direct email send'); } },
  '@/src/repositories/settings.repository': { fetchBusinessSettings: async () => ({}) },
  '@/src/services/settings.service': { ...serviceStubs['@/src/services/settings.service'],
    getNotificationSettings: async () => ({ order_created: { discord: true } }),
  },
  '@/src/modules/notifications/n8n.handler': { handleOrderCreatedN8n() { throw new Error('Fixture synchronous handler failure'); } },
  '@/src/modules/notifications/email.handler': { handleOrderCreatedEmail: async () => { emailEvents++; }, handleOrderStatusUpdatedEmail: async () => {} },
  '@/src/modules/marketing/automation.handler': { handleOrderCreatedAutomation: async () => {} },
};
delete linkageStubs['@/src/lib/event-bus'];
const globals = { globalThis: sharedGlobals, fetch: async (url, options) => {
  assert.equal(url, 'https://discord.com/api/v10/channels/fixture-channel/messages');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers.Authorization, 'Bot offline-only-fixture-token');
  assert.ok(options.signal instanceof AbortSignal);
  discordRequests.push(JSON.parse(options.body));
  if (discordMode === 'network') throw new Error('Fixture provider network failure');
  return new Response('', { status: discordMode === 'reject' ? 429 : 200 });
} };
const linkedService = load('src/services/order.service.ts', linkageStubs, linkageEnv, linkageCache, globals);
const registry = load('src/lib/event-registry.ts', linkageStubs, linkageEnv, linkageCache, globals);
registry.registerAllEventHandlers();
registry.registerAllEventHandlers(); // must not duplicate merchant notifications
const attr = load('src/lib/attribution.ts');
const mbtiCookie = attr.serializeKwAttrCookie({ mbti: 'ESTJ-A', src: 'fixture-first-touch', cmp: 'fixture-campaign', from: 'mbti' });
const analytics = load('lib/shop-analytics.ts', {}, {}, new Map(), {
  window: { localStorage: { getItem: () => JSON.stringify({ mbti: 'INFP-T', utm_source: 'old', utm_medium: 'must-not-mix' }) } },
  document: { cookie: `kw_attr=${mbtiCookie}` },
});
const attribution = analytics.readShopAttribution();
assert.equal(attribution.mbti, 'ESTJ-A');
assert.equal(attribution.utm_source, 'fixture-first-touch');
assert.equal(attribution.utm_medium, null);
// Offline analytics fixture: no requests to Meta, Google, or the order API.
const testProductId = 'fdf76c2c-121e-4069-bdf0-5662c214c622';
const testCartId = testProductId + '-00000000-0000-4000-8000-000000000000';
const analyticsQueue = [];
const analyticsSession = new Map();
const analyticsImages = [];
const analyticsWindow = {
  __KW_GA_ENABLED: true,
  __SHOP_INITIAL_SEARCH__: '?utm_source=facebook&utm_medium=social&utm_campaign=meta_shop_test',
  location: new URL('https://shop.kiwimu.com/product/' + testProductId),
  gtag: (...args) => analyticsQueue.push(args),
  localStorage: { getItem: () => null },
  sessionStorage: {
    getItem: key => analyticsSession.get(key) ?? null,
    setItem: (key, value) => analyticsSession.set(key, value),
  },
};
const analyticsDocument = { cookie: '', createElement: () => ({}), head: { appendChild() {} } };
const trackingGlobals = {
  window: analyticsWindow,
  document: analyticsDocument,
  Image: class { set src(url) { analyticsImages.push(url); } },
};
const trackingCache = new Map();
const tracker = load('lib/shop-analytics.ts', {}, {}, trackingCache, trackingGlobals);
const pixel = load('lib/meta-pixel.ts', {}, {}, trackingCache, trackingGlobals);
const lineTag = load('lib/line-tag.ts', {}, {}, trackingCache, trackingGlobals);
const catalog = load('lib/catalog-item-id.ts');
assert.equal(catalog.catalogItemId(testProductId, '鐵盒'), testProductId + '-tin');
assert.equal(catalog.catalogItemId(testProductId, '九吋'), testProductId + '-9inch');
assert.equal(catalog.catalogItemId(testProductId, '單個'), testProductId + '-single');
assert.equal(catalog.catalogItemId(testProductId, undefined), testProductId);
assert.equal(catalog.catalogItemId(testProductId, '   '), testProductId);
const testItem = (id, item_variant, price, quantity = 1) => ({
  item_id: id, item_variant, price, quantity, item_name: 'fixture',
});
assert.equal(tracker.trackShopEvent('view_item', { currency: 'TWD', value: 170,
  items: [testItem(testProductId, '200ml', 170), testItem(testProductId, '鐵盒', 450)] }), true);
pixel.trackMetaPageView();
lineTag.trackLinePageView();
tracker.trackShopEvent('add_to_cart', { currency: 'TWD', value: 340,
  items: [testItem(testCartId, '200ml', 170, 2)] });
analyticsWindow.__SHOP_INITIAL_SEARCH__ = '';
analyticsWindow.location = new URL('https://shop.kiwimu.com/checkout');
tracker.trackShopEvent('begin_checkout', { currency: 'TWD', value: 340,
  items: [testItem(testCartId, '200ml', 170, 2)] });
tracker.trackShopEvent('purchase', { currency: 'TWD', value: 340, transaction_id: 'offline-fixture',
  items: [testItem(testCartId, '200ml', 170, 2)] });
const metaEvents = analyticsWindow.fbq.queue.filter(event => event[0] === 'track');
assert.equal(JSON.stringify(metaEvents.map(event => event[1])), JSON.stringify([
  'PageView', 'ViewContent', 'AddToCart', 'PageView', 'InitiateCheckout', 'Purchase',
]));
const lineInit = analyticsWindow._ltq.filter(event => event[0] === 'init');
assert.equal(lineInit.length, 1);
assert.equal(lineInit[0][1].tagId, lineTag.LINE_TAG_ID);
const lineSent = analyticsWindow._ltq.filter(event => event[0] === 'send');
assert.equal(JSON.stringify(lineSent.map(event => event[1] === 'cv' ? `cv:${event[2].type}` : event[1])), JSON.stringify([
  'pv', 'cv:ViewContent', 'cv:AddToCart', 'pv', 'cv:InitiateCheckout', 'cv:Purchase',
]));
for (const [_, name, data] of metaEvents.filter(event => event[1] !== 'PageView')) {
  assert.equal(data.currency, 'TWD');
  assert.equal(data.content_type, 'product');
  assert.equal(data.content_ids[0], testProductId + '-200ml');
  assert.equal(data.value, name === 'ViewContent' ? 170 : 340);
}
assert.equal(metaEvents[1][2].content_ids[1], testProductId + '-tin');
assert.equal(metaEvents[1][2].contents[1].item_price, 450);
assert.equal(analyticsQueue.length, 4);
for (const [_, name, data] of analyticsQueue) {
  assert.equal(data.utm_source, 'facebook');
  assert.equal(data.utm_medium, 'social');
  assert.equal(data.utm_campaign, 'meta_shop_test');
  assert.equal(data.items[0].item_id, testProductId + '-200ml');
  assert.equal(data.value, name === 'view_item' ? 170 : 340);
}
analyticsWindow.location = new URL('https://shop.kiwimu.com/order/success?orderId=offline-fixture&t=offline-secret');
tracker.trackShopEvent('purchase', { currency: 'TWD', value: 340,
  items: [testItem(testCartId, '200ml', 170, 2)] });
const purchaseImage = new URL(analyticsImages[0]);
assert.equal(purchaseImage.searchParams.get('cd[content_ids]'), JSON.stringify([testProductId + '-200ml']));
assert.equal(purchaseImage.searchParams.get('dl'), 'https://shop.kiwimu.com/order/success');
assert.ok(!purchaseImage.href.includes('offline-secret'));
// LINE Tag must NOT fire on sensitive /order/success URL with secrets
assert.equal(analyticsWindow._ltq.filter(event => event[0] === 'send').length, 6);
analyticsDocument.cookie = 'kw_internal=1';
analyticsWindow.location = new URL('https://shop.kiwimu.com/checkout');
tracker.trackShopEvent('add_to_cart', { currency: 'TWD', value: 170,
  items: [testItem(testCartId, '200ml', 170)] });
assert.equal(analyticsWindow.fbq.queue.filter(event => event[0] === 'track').length, 6);
assert.equal(analyticsWindow._ltq.filter(event => event[0] === 'send').length, 6);

const linkedRoute = load('app/api/order/route.ts', {
  ...linkageStubs,
  '@/src/services/order.service': linkedService,
  '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'fixture-owner' } } }) } }) },
  '@/src/repositories/marketing.repository': { setConsent: async () => {} },
}, linkageEnv, new Map(), globals);
let closeResponse;
const pendingTasks = [], taskErrors = [];
const afterContext = new AfterContext({ waitUntil: task => pendingTasks.push(task), onClose: fn => { closeResponse = fn; }, onTaskError: error => taskErrors.push(error) });
// Next 16 的 after() 除了 workStore 還要求 workUnitStore（請求階段），否則當成「不在請求範圍」而丟錯。
const requestStore = { type: 'request', phase: 'action' };
response = await workAsyncStorage.run({ afterContext }, () => workUnitAsyncStorage.run(requestStore, () => linkedRoute.POST(request('/api/order', 'POST', {
  ...orderInput, mbti_type: attribution.mbti, source_from: attribution.from, utm_source: attribution.utm_source,
}))));
assert.equal(response.status, 200);
assert.equal(persisted.mbti_type, 'ESTJ-A');
assert.equal(persisted.from_mbti_test, true);
assert.equal(discordRequests.length, 0); // runs after the HTTP response closes
assert.equal(pendingTasks.length, 1); // actual Next waitUntil promise is registered
closeResponse();
await Promise.all(pendingTasks);
assert.equal(taskErrors.length, 0);
assert.equal(discordRequests.length, 1);
assert.equal(emailEvents, 1); // synchronous failure in another handler is isolated
assert.equal(memberEvents[0][1].p_metadata.mbti_type, 'ESTJ-A');
assert.equal(memberEvents[0][1].p_user_id, 'fixture-owner');
assert.deepEqual(discordRequests[0].allowed_mentions, { parse: [] });
assert.equal(discordRequests[0].embeds[0].fields.find(field => field.name.includes('MBTI')).value, 'ESTJ-A');
const notifications = load('lib/notifications.ts', linkageStubs, linkageEnv, linkageCache, globals);
const baseNotice = { orderId: 'ORD-FIXTURE', customerName: '@everyone fixture', phone: 'fixture', totalPrice: 99,
  pickupTime: '2099-01-02 12:00', items: [{ name: 'fixture', quantity: 1, price: 99 }], orderSource: 'mbti' };
const types = ['I','E'].flatMap(a => ['N','S'].flatMap(b => ['T','F'].flatMap(c => ['J','P'].map(d => a+b+c+d))));
for (const type of types) for (const variant of ['A','T']) {
  const mbtiType = `${type}-${variant}`;
  assert.equal(attr.sanitizeOrderAttribution({ mbti_type: mbtiType }).mbti_type, mbtiType);
  assert.equal(await notifications.notifyNewOrder({ ...baseNotice, mbtiType }), true);
  assert.equal(discordRequests.at(-1).embeds[0].fields.find(field => field.name.includes('MBTI')).value, mbtiType);
}
for (const mbtiType of ['UNKNOWN', '<img>', 'ESTJ-A@everyone', '', null]) {
  assert.equal(await notifications.notifyNewOrder({ ...baseNotice, mbtiType }), true);
  assert.equal(discordRequests.at(-1).embeds[0].fields.some(field => field.name.includes('MBTI')), false);
}
await notifications.notifyNewOrder({ ...baseNotice, customerName: 'x'.repeat(5000), deliveryMethod: 'delivery',
  deliveryNotes: 'x'.repeat(5000), items: Array(200).fill({ name: 'x'.repeat(100), quantity: 1 }), mbtiType: 'ESTJ-A' });
assert.ok(discordRequests.at(-1).embeds[0].fields.every(field => field.value.length <= 1024));
for (const mode of ['reject', 'network']) {
  discordMode = mode;
  // Outside a Next request the fallback awaits notification work; failed delivery still leaves the order successful.
  const beforeSend = discordRequests.length;
  assert.equal((await linkedService.createOrder(orderInput, null)).finalPrice, 89);
  assert.equal(discordRequests.length, beforeSend + 1);
}
// 訪客訂單也各留一筆 order_placed：user_id 為 null，metadata 不含個資。
assert.equal(memberEvents.length, 3);
for (const [, event] of memberEvents.slice(1)) {
  assert.equal(event.p_user_id, null);
  assert.equal(event.p_event_type, 'order_placed');
  assert.equal(event.p_site, 'shop');
  assert.ok(event.p_metadata.order_id);
  assert.deepEqual(Object.keys(event.p_metadata).sort(), ['from_mbti_test', 'item_count', 'mbti_type', 'order_id', 'total_price']);
}
// 足跡寫入失敗：訂單照樣成功，且一定留下 log。
{
  const logs = [], originalError = quiet.error; // 被測模組用的是 quiet，不是全域 console
  quiet.error = (...args) => logs.push(args);
  discordMode = 'ok'; memberEventError = { message: 'fixture rpc failure' };
  try { assert.equal((await linkedService.createOrder(orderInput, null)).finalPrice, 89); }
  finally { quiet.error = originalError; memberEventError = null; }
  assert.ok(logs.some(([first]) => String(first).includes('order_placed insert failed')));
}
const noDiscord = load('lib/notifications.ts', linkageStubs, {}, new Map(), { fetch() { throw new Error('Must not send without configuration'); } });
assert.equal(noDiscord.isDiscordConfigured(), false);
assert.equal(await noDiscord.sendDiscordNotify('fixture'), false);
const disabledDiscord = load('lib/notifications.ts', {
  ...linkageStubs,
  '@/src/services/settings.service': { getNotificationSettings: async () => ({ order_created: { discord: false } }) },
}, linkageEnv, new Map(), { fetch() { throw new Error('Disabled notification must not send'); } });
assert.equal(await disabledDiscord.notifyNewOrder(baseNotice), false);
let webhookSends = 0;
const webhookDiscord = load('lib/notifications.ts', linkageStubs, { DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/fixture/token' }, new Map(), {
  fetch: async (url, options) => {
    assert.equal(url, 'https://discord.com/api/webhooks/fixture/token');
    assert.equal(options.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(options.body).allowed_mentions, { parse: [] });
    webhookSends++; return new Response(null, { status: 204 });
  },
});
assert.equal(await webhookDiscord.notifyNewOrder({ ...baseNotice, mbtiType: 'ESTJ-A' }), true);
assert.equal(webhookSends, 1);
console.log('PASS: real Next after()/waitUntil lifecycle; shared MBTI cookie -> order -> Discord/member event; 32 A/T types; no duplicate registry; handler isolation; provider rejection/network failure; all writes/provider calls are in-memory fixtures.');

// Verify every local admin write entry has a Request-aware auth or delegates to one.
function routes(dir) { return readdirSync(dir, { withFileTypes: true }).flatMap(x => x.isDirectory() ? routes(resolve(dir, x.name)) : x.name === 'route.ts' ? [resolve(dir, x.name)] : []); }
for (const file of routes(resolve(root, 'app/api/admin'))) {
  const source = readFileSync(file, 'utf8');
  if (!/export async function (POST|PUT|PATCH|DELETE)/.test(source)) continue;
  assert.ok(/ensureAdmin\((req|request)\)|isSameOriginMutation\(request\)|patchOrderRoute\(request/.test(source), file);
}
const config = readFileSync(resolve(root, 'lib/supabase.ts'), 'utf8');
assert.ok(config.includes('detectSessionInUrl: false'));
assert.ok(config.includes("flowType: 'pkce'"));
console.log('PASS: CSV, marketing escaping/context/gates, same-origin+RSC, order-bound payment authorization, amount/status controls, session verification and concurrent promo rollback. All dependencies mocked; no live writes.');

{
  let allowed = false;
  const queries = [];
  const { GET } = load('app/api/admin/journey/route.ts', {
    'next/server': next,
    '../_utils/ensureAdmin': { ensureAdmin: async () => allowed },
    '@/lib/supabase-admin': { createAdminClient: () => ({
      rpc: async (fn, args) => {
        queries.push([fn, args.p_days]);
        if (args.p_days === 0) throw new Error('private DB failure');
        return { data: { shop: 3 } };
      },
    }) },
  });
  const get = range => GET(request('/api/admin/journey?range=' + range, 'GET'));
  assert.equal((await get('7d')).status, 401);
  allowed = true;
  assert.equal((await get('365d')).status, 400);
  assert.equal(queries.length, 0);
  assert.deepEqual(await (await get('7d')).json(), { shop: 3 });
  assert.deepEqual(queries, [['admin_journey_counts', 7]]);
  assert.deepEqual(await (await get('all')).json(), { error: 'unavailable' });
  console.log('PASS: admin-only journey counts, range validation, safe DB errors.');
}

// Exercise checkout's own async auth callbacks without making a real login.
{
  const source = readFileSync(resolve(root, 'app/checkout/page.tsx'), 'utf8');
  const auth = source.slice(source.indexOf('  const authRevision ='), source.indexOf('  const handleCheckoutLogin'));
  const listener = source.slice(source.indexOf('    const { data: { subscription } } = supabase.auth.onAuthStateChange'), source.indexOf('    // 3. Initialize LINE LIFF'));
  // react-hook-form's own form state, so edited flags behave as they do on the page.
  const form = createFormControl({ defaultValues: { delivery_method: 'pickup' } });
  const inputs = {};
  for (const name of ['customer_name', 'phone', 'email']) {
    inputs[name] = { name, type: 'text', value: '' };
    form.register(name).ref(inputs[name]);
  }
  const type = (name, value) => {
    inputs[name].value = value;
    return form.register(name).onChange({ type: 'change', target: inputs[name] });
  };
  const field = name => form.getValues(name);
  let current = { id: 'a', email: 'a@example.invalid' };
  let callback;
  let pending;
  const events = [];
  const context = {
    useRef: current => ({ current }), useCallback: fn => fn,
    setAuthStatus() {}, setAuthMessage() {}, setLoggedInUser() {},
    getFieldState: form.getFieldState, setValue: form.setValue, resetField: form.resetField,
    trackShopEvent: name => events.push(name),
    getServerSessionUser: async () => current,
    getResolvedUser: async () => null,
    fetch: () => new Promise(resolve => { pending = data => resolve({ ok: true, json: async () => data }); }),
    supabase: { auth: { onAuthStateChange: handler => { callback = handler; return { data: {} }; } } },
  };
  const script = ts.transpileModule(auth + listener + '\nresolveCheckoutSession;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const sync = vm.runInNewContext(script, context);
  const first = sync();
  await new Promise(resolve => setImmediate(resolve));
  callback('SIGNED_OUT', null);
  pending({ id: 'a', full_name: 'stale' });
  await first;
  assert.equal(field('customer_name'), '');
  await type('phone', 'guest phone');
  current = { id: 'b', email: 'b@example.invalid' };
  const second = sync();
  await new Promise(resolve => setImmediate(resolve));
  pending({ id: 'b', full_name: 'second', phone: 'profile' });
  await second;
  assert.equal(field('customer_name'), 'second');
  assert.equal(field('phone'), 'guest phone', 'A guest edit survives the next login');
  callback('SIGNED_OUT', null);
  assert.equal(field('phone'), '', 'Sign-out clears the previous contact');
  const again = sync();
  await new Promise(resolve => setImmediate(resolve));
  pending({ id: 'b', full_name: 'second', phone: 'profile' });
  await again;
  assert.equal(field('phone'), 'profile', 'After sign-out the next login can fill an edited field');
  const repeat = sync();
  await new Promise(resolve => setImmediate(resolve));
  pending({ id: 'a', full_name: 'wrong account' });
  await repeat;
  assert.equal(field('customer_name'), '');
  assert.equal(events.length, 3);
  console.log('PASS: checkout logout, stale profile, manual edits, duplicate callbacks, account mismatch.');
}

// 兩站店務使用同一個後台。以真正的 API、資料存取與通知程式搭配記憶體訂單測試。
{
  const order = (site, id, extra = {}) => ({
    checkout_site: site, order_id: id, updated_at: null, status: 'pending', delivery_method: 'pickup',
    email: 'guest@example.invalid', pickup_time: '2027-01-01 13:00', customer_name: '測試',
    total_price: 375, final_price: 375, items: [], ...extra,
  });
  const rows = [
    order('shop', 'S'), order('map', 'M', { pickup_time: '2027-01-01T14:00' }),
    order('map', 'cancel', { status: 'cancelled' }), order('shop', 'done', { status: 'completed' }),
    order('map', 'missing', { email: null }), order('shop', 'delivery', { delivery_method: 'delivery' }),
    order('map', 'wrongday', { pickup_time: '2026-12-31' }), order('other', 'hidden'),
    order('map', 'invalid', { email: 'a@example.invalid,b@example.invalid' }),
  ];
  let admin = false, settings = {}, syncs = 0;
  const sent = [], discord = [], writes = [], logs = new Map();
  let rejectShop = true, settingsUnavailable = false;
  const db = { rpc: async () => ({ data: [{ available: true }], error: null }), from(table) {
    if (table === 'notification_logs') {
      const criteria = {};
      let changes;
      return {
        insert(row) {
          if (logs.has(row.id)) return { error: { code: '23505' } };
          logs.set(row.id, row);
          return {};
        },
        eq(key, value) { criteria[key] = value; return this; },
        select() { return this; },
        update(data) { changes = data; return this; },
        single() {
          const row = logs.get(criteria.id);
          if (!row || !Object.keys(criteria).every(k => row[k] === criteria[k])) return { data: null };
          return { data: { ...Object.assign(row, changes) } };
        },
        maybeSingle() { return this.single(); },
      };
    }
    assert.equal(table, 'orders');
    let matches = rows, update;
    const filters = {};
    return {
      select() { return this; }, order() { return this; },
      range(start, end) { matches = matches.slice(start, end + 1); return this; },
      in(key, values) { matches = matches.filter(r => values.includes(r[key])); return this; },
      is(key, value) { return this.eq(key, value); },
      eq(key, value) { filters[key] = value; matches = matches.filter(r => r[key] === value); return this; },
      gte(key, value) { matches = matches.filter(r => Date.parse(r[key]) >= Date.parse(value)); return this; },
      lte(key, value) { matches = matches.filter(r => Date.parse(r[key]) <= Date.parse(value)); return this; },
      like(key, value) { matches = matches.filter(r => r[key].startsWith(value.slice(0, -1))); return this; },
      update(payload) { update = payload; return this; },
      maybeSingle() {
        assert.ok(matches.length <= 1);
        if (update) {
          matches = matches.filter(r => Object.keys(filters).every(k => r[k] === filters[k]));
          if (matches.length) writes.push(filters);
          matches.forEach(r => Object.assign(r, update));
        }
        return { data: matches[0] ? { ...matches[0] } : null };
      },
      then(resolve) { resolve({ data: matches }); },
    };
  }};
  const stubs = {
    'next/server': { NextResponse: Response },
    '@/app/api/admin/_utils/ensureAdmin': { ensureAdmin: async () => admin },
    '@/lib/supabase-admin': { createAdminClient: () => db }, '@/lib/supabase-server': {},
    '@/src/repositories/settings.repository': { fetchBusinessSettings: async () => {
      if (settingsUnavailable) throw new Error('offline');
      return { notification_settings: settings };
    } },
    '@/src/repositories/notification-log.repository': { insertNotificationLog: async () => {} },
    '@/lib/integrations/n8n': { syncOrderEventToN8n: async () => { syncs++; return true; } },
    resend: { Resend: class {
      emails = { send: async (payload, opts) => {
        sent.push({ payload, key: opts?.idempotencyKey });
        return rejectShop && opts?.idempotencyKey?.includes('/shop/') ? { error: { message: 'fixture' } } : { data: { id: 'ok' } };
      } };
    } },
  };
  const cache = new Map();
  const source = path => load(path, stubs, { CRON_SECRET: 'test', RESEND_API_KEY: 'test',
    RESEND_FROM_EMAIL: 'test@example.invalid', DISCORD_TOKEN: 'test' }, cache, {
    Date: class extends Date { static now() { return Date.parse('2026-12-30T16:01:00Z'); } },
    fetch: async (_, opts) => { discord.push(JSON.parse(opts.body).content); return { ok: true }; },
  });
  const list = source('app/api/admin/orders/route.ts');
  const detail = source('app/api/admin/orders/[orderId]/route.ts');
  const csv = source('app/api/admin/orders/export/route.ts');
  const cron = source('app/api/cron/pickup-reminder/route.ts');
  const query = search => ({ nextUrl: new URL('https://example.invalid/?' + search) });
  const ctx = orderId => ({ params: Promise.resolve({ orderId }) });
  const patch = (id, body) => detail.PATCH({ json: async () => body }, ctx(id));
  assert.equal((await list.GET(query(''))).status, 401);
  assert.equal((await csv.GET(query(''))).status, 401);
  assert.equal((await patch('M', {status:'paid'})).status, 401);
  admin = true;
  assert.equal((await list.GET(query('site=other'))).status, 400);
  assert.equal((await (await list.GET(query(''))).json()).data.length, rows.length - 1);
  const page = await (await list.GET(query('limit=1&offset=1'))).json();
  assert.equal(page.hasMore, true);
  assert.equal(page.data[0].order_id, 'M');
  const map = await (await list.GET(query('site=map&status=pending'))).json();
  assert.deepEqual(map.data.map(r => r.order_id), ['M','missing','wrongday','invalid']);
  assert.equal((await detail.GET({}, ctx('hidden'))).status, 404);
  assert.equal((await patch('hidden', {status:'paid'})).status, 404);
  assert.equal((await patch('M', {checkout_site:'shop'})).status, 400);
  const result = await (await patch('M', {status:'ready'})).json();
  assert.equal(result.data.final_price, 375);
  assert.equal(result.data.status, 'ready');
  assert.equal(result.data.checkout_site, 'map');
  assert.deepEqual(writes, [{order_id:'M', checkout_site:'map', status:'pending', updated_at:null}]);
  assert.equal((await patch('M', {expected_updated_at:null, status:'cancelled'})).status, 409);
  // 店員畫面停在付款前，客人這時完成 LINE Pay：舊畫面不能再取消已付款訂單。
  {
    const paid = { checkout_site: 'shop', order_id: 'PAY', updated_at: null, status: 'pending', final_price: 375,
      total_price: 375, items: [], linepay_transaction_id: 'tx', pickup_time: '2026-12-01 14:00', customer_name: '測試' };
    rows.push(paid);
    const paidRow = { select: () => paidRow, eq: () => paidRow,
      single: async () => ({ data: paid, error: null }), maybeSingle: async () => ({ data: paid, error: null }) };
    const confirmRoute = load('app/api/payment/linepay/confirm/route.ts', {
      'next/server': next,
      '@/lib/supabase-admin': { createAdminClient: () => ({ from: () => ({
        ...paidRow,
        update: data => { Object.assign(paid, data); return paidRow; },
      }) }) },
      '@/src/lib/site-url': { getPublicSiteUrl: () => 'https://shop.kiwimu.com' },
      '@/lib/linepay': { getLinePayClient: () => ({ confirmPayment: async () => (
        { returnCode: '0000', info: { transactionId: 'tx', orderId: 'PAY' } }) }) },
      '@/src/services/order-status-side-effects.service': { runOrderStatusSideEffects: async () => {} },
      '@/lib/notifications': { sendDiscordNotify: async () => true },
    }, env);
    await confirmRoute.GET(request('/api/payment/linepay/confirm?orderId=PAY&transactionId=tx', 'GET'));
    assert.equal(paid.status, 'paid');
    assert.equal((await patch('PAY', { expected_updated_at: null, status: 'cancelled' })).status, 409);
    assert.equal(paid.status, 'paid');
    rows.splice(rows.indexOf(paid), 1);
    console.log('PASS LINE Pay payment invalidates an open admin page.');
  }
  // LINE Pay 已扣款但訂單沒更新成已付款：要發 Discord 對帳警示，帶訂單與交易編號。
  {
    const pending = { checkout_site: 'shop', order_id: 'PAYFAIL', status: 'pending', linepay_transaction_id: 'tx2',
      final_price: 99, total_price: 99, items: [], pickup_time: '2026-12-26 14:00', customer_name: '測試' };
    const row = { select: () => row, eq: () => row,
      single: async () => ({ data: pending, error: null }), maybeSingle: async () => ({ data: null, error: { message: 'db down' } }) };
    const alerts = [];
    const failRoute = load('app/api/payment/linepay/confirm/route.ts', {
      'next/server': next,
      '@/lib/supabase-admin': { createAdminClient: () => ({ from: () => ({ ...row, update: () => row }) }) },
      '@/src/lib/site-url': { getPublicSiteUrl: () => 'https://shop.kiwimu.com' },
      '@/lib/linepay': { getLinePayClient: () => ({ confirmPayment: async () => (
        { returnCode: '0000', info: { transactionId: 'tx2', orderId: 'PAYFAIL' } }) }) },
      '@/src/services/order-status-side-effects.service': { runOrderStatusSideEffects: async () => { throw new Error('must not run'); } },
      '@/lib/notifications': { sendDiscordNotify: async message => { alerts.push(message); return true; } },
    }, env);
    const res = await failRoute.GET(request('/api/payment/linepay/confirm?orderId=PAYFAIL&transactionId=tx2', 'GET'));
    assert.match(res.headers.get('location') || '', /order_update_failed/);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /PAYFAIL/);
    assert.match(alerts[0], /tx2/);
    console.log('PASS LINE Pay charged-but-not-recorded sends a reconciliation alert.');
  }
  // 地圖未改過的 13:00 是系統預填，不能寫成約定時間。
  {
    const scope = source('src/lib/order-scope.ts');
    assert.equal(scope.pickupTimeLabel('map', '2026-12-20 13:00'), '2026-12-20（時間待確認）');
    assert.equal(scope.pickupTimeLabel('map', '2026-12-20 11:00'), '2026-12-20 11:00');
    assert.equal(scope.pickupTimeLabel('map', '2026-12-20 13:00-14:00'), '2026-12-20 13:00-14:00');
    assert.equal(scope.pickupTimeLabel('shop', '2026-12-20 13:00'), '2026-12-20 13:00');
    const notify = source('lib/notifications.ts');
    const before = [sent.length, discord.length];
    const base = { checkoutSite: 'map', orderId: 'T', pickupTime: '2026-12-20 13:00' };
    await notify.sendPickupReminderEmail({ ...base, to: 'guest@example.invalid' });
    await notify.sendPickupReminderDiscord({ ...base, customerName: '測試', items: [] });
    const reminder = sent.at(-1).payload.html;
    assert.match(reminder, /<strong>2026-12-20（時間以 LINE 與門市約定為準）<\/strong>/);
    assert.match(reminder, /本原街一段97巷168號/);
    assert.match(reminder, /06-247-5468/);
    // 門市營業時間會寫 13:00–18:00，除此之外不能出現 13:00。
    assert.doesNotMatch(reminder.replace('週二至五 13:00–18:00', ''), /13:00/);
    assert.doesNotMatch(discord.at(-1), /13:00/);
    assert.match(discord.at(-1), /試算表/);
    sent.length = before[0]; discord.length = before[1];
    console.log('PASS Map placeholder pickup time is never presented as an appointment.');
  }
  for (const bad of [{items:[]}, {items:[null]}, {discount_amount:-2}, {pickup_time:'2027-02-29 15:00'},
    {pickup_time:'2027-01-01 15:00-12:00'}, {pickup_time:'2027-01-01 25:00'}]) {
    assert.equal((await patch('M', bad)).status, 400);
  }
  assert.equal(writes.length, 1);
  const race = await Promise.all(['first','second'].map(admin_notes =>
    patch('wrongday', {expected_updated_at:null, admin_notes})));
  assert.deepEqual(race.map(res => res.status).sort(), [200,409]);
  assert.equal(syncs, 0);
  assert.match(discord.at(-1), /map\.kiwimu\.com/);
  // 宅配單以「日期＋上午／下午」儲存，後台要能原樣改存；自取單不接受。
  {
    const ship = order('shop', 'ship', { delivery_method: 'delivery', pickup_time: '2027-02-09 上午' });
    rows.push(ship);
    for (const pickup_time of ['2027-02-10 下午', '2027-02-11 上午']) {
      assert.equal((await patch('ship', { pickup_time })).status, 200);
      assert.equal(ship.pickup_time, pickup_time);
    }
    for (const pickup_time of ['2027-02-31 上午', '2027-02-10 晚上', '下午', '2027-02-10 上午 下午']) {
      assert.equal((await patch('ship', { pickup_time })).status, 400);
    }
    assert.equal((await patch('S', { pickup_time: '2027-02-10 上午' })).status, 400);
    assert.equal(ship.pickup_time, '2027-02-11 上午');
    // 匯出要帶配送地址與客人備註；備註是客人輸入，仍須防試算表公式。
    Object.assign(ship, { delivery_address: '台南市測試路 1 號', delivery_notes: '=1+1' });
    const exported = await (await csv.GET(query('site=shop&status=pending'))).text();
    const line = exported.split('\n').find(row => row.includes('ship'));
    assert.match(line, /台南市測試路 1 號/);
    assert.doesNotMatch(line, /,"?=1\+1/);
    rows.splice(rows.indexOf(ship), 1);
    console.log('PASS admin delivery time keeps the 上午／下午 slot.');
  }
  const text = await (await csv.GET(query('site=map&status=ready'))).text();
  assert.match(text, /checkout_site/);
  assert.equal(text.split('\n').length, 2);
  assert.match(text, /M,|"M",/);
  // CSV 日期範圍須依台灣時區（+08:00）切日，避免凌晨 00:00–07:59 訂單被 UTC 切錯天。
  {
    const earlyTaipei = { checkout_site: 'shop', order_id: 'TW_AM', created_at: '2026-12-17T16:30:00Z',
      customer_name: '凌晨客', phone: '0900000001', pickup_time: '2026-12-20 14:00', status: 'paid', items: [], final_price: 100, total_price: 100 };
    const nextDayTaipei = { checkout_site: 'shop', order_id: 'TW_NEXT', created_at: '2026-12-18T16:30:00Z',
      customer_name: '隔日客', phone: '0900000002', pickup_time: '2026-12-20 14:00', status: 'paid', items: [], final_price: 100, total_price: 100 };
    rows.push(earlyTaipei, nextDayTaipei);
    const rangeCsv = await (await csv.GET(query('site=shop&date_from=2026-12-18&date_to=2026-12-18'))).text();
    rows.splice(rows.indexOf(earlyTaipei), 2);
    assert.match(rangeCsv, /TW_AM/);
    assert.doesNotMatch(rangeCsv, /TW_NEXT/);
  }
  assert.equal((await cron.GET(new Request('https://example.invalid'))).status, 401);
  const run = async () => (await cron.GET(new Request('https://example.invalid', {headers:{authorization:'Bearer test'}}))).json();
  sent.length = discord.length = 0;
  settings = { pickup_reminder: { discord: false } };
  assert.equal((await run()).results.emailSkipped, 5);
  assert.equal(sent.length + discord.length, 0);
  settings = { pickup_reminder: { discord: true, email: true } };
  settingsUnavailable = true;
  assert.equal((await run()).success, false);
  assert.equal(sent.length + discord.length, 0);
  settingsUnavailable = false;
  const report = await run();
  assert.equal(report.date, '2027-01-01');
  assert.equal(report.success, false);
  assert.deepEqual(report.results, { total:5, emailSent:1, emailFailed:1, emailSkipped:3,
    discordSent:5, discordFailed:0, discordSkipped:0, pending:0 });
  assert.deepEqual(sent.map(x => x.key), ['pickup/shop/S/2027-01-01', 'pickup/map/M/2027-01-01']);
  assert.match(sent[1].payload.html, /2027-01-01 14:00/);
  assert.equal(discord.filter(x => x.includes('map.kiwimu.com')).length, 3);
  rejectShop = false;
  const retry = await run();
  assert.equal(retry.success, true);
  assert.equal(retry.results.emailSent, 1);
  assert.equal(sent.length, 3);
  assert.equal(sent[0].key, sent[2].key);
  assert.equal(discord.length, 5);
  assert.equal((await run()).results.emailSent, 0);
  assert.equal(discord.length, 5);
  logs.clear();
  sent.length = discord.length = 0;
  await Promise.all([run(), run()]);
  assert.equal(discord.length, 5);
  assert.equal(sent.length, 2);
  assert.equal(logs.size, 7);
  const unfinished = [...logs.values()].find(r => r.email_state === 'sent');
  unfinished.email_state = 'pending';
  assert.equal((await run()).results.pending, 1);
  assert.equal(sent.length, 2);
  console.log('PASS stale and concurrent edits, validation, concurrent reminders, partial retries, uncertain delivery');
  for (let i = 0; i < 1001; i++) rows.push(order('map', 'bulk-' + i, { status: 'completed' }));
  const bulk = await (await csv.GET(query('site=map&status=completed'))).text();
  assert.equal(bulk.split('\n').length, 1002);
  assert.match(bulk, /bulk-1000/);
  console.log('PASS Map + Shop: admin scope, source filter, CSV, status, Taipei rollover, pickup reminder settings, retries and channel isolation.');
}

{
  const checkout = readFileSync(resolve(root, 'app/checkout/page.tsx'), 'utf8');
  const link = checkout.match(/const lineUrl = `(https:\/\/line\.me\/R\/oaMessage\/[^`]+)`/);
  assert.ok(link, 'checkout must open the official LINE conversation');
  const message = '【測試】蛋糕 & 茶 + 1\n備註 #1';
  const url = new URL(link[1].replace('${encodeURIComponent(msg)}', encodeURIComponent(message)));
  assert.equal(decodeURIComponent(url.pathname), '/R/oaMessage/@kiwimu/');
  assert.equal(decodeURIComponent(url.search.slice(1)), message);
}

// A drawer is temporary UI. Existing persisted carts still keep products and promos.
{
  const storage = new Map([['dessert-cart-storage', {
    version: 0, state: { items: [{ id: 'sample', price: 200, quantity: 2 }], isOpen: true, promoCode: 'TEST', discountAmount: 25 },
  }]]);
  const { persist } = nativeRequire('zustand/middleware');
  const { useCartStore } = load('store/cartStore.ts', {
    zustand: nativeRequire('zustand'),
    'zustand/middleware': { persist: (fn, options) => persist(fn, {
      ...options, storage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) },
    }) },
  });
  assert.equal(useCartStore.getState().isOpen, false);
  assert.equal(useCartStore.getState().getFinalPrice(), 375);
  useCartStore.getState().openCart();
  assert.equal(useCartStore.getState().isOpen, true);
  assert.equal('isOpen' in storage.get('dessert-cart-storage').state, false);
  assert.equal(storage.get('dessert-cart-storage').state.items.length, 1);
  console.log('PASS cart contents and discounts survive without restoring an open drawer');
}
{
  const { buildGaBootstrapScript } = load('lib/ga-hosts.ts');
  for (const [path, medium, expected] of [['/', 'qr', 1], ['/', 'social', 0], ['/checkout', 'qr', 0]]) {
    const window = { location: new URL('https://shop.kiwimu.com' + path + '?utm_source=takeout_bag&utm_medium=' + medium) };
    vm.runInNewContext(buildGaBootstrapScript(true), { window, URL, URLSearchParams, document: { cookie: '' } });
    assert.equal(window.dataLayer.filter(c => c[1] === 'entrance_scan').length, expected);
  }
  console.log('PASS takeout QR attribution excludes other media and checkout');
}

// 日期查詢：公休與額滿要在選日期時就擋下，且不對外透露當天訂單數。
{
  const { DAY_BLOCK_MESSAGE } = load('src/lib/business-days.ts');
  let rules = { closed_days: [1], special_closures: ['2027-01-21'], special_openings: ['2027-02-08'] };
  let settingsError = null, count = 0, rangeError = null;
  const calls = [];
  const day = date => ({ date, current_count: count, capacity_limit: 5, available: count < 5, reason: `(${count}/5)` });
  const products = load('src/services/product.service.ts', {
    '@/src/services/settings.service': { getBusinessHours: async () => { if (settingsError) throw settingsError; return rules; } },
    '@/src/repositories/product.repository': {
      checkDailyCapacity: async date => { calls.push(date); return day(date); },
      validateReservationDate: async () => ({ valid: true, reason: '', days_diff: 5 }),
      findAvailableDates: async (from, to) => {
        if (rangeError) throw rangeError;
        const out = [];
        for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
          const { date, available, reason, current_count } = day(new Date(t).toISOString().slice(0, 10));
          out.push({ date, available, reason, type: available ? undefined : 'capacity', current_count, limit_count: 5 });
        }
        return out;
      },
    },
  });
  const plain = value => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(await products.getAvailableCapacity('2027-01-04')), { date: '2027-01-04', available: false, reason: DAY_BLOCK_MESSAGE.closed_weekday });
  assert.equal((await products.getAvailableCapacity('2027-01-21')).reason, DAY_BLOCK_MESSAGE.special_closure);
  assert.equal(calls.length, 0);
  assert.equal((await products.getAvailableCapacity('2027-02-08')).available, true);
  count = 5;
  const full = plain(await products.getAvailableCapacity('2027-01-05'));
  assert.deepEqual(full, { date: '2027-01-05', available: false, reason: '當日接單已滿，請選擇其他日期' });
  count = 0;
  for (rangeError of [null, new Error('fixture')]) {
    const range = plain(await products.getAvailableDateRange('2027-01-03', '2027-01-05'));
    assert.deepEqual(range.map(d => d.available), [true, false, true]);
    assert.doesNotMatch(JSON.stringify(range), /count|\/5/);
  }
  settingsError = new Error('fixture');
  assert.equal((await products.getAvailableCapacity('2027-01-04')).available, true);
  // 計數一定要用伺服器身分，訪客身分會被 RLS 擋成 0 筆。
  const repo = load('src/repositories/product.repository.ts', {
    '@/lib/supabase-server': { createClient: async () => { throw new Error('visitor client must not count orders'); } },
    '@/lib/supabase-admin': { createAdminClient: () => ({ rpc: async () => ({ data: [day('2027-01-05')], error: null }) }) },
  });
  assert.equal((await repo.checkDailyCapacity('2027-01-05', 'pickup')).available, true);
  console.log('PASS closed and full days are blocked at date lookup without exposing order counts.');
}
// 結帳頁：購物車有新商品時不能被上一筆訂單蓋掉；自取也能填備註。
{
  const page = readFileSync(resolve(root, 'app/checkout/page.tsx'), 'utf8');
  const start = page.indexOf('  const restorePendingOrder =');
  const script = ts.transpileModule(page.slice(start, page.indexOf('  const clearPendingOrder =', start)) + '\nrestorePendingOrder;', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const key = page.match(/PENDING_ORDER_STORAGE_KEY = '([^']+)'/)[1];
  const pending = JSON.stringify({ orderId: 'ORD-OLD', customerName: 'x', amount: 1, items: [{ name: 'a', quantity: 1, price: 1 }],
    linePayUrl: '', lineMessage: '', createdAt: new Date().toISOString() });
  for (const [cart, force, shown] of [[[], false, true], [[{ id: 'new' }], false, false], [[{ id: 'new' }], true, true]]) {
    const seen = {};
    const context = { useCallback: fn => fn, console: quiet, Date, JSON, PENDING_ORDER_STORAGE_KEY: key,
      useCartStore: { getState: () => ({ items: cart }) }, window: { localStorage: { getItem: () => pending, removeItem() {} } } };
    for (const name of page.match(/\bset[A-Z]\w+(?=\()/g)) context[name] = value => { seen[name] = value; };
    for (const name of page.match(/\bPENDING_[A-Z_]+/g)) if (!(name in context)) context[name] = 24 * 3600000;
    assert.equal(vm.runInNewContext(script, context)(force), shown);
    assert.equal(seen.setOrderSuccess === true, shown);
    if (!shown) assert.equal(seen.setPreviousOrderId, 'ORD-OLD');
  }
  assert.equal(page.match(/register\('delivery_notes'/g).length, 1);
  assert.ok(page.indexOf("register('delivery_notes'") > page.indexOf("register('delivery_address_detail'"));
  console.log('PASS a new cart is not hidden by the previous order.');
}

// 結帳填的收件人姓名、電話不能蓋掉會員已有的；會員自己在會員頁修改仍然有效。
{
  let user, row, readError, saved;
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: readError }) }) }),
      upsert: values => {
        saved = values;
        return { select: () => ({ single: async () => ({ data: values, error: null }) }) };
      },
    }),
  };
  const { PATCH } = load('app/api/user/profile/route.ts', {
    'next/server': next,
    '@/lib/supabase-server': { createClient: async () => client },
  });
  const patch = async (body, state = {}) => {
    ({ row = null, readError = null } = state);
    user = { id: 'm', email: 'm@example.invalid', user_metadata: state.meta ?? {} };
    saved = undefined;
    const response = await PATCH(request('/api/user/profile', 'PATCH', body));
    assert.equal(response.status, 200);
    return saved;
  };
  const order = { full_name: '收件人', phone: '0900', from_checkout: true };
  for (const state of [
    { row: { full_name: '本人' } }, { row: { nickname: '本人' } }, { row: { display_name: '本人' } },
    { row: { full_name: ' ' }, meta: { name: '本人' } },
  ]) {
    const values = await patch(order, state);
    assert.equal(Object.hasOwn(values, 'full_name'), false, 'Checkout keeps the member name');
    assert.equal(values.phone, '0900');
  }
  assert.equal((await patch(order, { row: { full_name: null } })).full_name, '收件人', 'Checkout fills a missing name');
  assert.equal(await patch({ full_name: '收件人', from_checkout: true }, { row: { full_name: '本人' } }), undefined);
  assert.equal(await patch(order, { readError: { message: 'offline' } }), undefined, 'Unknown current values are left alone');
  assert.equal(await patch(order, { row: { full_name: '本人', phone: '0911' } }), undefined, 'Checkout keeps the member phone');
  const noName = await patch(order, { row: { full_name: null, phone: '0911' } });
  assert.equal(noName.full_name, '收件人');
  assert.equal(Object.hasOwn(noName, 'phone'), false);
  assert.equal((await patch(order, { row: { full_name: '本人', phone: ' ' } })).phone, '0900', 'Checkout fills a blank phone');
  assert.equal((await patch({ full_name: '本人', phone: '0922' }, { row: { full_name: '本人', phone: '0911' } })).phone, '0922', 'Account page can change phone');
  assert.equal((await patch({ full_name: '新名字', phone: '1' }, { row: { full_name: '本人' } })).full_name, '新名字', 'Account page can rename');
  assert.match(readFileSync(resolve(root, 'app/checkout/page.tsx'), 'utf8'),
    /full_name: data\.customer_name,\s+phone: data\.phone,\s+from_checkout: true/);
  console.log('PASS: checkout keeps existing member names and phones, fills missing ones, account rename still works.');
}
