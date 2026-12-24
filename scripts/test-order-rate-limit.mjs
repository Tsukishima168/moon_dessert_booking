import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function loadTs(relPath, mocks = {}, env = {}) {
  const prev = {}
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const full = path.join(root, relPath)
  const source = readFileSync(full, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  })
  const mod = { exports: {} }
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec]
    if (spec.startsWith('@/')) {
      const target = path.join(root, spec.slice(2))
      for (const candidate of [`${target}.ts`, `${target}.tsx`, target]) {
        try {
          readFileSync(candidate)
          return loadTs(path.relative(root, candidate), mocks)
        } catch { /* try next */ }
      }
    }
    return require(spec)
  }
  try {
    new Function('exports', 'require', 'module', '__filename', '__dirname', outputText)(
      mod.exports, customRequire, mod, full, path.dirname(full),
    )
    return mod.exports
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const withEnv = async (env, fn) => {
  const prev = {}
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try { return await fn() } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const { orderCreateRateKey, checkOrderCreateRateLimit, ORDER_CREATE_RATE_LIMIT_PER_MIN } = loadTs(
  'src/lib/order-rate-limit.ts',
  { '@/lib/supabase-admin': { createAdminClient: () => { throw new Error('unexpected admin client') } } },
)

// 1. 沒有金鑰時回 null，不崩潰
await withEnv({ SUPABASE_SERVICE_ROLE_KEY: undefined, VERCEL: '1' }, async () => {
  const req = new Request('https://shop.kiwimu.com/api/order', { method: 'POST' })
  assert.equal(orderCreateRateKey(req), null)
  assert.deepEqual(await checkOrderCreateRateLimit(req), { allowed: true })
})

// 2. 限流鍵依分鐘輪換，只看 Vercel 平台標頭、不信任偽造的 x-forwarded-for，且不含原始 IP
await withEnv({ SUPABASE_SERVICE_ROLE_KEY: 'test-only-hmac-key', VERCEL: '1' }, async () => {
  const rawIp = '203.0.113.42'
  const r1 = new Request('https://shop.kiwimu.com/api/order', {
    method: 'POST',
    headers: { 'x-vercel-forwarded-for': `${rawIp}, 10.0.0.1`, 'x-forwarded-for': '198.51.100.1' },
  })
  const r2 = new Request('https://shop.kiwimu.com/api/order', {
    method: 'POST',
    headers: { 'x-vercel-forwarded-for': rawIp, 'x-forwarded-for': '198.51.100.99' },
  })
  const k1 = orderCreateRateKey(r1, 60_000)
  const k2 = orderCreateRateKey(r2, 60_000)
  const kNextMin = orderCreateRateKey(r1, 120_000)
  assert.equal(k1, k2, '偽造的 x-forwarded-for 不應改變限流鍵')
  assert.notEqual(k1, kNextMin, '跨分鐘應輪換限流鍵')
  assert.ok(!k1.includes(rawIp), '限流鍵不得包含原始 IP')
})

// 3. 本地開發環境不信任 caller proxy header
await withEnv({ SUPABASE_SERVICE_ROLE_KEY: 'test-only-hmac-key', VERCEL: undefined }, async () => {
  const r1 = new Request('https://shop.kiwimu.com/api/order', { method: 'POST', headers: { 'x-vercel-forwarded-for': '1.1.1.1' } })
  const r2 = new Request('https://shop.kiwimu.com/api/order', { method: 'POST', headers: { 'x-vercel-forwarded-for': '2.2.2.2' } })
  assert.equal(orderCreateRateKey(r1, 60_000), orderCreateRateKey(r2, 60_000))
})

// 4. 每分鐘前 5 次放行，第 6 次阻擋並給 Retry-After: 60
await withEnv({ SUPABASE_SERVICE_ROLE_KEY: 'test-only-hmac-key', NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co', VERCEL: '1' }, async () => {
  const counts = new Map()
  const fakeClient = {
    async rpc(fn, { p_rate_key, p_max_requests }) {
      assert.equal(fn, 'consume_shop_order_rate_limit')
      const next = (counts.get(p_rate_key) ?? 0) + 1
      if (next > p_max_requests) return { data: false, error: null }
      counts.set(p_rate_key, next)
      return { data: true, error: null }
    },
  }
  const makeReq = () => new Request('https://shop.kiwimu.com/api/order', {
    method: 'POST', headers: { 'x-vercel-forwarded-for': '203.0.113.77' },
  })
  for (let i = 0; i < ORDER_CREATE_RATE_LIMIT_PER_MIN; i += 1) {
    const res = await checkOrderCreateRateLimit(makeReq(), { now: 60_000, getClient: () => fakeClient })
    assert.deepEqual(res, { allowed: true }, `第 ${i + 1} 次應放行`)
  }
  const blocked = await checkOrderCreateRateLimit(makeReq(), { now: 60_000, getClient: () => fakeClient })
  assert.deepEqual(blocked, { allowed: false, retryAfterSec: 60 }, '第 6 次應擋下')

  const nextMinute = await checkOrderCreateRateLimit(makeReq(), { now: 120_000, getClient: () => fakeClient })
  assert.deepEqual(nextMinute, { allowed: true }, '下一分鐘應恢復放行')

  // RPC 尚未套用時 fail-open 不擋單
  const missingRpcClient = { async rpc() { return { data: null, error: { code: 'PGRST202', message: 'Could not find function consume_shop_order_rate_limit' } } } }
  const fallback = await checkOrderCreateRateLimit(makeReq(), { now: 60_000, getClient: () => missingRpcClient })
  assert.deepEqual(fallback, { allowed: true })
})

// 5. POST /api/order 實際掛載：超限回 429 + Retry-After，且不會呼叫 createOrder
{
  let createCalled = 0
  const nextMock = {
    NextResponse: {
      json: (body, init = {}) => ({ status: init.status ?? 200, headers: init.headers ?? {}, json: async () => body }),
    },
  }
  const route = loadTs('app/api/order/route.ts', {
    'next/server': nextMock,
    '@/lib/supabase-server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) },
    '@/src/services/order.service': {
      createOrder: async () => { createCalled += 1; return { orderId: 'ORD', finalPrice: 100, memberLinked: false } },
      MAX_QUANTITY: 20,
      OrderPersistenceUncertainError: class extends Error {},
      OrderValidationError: class extends Error {},
    },
    '@/src/repositories/marketing.repository': { setConsent: async () => {} },
    '@/src/lib/order-payment-token': { generateOrderPaymentToken: () => null, orderPaymentCookieName: () => 'x', ORDER_PAYMENT_TOKEN_TTL_S: 60 },
    '@/src/lib/order-rate-limit': { checkOrderCreateRateLimit: async () => ({ allowed: false, retryAfterSec: 60 }) },
  })
  const req = new Request('https://shop.kiwimu.com/api/order', {
    method: 'POST',
    headers: { origin: 'https://shop.kiwimu.com', 'content-type': 'application/json' },
    body: JSON.stringify({
      customer_name: '測試客人',
      phone: '0912345678',
      pickup_time: '2027-01-02 13:00-14:00',
      items: [{ id: 'cake-1', name: '原味千層', quantity: 1, price: 180 }],
      total_price: 180,
    }),
  })
  const res = await route.POST(req)
  assert.equal(res.status, 429)
  assert.equal(res.headers['Retry-After'], '60')
  assert.equal(createCalled, 0, '超限時不得進到建單流程')

  // 缺必填欄位的 400 驗證不應消耗限流（應在限流前直接回 400）
  const badReq = new Request('https://shop.kiwimu.com/api/order', {
    method: 'POST',
    headers: { origin: 'https://shop.kiwimu.com', 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  const badRes = await route.POST(badReq)
  assert.equal(badRes.status, 400)
}

// 6. GA4 page_location 必須剔除 48 小時訂單存取憑證參數 t
{
  const gaHosts = readFileSync(path.join(root, 'lib/ga-hosts.ts'), 'utf8')
  assert.match(gaHosts, /'token',\s*'t',\s*'code'/, 'PAGE_LOCATION_DROP_PARAMS 必須包含訂單憑證參數 t')
}

// 6. migration 檔案存在且權限收回
const migration = readFileSync(path.join(root, 'supabase/migrations/20261224200000_shop_order_rate_limit.sql'), 'utf8')
assert.ok(migration.includes('ENABLE ROW LEVEL SECURITY'))
assert.ok(migration.includes('REVOKE ALL ON FUNCTION public.consume_shop_order_rate_limit'))
assert.ok(migration.includes('GRANT EXECUTE ON FUNCTION public.consume_shop_order_rate_limit(text, integer) TO service_role'))

console.log('PASS shop order create rate limit: 5/min enforced, rotating HMAC key, proxy spoofing ignored, fail-open when RPC missing, 429 + Retry-After verified')
