// Meta 像素（moon_moon月島 商家帳號的資料集）。公開值，不是密鑰。
export const META_PIXEL_ID = process.env.NEXT_PUBLIC_FACEBOOK_PIXEL_ID || '934673545454888';

type Fbq = ((...args: unknown[]) => void) & { disablePushState?: boolean };

const META_EVENTS: Record<string, string> = {
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  purchase: 'Purchase',
};

/** 後台、會員、登入、訂單頁的網址可能含訂單編號或登入憑證，不送給 Meta。 */
export function isMetaPixelPageAllowed(url: URL): boolean {
  if (/^\/(admin|account|auth|order)(\/|$)/.test(url.pathname)) return false;
  return !/[?#&](access_token|refresh_token|code|token|claim|order|order_id|orderId|transactionId|session|email|phone)=/i.test(url.href);
}

/** GA4 事件轉成 Meta 標準事件；只送金額與幣別，不送姓名、電話、Email、訂單編號。 */
export function trackMetaEvent(eventName: string, params: Record<string, unknown>): void {
  const metaEvent = META_EVENTS[eventName];
  if (!metaEvent || typeof window === 'undefined') return;
  const value = Number(params.value) || 0;
  try {
    const fbq = (window as Window & { fbq?: Fbq }).fbq;
    if (isMetaPixelPageAllowed(new URL(window.location.href))) {
      fbq?.('track', metaEvent, { currency: 'TWD', value });
    } else if (metaEvent === 'Purchase' && !/(?:^|; )kw_internal=1(?:;|$)/.test(document.cookie)) {
      // LINE Pay 完成頁的網址有訂單編號：改用 Meta 的圖片式回報，網址只給到路徑。
      const query = new URLSearchParams({
        id: META_PIXEL_ID, ev: metaEvent, noscript: '1',
        dl: window.location.origin + window.location.pathname,
        'cd[currency]': 'TWD', 'cd[value]': String(value),
      });
      const image = new Image();
      image.referrerPolicy = 'origin';
      image.src = `https://www.facebook.com/tr?${query}`;
    }
  } catch {
    // 廣告追蹤失敗不影響購物流程。
  }
}
