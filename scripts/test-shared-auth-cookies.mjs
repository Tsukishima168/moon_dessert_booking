import assert from 'node:assert/strict';
import { createServerClient } from '@supabase/ssr';

// 伺服器與瀏覽器（五站共用 auth-storage）必須讀得懂彼此寫的登入 cookie。
const jar = new Map();
globalThis.window = { location: { hostname: 'shop.kiwimu.com', protocol: 'https:' } };
globalThis.document = {
  get cookie() { return [...jar].map(([name, value]) => `${name}=${value}`).join('; '); },
  set cookie(line) {
    const [pair, ...attributes] = line.split(/;\s*/);
    const at = pair.indexOf('=');
    const maxAge = attributes.find(item => /^max-age=/i.test(item));
    if (maxAge && Number(maxAge.split('=')[1]) <= 0) jar.delete(pair.slice(0, at));
    else jar.set(pair.slice(0, at), pair.slice(at + 1));
  },
};
const shared = await import('../src/lib/shared-auth-cookies.ts');
const { createSharedAuthStorage } = await import('../src/lib/auth-storage.ts');
const browser = createSharedAuthStorage();
const KEY = 'sb-fixture-auth-token';
const url = new URL('https://shop.kiwimu.com/admin');
const deliver = writes => {
  const headers = new Headers();
  shared.appendSharedCookies(headers, writes, url);
  for (const line of headers.getSetCookie()) {
    assert.match(line, /Domain=\.kiwimu\.com/);
    assert.match(line, /Secure/);
    document.cookie = line;
  }
};
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const session = (label, size) => ({
  access_token: `${b64({ alg: 'HS256' })}.${b64({ exp: 4102444800, label })}.c2ln`,
  refresh_token: label, token_type: 'bearer', expires_in: 3600, expires_at: 4102444800,
  user: { id: label, user_metadata: { name: '月島🌙'.repeat(size) } },
});
// 建立伺服器端 client 時先藏起 window，否則它會當成瀏覽器並啟動自動更新計時器
const server = () => {
  const { window, document } = globalThis;
  delete globalThis.window;
  delete globalThis.document;
  try {
    return createServerClient('https://fixture.supabase.co', 'fixture', {
      cookieEncoding: 'raw',
      cookieOptions: { name: KEY },
      cookies: { getAll: () => shared.readAuthCookies(header), setAll() {} },
    });
  } finally {
    globalThis.window = window;
    Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  }
};
let header = null;
const serverSees = async () => {
  header = document.cookie;
  return (await server().auth.getSession()).data.session?.refresh_token ?? null;
};
const browserSees = () => JSON.parse(browser.getItem(KEY) ?? 'null')?.refresh_token ?? null;

for (const size of [1, 90, 400]) {
  jar.clear();
  browser.setItem(KEY, JSON.stringify(session('from-browser', size)));
  assert.equal(await serverSees(), 'from-browser', `伺服器讀不到瀏覽器寫的登入（${size}）`);

  const before = jar.size;
  deliver(shared.toSharedCookies([{ name: KEY, value: JSON.stringify(session('from-server', 1)), options: { maxAge: 100 } }], document.cookie));
  assert.equal(browserSees(), 'from-server');
  assert.equal(await serverSees(), 'from-server');
  assert.equal(jar.size, 1, `舊分段要清掉（原本 ${before} 筆）`);

  deliver(shared.toSharedCookies([{ name: KEY, value: JSON.stringify(session('longer', size)), options: { maxAge: 100 } }], document.cookie));
  assert.equal(browserSees(), 'longer');
  assert.equal(await serverSees(), 'longer');

  // 更新登入後，同一個請求後面的程式要讀到新的
  const writes = shared.toSharedCookies([{ name: KEY, value: JSON.stringify(session('refreshed', size)), options: { maxAge: 100 } }], document.cookie);
  const updated = shared.applyToCookieHeader(`other=1; ${document.cookie}`, writes);
  const values = shared.readAuthCookies(updated);
  assert.equal(JSON.parse(values.find(item => item.name === KEY).value).refresh_token, 'refreshed');
  assert.equal(values.find(item => item.name === 'other').value, '1');

  // 登出
  deliver(shared.toSharedCookies([{ name: KEY, value: '', options: { maxAge: 0 } }], document.cookie));
  assert.equal(jar.size, 0);

  // 先前伺服器寫壞的 base64- 登入（含分段）要能修回來
  const broken = `base64-${b64(session('repaired', size))}`.match(/.{1,3180}/g);
  broken.forEach((value, index) => jar.set(broken.length === 1 ? KEY : `${KEY}.${index}`, value));
  assert.throws(() => assert.equal(browserSees(), 'repaired'));
  deliver(shared.repairServerOnlyCookies(document.cookie));
  assert.equal(browserSees(), 'repaired');
  assert.equal(await serverSees(), 'repaired');
  assert.deepEqual(shared.repairServerOnlyCookies(document.cookie), []);
}

// 殘缺或異常的資料：視為未登入，不可丟例外
for (const bad of [null, '', `${KEY}=chunks:2; ${KEY}.0=abc`, `${KEY}=chunks:999`, `${KEY}=%E0%A4`, `${KEY}=base64-@@@`]) {
  assert.equal(shared.readAuthCookies(bad).some(item => item.value.startsWith('{')), false);
  assert.deepEqual(shared.repairServerOnlyCookies(bad), []);
}
// 登出：分段切在 %XX 中間（.0=abc%E0、.1=%A4def）也要全部清掉，非 sb- cookie 不動
{
  const header = `${KEY}=chunks:2; ${KEY}.0=abc%E0; ${KEY}.1=%A4def; ${KEY}-code-verifier=v; sb-other=1; theme=dark`;
  const expired = shared.expireSupabaseCookies(header);
  assert.deepEqual(expired.map(item => item.name).sort(), [KEY, `${KEY}-code-verifier`, `${KEY}.0`, `${KEY}.1`, 'sb-other'].sort());
  assert.ok(expired.every(item => item.value === '' && item.maxAge === 0));
  assert.deepEqual(shared.expireSupabaseCookies(null), []);
  const headers = new Headers();
  shared.appendSharedCookies(headers, expired, url);
  assert.ok(headers.getSetCookie().every(line => /Max-Age=0/.test(line) && /Domain=\.kiwimu\.com/.test(line)));
}
console.log('shared auth cookies: browser and server read each other, stale chunks cleared, old format repaired');
