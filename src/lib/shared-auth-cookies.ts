/**
 * 五站共用的登入 cookie 格式（瀏覽器端見 auth-storage.ts 與 passport 的 authStorage.ts）：
 *   短：<key>=<encodeURIComponent(JSON)>
 *   長：<key>=chunks:N，加上 <key>.0 … <key>.(N-1)，每段是編碼後字串的一部分
 *
 * @supabase/ssr 自己的格式不同（base64-、沒有 chunks: 這一筆）。伺服器直接用它的格式寫回，
 * 瀏覽器就讀不懂，會員會突然變成未登入；反過來，伺服器也讀不懂 chunks:。
 * 所以伺服器讀寫都經過這裡，並搭配 cookieEncoding: 'raw'。
 */
const CHUNK_PREFIX = 'chunks:';
const MAX_CHUNK_LENGTH = 3500;
const MAX_CHUNKS = 20;
const AUTH_COOKIE = /^(sb-.+-auth-token(?:-code-verifier)?)(?:\.(\d+))?$/;

export type CookieValue = { name: string; value: string };
export type CookieWrite = CookieValue & { maxAge: number };

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function parseRaw(header: string | null): Map<string, string> {
  const raw = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at < 1) continue;
    const name = part.slice(0, at).trim();
    // 同名 cookie 以第一筆為準，與瀏覽器端一致
    if (!raw.has(name)) raw.set(name, part.slice(at + 1).trim());
  }
  return raw;
}

/** 必須讀原始 Cookie 標頭：分段可能切在 %XX 中間，框架逐筆解碼時會直接丟掉那一段。 */
export function readAuthCookies(header: string | null): CookieValue[] {
  const raw = parseRaw(header);
  const result: CookieValue[] = [];
  for (const [name, rawValue] of raw) {
    const match = AUTH_COOKIE.exec(name);
    const main = match && raw.get(match[1]);
    const meta = main ? decode(main) : null;
    if (match?.[2] !== undefined && main) continue; // 有主 cookie 時，分段只由主 cookie 組合
    if (match && meta?.startsWith(CHUNK_PREFIX)) {
      const count = Number(meta.slice(CHUNK_PREFIX.length));
      if (!Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) continue;
      const parts = Array.from({ length: count }, (_, index) => raw.get(`${name}.${index}`));
      const value = parts.some(part => part === undefined) ? null : decode(parts.join(''));
      if (value !== null) result.push({ name, value });
      continue;
    }
    const value = decode(rawValue);
    if (value !== null) result.push({ name, value });
  }
  return result;
}

/** 登出用：原始標頭裡所有 sb-* cookie（主、分段、code-verifier、其他）一律清掉；不經解碼，壞掉的分段也不漏。 */
export function expireSupabaseCookies(header: string | null): CookieWrite[] {
  return [...parseRaw(header).keys()]
    .filter(name => name.startsWith('sb-'))
    .map(name => ({ name, value: '', maxAge: 0 }));
}

/** 切在完整字元上，每一段都能單獨解碼。 */
function splitEncoded(value: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const char of value) {
    const encoded = encodeURIComponent(char);
    if (current.length + encoded.length > MAX_CHUNK_LENGTH) {
      chunks.push(current);
      current = '';
    }
    current += encoded;
  }
  chunks.push(current);
  return chunks;
}

/**
 * 把 @supabase/ssr 要寫的 cookie 換成共用格式。回傳的 value 已編碼，要原樣放進標頭。
 * 同一個登入的舊分段會一併清掉。
 */
export function toSharedCookies(
  cookiesToSet: Array<{ name: string; value: string; options?: { maxAge?: number } }>,
  header: string | null
): CookieWrite[] {
  const existing = [...parseRaw(header).keys()];
  const groups = new Map<string, Array<{ index: number; value: string; maxAge: number }>>();
  for (const { name, value, options } of cookiesToSet) {
    const match = AUTH_COOKIE.exec(name);
    const key = match?.[1] ?? name;
    const group = groups.get(key) ?? [];
    if (value) group.push({ index: Number(match?.[2] ?? 0), value, maxAge: options?.maxAge ?? 0 });
    groups.set(key, group);
  }

  const writes: CookieWrite[] = [];
  for (const [key, group] of groups) {
    const next = new Map<string, CookieWrite>();
    if (group.length) {
      const maxAge = group[0].maxAge;
      const chunks = splitEncoded(group.sort((a, b) => a.index - b.index).map(part => part.value).join(''));
      if (chunks.length > MAX_CHUNKS) throw new Error(`Cookie storage overflow for ${key}`);
      if (chunks.length === 1) {
        next.set(key, { name: key, value: chunks[0], maxAge });
      } else {
        next.set(key, { name: key, value: `${CHUNK_PREFIX}${chunks.length}`, maxAge });
        chunks.forEach((value, index) => next.set(`${key}.${index}`, { name: `${key}.${index}`, value, maxAge }));
      }
    }
    for (const name of existing) {
      if ((name === key || AUTH_COOKIE.exec(name)?.[1] === key) && !next.has(name)) {
        writes.push({ name, value: '', maxAge: 0 });
      }
    }
    writes.push(...next.values());
  }
  return writes;
}

/** 不能用 response.cookies.set：它會把 chunks: 的冒號再編碼一次，其他站就讀不懂。 */
export function appendSharedCookies(headers: Headers, writes: CookieWrite[], url: URL): void {
  const shared = url.hostname === 'kiwimu.com' || url.hostname.endsWith('.kiwimu.com');
  for (const { name, value, maxAge } of writes) {
    headers.append('Set-Cookie', [
      `${name}=${value}`,
      'Path=/',
      `Max-Age=${maxAge}`,
      'SameSite=Lax',
      ...(url.protocol === 'https:' ? ['Secure'] : []),
      ...(shared ? ['Domain=.kiwimu.com'] : []),
    ].join('; '));
  }
}

/** 同一個請求後面的程式要讀到剛更新的登入。 */
export function applyToCookieHeader(header: string | null, writes: CookieWrite[]): string {
  const raw = parseRaw(header);
  for (const { name, value, maxAge } of writes) {
    if (maxAge > 0) raw.set(name, value);
    else raw.delete(name);
  }
  return [...raw].map(([name, value]) => `${name}=${value}`).join('; ');
}

/**
 * 先前伺服器寫成 base64- 格式的登入，換回共用格式，會員不必重新登入。
 * 沒有需要修的就回傳空陣列。
 */
export function repairServerOnlyCookies(header: string | null): CookieWrite[] {
  const groups = new Map<string, Array<{ index: number; value: string }>>();
  for (const { name, value } of readAuthCookies(header)) {
    const match = AUTH_COOKIE.exec(name);
    if (!match) continue;
    const group = groups.get(match[1]) ?? [];
    group.push({ index: Number(match[2] ?? 0), value });
    groups.set(match[1], group);
  }
  const repaired: Array<{ name: string; value: string; options: { maxAge: number } }> = [];
  for (const [name, group] of groups) {
    const value = group.sort((a, b) => a.index - b.index).map(part => part.value).join('');
    if (!value.startsWith('base64-')) continue;
    try {
      const bytes = Uint8Array.from(atob(value.slice(7).replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
      const json = new TextDecoder().decode(bytes);
      JSON.parse(json);
      repaired.push({ name, value: json, options: { maxAge: 60 * 60 * 24 * 365 } });
    } catch {
      // 殘缺的資料不處理，維持未登入
    }
  }
  return toSharedCookies(repaired, header);
}
