import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// 後台登入：真的執行 route 與 ensureAdmin，資料庫、Discord、cookie 都是記憶體替身。
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const nativeRequire = createRequire(import.meta.url);
const PASSWORD = 'fixture-only-long-password';

function world() {
  const tables = { admin_auth_attempts: [], admin_sessions: [] };
  const state = { env: { ADMIN_PASSWORD: PASSWORD, NODE_ENV: 'production' }, broken: false, offset: 0, alerts: [], pending: [], cookie: undefined, user: null };
  const now = () => Date.now() + state.offset;
  let seq = 0;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now()])); }
    static now() { return now(); }
  }
  const compare = (a, b) => (typeof a === 'string' && /^\d{4}-/.test(a) ? Date.parse(a) - Date.parse(b) : a < b ? -1 : a > b ? 1 : 0);
  function from(table) {
    const q = { op: 'select', filters: [] };
    const filter = test => (column, value) => { q.filters.push(row => test(compare(row[column], value))); return api; };
    const api = {
      select(_columns, options = {}) { q.options = options; return api; },
      insert(row) { q.op = 'insert'; q.row = row; return api; },
      delete() { q.op = 'delete'; return api; },
      eq: filter(c => c === 0), neq: filter(c => c !== 0), gt: filter(c => c > 0), gte: filter(c => c >= 0), lt: filter(c => c < 0),
      order(column, { ascending = true } = {}) { q.order = [column, ascending]; return api; },
      limit(n) { q.limit = n; return api; },
      single() { q.single = true; return api; },
      maybeSingle() { q.single = true; return api; },
      async run() {
        await new Promise(done => setImmediate(done));
        if (state.broken) return { data: null, count: null, error: { message: 'fixture outage' } };
        if (q.op === 'insert') {
          tables[table].push({ id: ++seq, attempted_at: new Clock().toISOString(), ...q.row });
          return { data: null, error: null };
        }
        const hit = tables[table].filter(row => q.filters.every(test => test(row)));
        if (q.op === 'delete') { tables[table] = tables[table].filter(row => !hit.includes(row)); return { data: null, error: null }; }
        if (q.order) hit.sort((a, b) => (compare(a[q.order[0]], b[q.order[0]]) || a.id - b.id) * (q.order[1] ? 1 : -1));
        const rows = hit.slice(0, q.limit ?? Infinity);
        if (q.single) return { data: rows[0] ?? null, error: rows[0] ? null : { message: 'no row' } };
        return { data: rows, count: q.options?.count ? hit.length : null, error: null };
      },
      then(ok, fail) { return api.run().then(ok, fail); },
    };
    return api;
  }
  const stubs = {
    'next/server': {
      after: work => state.pending.push(Promise.resolve().then(typeof work === 'function' ? work : () => work)),
      NextResponse: { json(body, options = {}) {
        const response = new Response(JSON.stringify(body), { status: options.status ?? 200, headers: options.headers });
        response.written = [];
        response.cookies = { set: (...args) => response.written.push(args) };
        return response;
      } },
    },
    'next/headers': { cookies: async () => ({ get: name => (name === 'admin_token' && state.cookie ? { value: state.cookie } : undefined) }) },
    '@/lib/supabase-admin': { createAdminClient: () => ({ from }) },
    '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: state.user ? null : { message: 'no session' } }) } }) },
    '@/lib/notifications': { sendDiscordNotify: async message => { state.alerts.push(message); return true; } },
  };
  const cache = new Map();
  function load(file) {
    const path = resolve(root, file);
    if (cache.has(path)) return cache.get(path);
    const module = { exports: {} };
    cache.set(path, module.exports);
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
    vm.runInNewContext(outputText, {
      module, exports: module.exports, process: { env: state.env }, console: { log() {}, info() {}, warn() {}, error() {} },
      Buffer, URL, Date: Clock, Request, Response,
      require(name) {
        if (stubs[name]) return stubs[name];
        if (['crypto', 'node:crypto'].includes(name)) return nativeRequire(name);
        if (name.startsWith('@/') || name.startsWith('.')) return load(`${name.startsWith('@/') ? name.slice(2) : resolve(dirname(path), name)}.ts`);
        throw new Error(`Unexpected dependency: ${name}`);
      },
    }, { filename: file });
    return module.exports;
  }
  const auth = load('app/api/admin/auth/route.ts');
  const { ensureAdmin } = load('app/api/admin/_utils/ensureAdmin.ts');
  async function login(password, { ip = '203.0.113.7', ...headers } = {}) {
    const request = new Request('https://shop.kiwimu.com/api/admin/auth', {
      method: 'POST', body: JSON.stringify({ password }),
      headers: { origin: 'https://shop.kiwimu.com', 'x-real-ip': ip, 'user-agent': 'fixture', ...headers },
    });
    request.cookies = { get: () => undefined };
    const response = await auth.POST(request);
    await Promise.all(state.pending.splice(0));
    const cookie = response.written.find(([name, value]) => name === 'admin_token' && value);
    return { status: response.status, body: await response.json(), token: cookie?.[1], options: cookie?.[2] };
  }
  return { state, tables, login, ensureAdmin };
}
const statuses = results => results.map(result => result.status);
const tests = {
  async '換瀏覽器識別字串或偽造 IP 標頭，不能重新計次'() {
    const w = world();
    for (let i = 0; i < 5; i++) await w.login('wrong', { 'user-agent': `robot-${i}`, 'cf-connecting-ip': `198.51.100.${i}`, 'x-forwarded-for': `198.51.100.${i}` });
    const blocked = await w.login(PASSWORD, { 'user-agent': 'robot-new', 'cf-connecting-ip': '198.51.100.99' });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.token, undefined);
    assert.equal((await w.login(PASSWORD, { ip: '203.0.113.8' })).status, 200, '別的 IP 不受影響');
  },
  async '同時送出大量猜測，最多只驗 5 次'() {
    const w = world();
    const guesses = [...Array.from({ length: 39 }, () => 'wrong'), PASSWORD];
    const results = statuses(await Promise.all(guesses.map(guess => w.login(guess))));
    assert.ok(results.filter(status => status !== 429).length <= 5, results.join());
  },
  async '鎖定滿 30 分鐘才解除，鎖定中再試不會延長'() {
    const w = world();
    for (let i = 0; i < 5; i++) await w.login('wrong');
    for (const minutes of [16, 29]) {
      w.state.offset = minutes * 60_000;
      const blocked = await w.login(PASSWORD);
      assert.equal(blocked.status, 429, `${minutes} 分鐘`);
      assert.ok(blocked.body.retry_after_seconds > 0 && blocked.body.retry_after_seconds <= (30 - minutes) * 60 + 1);
    }
    w.state.offset = 31 * 60_000;
    assert.equal((await w.login(PASSWORD)).status, 200);
  },
  async '輸錯幾次後登入成功，次數歸零'() {
    const w = world();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) assert.equal((await w.login('wrong')).status, 401);
      assert.equal((await w.login(PASSWORD)).status, 200);
    }
    assert.equal(w.state.alerts.length, 0);
  },
  async '資料庫異常時不放行'() {
    const w = world();
    w.state.broken = true;
    const result = await w.login(PASSWORD);
    assert.equal(result.token, undefined);
    assert.equal(result.status, 429);
  },
  async '鎖定時通知一次，內容不含 IP 或輸入的密碼；分散來源也會通知'() {
    const w = world();
    for (let i = 0; i < 8; i++) await w.login('typed-secret');
    assert.equal(w.state.alerts.length, 1);
    assert.doesNotMatch(w.state.alerts[0], /203\.0\.113|typed-secret/);
    w.state.offset = 31 * 60_000;
    for (let i = 0; i < 12; i++) await w.login('wrong', { ip: `203.0.113.${100 + i}` });
    assert.equal(w.state.alerts.length, 2);
  },
  async '登入 12 小時失效；換密碼後舊登入立刻失效；資料庫不存原始憑證'() {
    const w = world();
    const { token, options } = await w.login(PASSWORD);
    assert.equal(options.maxAge, 12 * 3600);
    assert.ok(options.httpOnly && options.secure);
    assert.ok(!JSON.stringify(w.tables).includes(token));
    w.state.cookie = token;
    assert.equal(await w.ensureAdmin(), true);
    w.state.env.ADMIN_PASSWORD = 'fixture-changed-password';
    assert.equal(await w.ensureAdmin(), false);
    delete w.state.env.ADMIN_PASSWORD;
    assert.equal(await w.ensureAdmin(), false);
    w.state.env.ADMIN_PASSWORD = PASSWORD;
    w.state.offset = 12 * 3600_000 + 1000;
    assert.equal(await w.ensureAdmin(), false);
  },
  async '設定名單後，帳號不符就不核對密碼'() {
    const w = world();
    w.state.env.ADMIN_EMAILS = 'Owner@Example.com, second@example.com';
    const google = (email, email_verified = true) => ({ email, identities: [{ provider: 'google', identity_data: { email, email_verified } }] });
    const denied = [null, google('stranger@example.com'), google('owner@example.com', false),
      { email: 'owner@example.com', identities: [{ provider: 'email', identity_data: { email: 'owner@example.com', email_verified: true } }] },
      { email: 'owner@example.com', user_metadata: { email: 'owner@example.com' }, identities: [] },
      { ...google('stranger@example.com'), email: 'owner@example.com' }];
    for (const user of denied) {
      w.state.user = user;
      const [right, wrong] = [await w.login(PASSWORD), await w.login('wrong')];
      assert.equal(right.status, 403);
      assert.equal(right.token, undefined);
      assert.deepEqual(right.body, wrong.body, '不能透露密碼對不對');
    }
    assert.equal(w.tables.admin_auth_attempts.length, 0, '外人不能把店主鎖在外面');
    w.state.user = google('OWNER@example.com');
    assert.equal((await w.login('wrong')).status, 401);
    const ok = await w.login(PASSWORD);
    assert.equal(ok.status, 200);
    w.state.cookie = ok.token;
    assert.equal(await w.ensureAdmin(), true);
    w.state.env.ADMIN_EMAILS = 'second@example.com';
    assert.equal(await w.ensureAdmin(), false, '換名單後舊登入失效');
  },
};
let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failed++; console.log(`FAIL ${name}\n     ${String(error.message).split('\n')[0]}`); }
}
process.exitCode = failed ? 1 : 0;
