import { isMetaPixelPageAllowed } from '@/lib/meta-pixel';

// LINE Tag（LINE Ads 成效追蹤，與 kiwimu.com / map.kiwimu.com 共用）。公開值，不是密鑰。
export const LINE_TAG_ID =
  process.env.NEXT_PUBLIC_LINE_TAG_ID || 'f13358fc-4047-4059-8d79-013e0f7b89f6';

type LineTagFn = (...args: unknown[]) => void;
type LineWindow = Window & {
  _lt?: LineTagFn;
  _ltq?: unknown[][];
  __KW_GA_ENABLED?: boolean;
};

const LINE_EVENTS: Record<string, string> = {
  view_item: 'ViewContent',
  add_to_cart: 'AddToCart',
  begin_checkout: 'InitiateCheckout',
  purchase: 'Purchase',
};

/** 與 Meta 像素沿用相同敏感頁／敏感參數守衛：後台、會員、登入、訂單頁與含憑證網址不載入。 */
export function isLineTagPageAllowed(url: URL): boolean {
  return isMetaPixelPageAllowed(url);
}

function lineTagEnabled(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window as LineWindow).__KW_GA_ENABLED === true &&
    !/(?:^|; )kw_internal=1(?:;|$)/.test(document.cookie) &&
    !/[?&]kw_internal=1(?:&|$)/.test(window.location.search)
  );
}

let lastPageView: string | undefined;

export function trackLinePageView(): LineTagFn | undefined {
  if (!lineTagEnabled()) return;
  const url = new URL(window.location.href);
  if (!isLineTagPageAllowed(url)) {
    lastPageView = undefined;
    return;
  }
  const w = window as LineWindow;
  if (!w._lt) {
    w._ltq = w._ltq || [];
    w._lt = (...args: unknown[]) => {
      w._ltq?.push(args);
    };
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://d.line-scdn.net/n/line_tag/public/release/v1/lt.js';
    document.head.appendChild(script);
    w._lt('init', { customerType: 'account', tagId: LINE_TAG_ID });
  }
  if (lastPageView !== url.pathname) {
    lastPageView = url.pathname;
    w._lt('send', 'pv', [LINE_TAG_ID]);
  }
  return w._lt;
}

/** GA4 電商事件轉為 LINE Tag 轉換事件（cv）；僅送事件類型名稱，不含姓名、電話、Email 或訂單編號。 */
export function trackLineEvent(eventName: string): void {
  const lineEvent = LINE_EVENTS[eventName];
  if (!lineEvent || !lineTagEnabled()) return;
  try {
    const lt = trackLinePageView();
    if (!lt) return;
    lt('send', 'cv', { type: lineEvent }, [LINE_TAG_ID]);
  } catch {
    // 廣告追蹤失敗不影響購物流程。
  }
}
