// Meta 像素（moon_moon月島 商家帳號的資料集）。公開值，不是密鑰。
export const META_PIXEL_ID = process.env.NEXT_PUBLIC_FACEBOOK_PIXEL_ID || '934673545454888';

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
};
type PixelWindow = Window & { fbq?: Fbq; _fbq?: Fbq; __KW_GA_ENABLED?: boolean };

const META_EVENTS: Record<string, string> = {
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  purchase: 'Purchase',
};

/** 後台、會員、登入、訂單頁的網址可能含訂單編號或登入憑證，不送給 Meta。 */
export function isMetaPixelPageAllowed(url: URL): boolean {
  if (/^\/(admin|account|auth|order)(\/|$)/.test(url.pathname)) return false;
  return !/[?#&](access_token|refresh_token|code|token|t|claim|order|order_id|orderId|transactionId|session|email|phone)=/i.test(url.href);
}

function pixelEnabled(): boolean {
  return typeof window !== 'undefined' &&
    (window as PixelWindow).__KW_GA_ENABLED === true &&
    !/(?:^|; )kw_internal=1(?:;|$)/.test(document.cookie);
}

let lastPageView: string | undefined;

// Call from both the route tracker and ecommerce events to avoid losing the
// first ViewContent when its component hydrates before the layout component.
export function trackMetaPageView(): Fbq | undefined {
  if (!pixelEnabled()) return;
  const url = new URL(window.location.href);
  if (!isMetaPixelPageAllowed(url)) {
    lastPageView = undefined;
    return;
  }
  const w = window as PixelWindow;
  if (!w.fbq) {
    const fbq = ((...args: unknown[]) => {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    }) as Fbq;
    Object.assign(fbq, { push: fbq, loaded: true, version: '2.0', queue: [], disablePushState: true });
    const pixel = fbq;
    w.fbq = pixel;
    w._fbq = w._fbq || pixel;
    pixel('set', 'autoConfig', false, META_PIXEL_ID);
    pixel('init', META_PIXEL_ID);
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
  }
  if (lastPageView !== url.pathname) {
    lastPageView = url.pathname;
    w.fbq('track', 'PageView');
  }
  return w.fbq;
}

/** GA4 電商事件轉為 Meta 標準事件，僅使用商品資料與金額。 */
export function trackMetaEvent(eventName: string, params: Record<string, unknown>): void {
  const metaEvent = META_EVENTS[eventName];
  if (!metaEvent || !pixelEnabled()) return;
  try {
    const contents = (Array.isArray(params.items) ? params.items : []).map(item => ({
      id: item.item_id,
      quantity: item.quantity,
      item_price: item.price,
    }));
    const payload = {
      content_ids: contents.map(item => item.id),
      content_type: 'product',
      contents,
      currency: 'TWD',
      value: Number(params.value) || 0,
    };
    const fbq = trackMetaPageView();
    if (fbq) {
      fbq('track', metaEvent, payload);
    } else if (metaEvent === 'Purchase' && window.location.pathname === '/order/success') {
      // 付款完成頁可能有一次性憑證，圖片式回報只帶安全路徑。
      const query = new URLSearchParams({
        id: META_PIXEL_ID, ev: metaEvent, noscript: '1',
        dl: window.location.origin + window.location.pathname,
        'cd[currency]': payload.currency, 'cd[value]': String(payload.value),
        'cd[content_type]': payload.content_type,
        'cd[content_ids]': JSON.stringify(payload.content_ids),
        'cd[contents]': JSON.stringify(payload.contents),
      });
      const image = new Image();
      image.referrerPolicy = 'origin';
      image.src = `https://www.facebook.com/tr?${query}`;
    }
  } catch {
    // 廣告追蹤失敗不影響購物流程。
  }
}
