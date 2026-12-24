// GA4 host allowlist shared by the <head> bootstrap script (app/layout.tsx)
// and the gtag.js loader (components/GoogleAnalytics.tsx).
// R1 (UPGRADE_SPEC v1.1): kiwimu.com + subdomains + the 4 legacy production
// vercel.app aliases (real users, likely LINE LIFF entry). Blocks localhost,
// 127.0.0.1 and every other *.vercel.app preview.

import { ENTRY_FROM_WINDOW_MS, FROM_PATTERN, KW_ATTR_COOKIE_NAME } from '@/src/lib/attribution';

export const GA_ID = process.env.NEXT_PUBLIC_GA4_ID || 'G-DM6F27KL8B';

export const LEGACY_PRODUCTION_ALIASES = [
  'moon-map-original.vercel.app',
  'moonmoon-dessert-passport.vercel.app',
  'moon-dessert-booking.vercel.app',
  'moonmoon-gacha.vercel.app',
];

/** 送進 GA4 page_location／landing_url 前要拿掉的參數：站內追蹤欄位、內部標記、可能含個資或一次性憑證的鍵。utm_* 保留。 */
export const PAGE_LOCATION_DROP_PARAMS = [
  'from', 'source', 'source_site', 'origin_path', 'entry_surface', 'destination_type', 'kw_internal',
  'email', 'phone', 'tel', 'name', 'token', 't', 'code', 'claim', 'order', 'order_id', 'orderId', 'transactionId', 'session', 'access_token',
];

export function isProductionHost(hostname: string): boolean {
  if (hostname === 'kiwimu.com' || hostname.endsWith('.kiwimu.com')) return true;
  return LEGACY_PRODUCTION_ALIASES.includes(hostname);
}

/**
 * Inline <head> script: defines the dataLayer/gtag stub and, on allowed hosts,
 * queues gtag('js') + gtag('config') synchronously — before any component
 * hydrates — so events queued by PurchaseTracker/ProductViewTracker on a full
 * page load always sit behind `config` in dataLayer and are not dropped when
 * gtag.js arrives. Sets window.__KW_GA_ENABLED for trackShopEvent.
 *
 * The config call also carries `entry_from` (the internal cross-site entry of
 * THIS landing) when known: the original query's `from`, else kw_attr.from if
 * kw_attr.from_ts is < 30 minutes old, else omitted. Same rules/limits as
 * src/lib/attribution.ts (clampFromField: strip control chars, trim, cap 64,
 * must match FROM_PATTERN). This script runs BEFORE the head script that strips
 * tracking params from the URL, so window.location.search is still intact;
 * __SHOP_INITIAL_SEARCH__ is preferred if that order ever flips. A malformed
 * URL `from` yields no entry_from and does not fall back to the cookie.
 */
export function buildGaBootstrapScript(enabledInThisBuild: boolean): string {
  return `
window.dataLayer = window.dataLayer || [];
window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
(function () {
  var h = window.location.hostname;
  var aliases = ${JSON.stringify(LEGACY_PRODUCTION_ALIASES)};
  var ok = ${enabledInThisBuild ? 'true' : 'false'} && (h === 'kiwimu.com' || h.slice(-11) === '.kiwimu.com' || aliases.indexOf(h) !== -1);
  window.__KW_GA_ENABLED = ok;
  if (ok) {
    // page_location：下一段 head script 會把 utm_* 從網址拿掉，GA4 若讀當下網址，
    // LINE／IG 來的客人會被算成直接進站（2026-12-18 審查實測）。這裡先用原始網址組好：
    // 保留路徑與一般參數，站內追蹤參數（from 等）不送，可能含個資或一次性憑證的參數一律不送。
    var config = { page_location: buildPageLocation() };
    var entryFrom = resolveEntryFrom();
    if (entryFrom) config.entry_from = entryFrom;
    // 從 LINE Pay 付款頁、Google／LINE 登入頁回來時，不把它們當成新來源。
    try {
      var refHost = document.referrer ? new URL(document.referrer).hostname : '';
      if (/(^|\\.)(web-pay\\.line\\.me|sandbox-web-pay\\.line\\.me|access\\.line\\.me|accounts\\.google\\.com|accounts\\.google\\.com\\.tw)$/.test(refHost)) config.ignore_referrer = true;
    } catch (e) {}
    window.gtag('js', new Date());
    // MBTI 類型（kw_attr，kiwimu 測驗完成時寫入）設成使用者屬性；只有 16 型代碼。
    try {
      var attrMatch = /(?:^|; )kw_attr=([^;]*)/.exec(document.cookie);
      var mbti = attrMatch ? JSON.parse(decodeURIComponent(attrMatch[1])).mbti : '';
      if (typeof mbti === 'string' && /^[EI][NS][TF][JP](-[AT])?$/.test(mbti)) window.gtag('set', 'user_properties', { mbti_type: mbti.slice(0, 4), mbti_variant: mbti });
    } catch (e) {}
    // 自己人的裝置：?kw_internal=1 記住（五站共用 cookie 兩年），?kw_internal=0 取消；GA4 內部流量篩選排除。
    try {
      var internalFlag = new URLSearchParams(window.__SHOP_INITIAL_SEARCH__ || window.location.search).get('kw_internal');
      if (internalFlag === '1') document.cookie = 'kw_internal=1; domain=.kiwimu.com; path=/; max-age=63072000; SameSite=Lax; Secure';
      if (internalFlag === '0') document.cookie = 'kw_internal=; domain=.kiwimu.com; path=/; max-age=0; SameSite=Lax; Secure';
      if (/(?:^|; )kw_internal=1(?:;|$)/.test(document.cookie)) window.gtag('set', { traffic_type: 'internal' });
    } catch (e) {}
    window.gtag('config', ${JSON.stringify(GA_ID)}, config);
    if (window.location.pathname === '/') {
      var entry = new URLSearchParams(window.__SHOP_INITIAL_SEARCH__ || window.location.search);
      if (entry.get('utm_medium') === 'qr' && entry.get('utm_source') === 'takeout_bag') {
        window.gtag('event', 'entrance_scan', {
          site_id: 'shop', entrance_source: 'takeout_bag', entrance_medium: 'qr',
          entrance_campaign: entry.get('utm_campaign') || undefined
        });
      }
    }
  }

  function buildPageLocation() {
    try {
      var url = new URL(window.location.href);
      url.hash = '';
      var drop = ${JSON.stringify(PAGE_LOCATION_DROP_PARAMS)};
      drop.forEach(function (key) { url.searchParams.delete(key); });
      return url.toString();
    } catch (e) {
      return window.location.origin + window.location.pathname;
    }
  }

  function clampFrom(value) {
    if (typeof value !== 'string') return undefined;
    var v = value.replace(/[\\x00-\\x1F\\x7F]/g, '').trim().slice(0, 64);
    return v && new RegExp(${JSON.stringify(FROM_PATTERN.source)}).test(v) ? v : undefined;
  }

  function resolveEntryFrom() {
    try {
      var search = window.__SHOP_INITIAL_SEARCH__ || window.location.search;
      var urlFrom = new URLSearchParams(search).get('from');
      if (urlFrom) return clampFrom(urlFrom);
      var match = document.cookie.match(new RegExp('(?:^|; )' + ${JSON.stringify(KW_ATTR_COOKIE_NAME)} + '=([^;]*)'));
      if (!match) return undefined;
      var attr = JSON.parse(decodeURIComponent(match[1]));
      if (!attr || typeof attr.from_ts !== 'number' || !isFinite(attr.from_ts)) return undefined;
      var age = Date.now() - attr.from_ts;
      if (age < 0 || age >= ${ENTRY_FROM_WINDOW_MS}) return undefined;
      return clampFrom(attr.from);
    } catch (e) {
      return undefined;
    }
  }
})();
`;
}
