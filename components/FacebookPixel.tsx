'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { isMetaPixelPageAllowed, META_PIXEL_ID } from '@/lib/meta-pixel';

/**
 * 每次換頁送一次 PageView。只在正式網域載入（沿用 GA 的網域判斷 __KW_GA_ENABLED）；
 * 自己人的裝置（kw_internal）與可能含訂單編號的頁面不送。
 * autoConfig 關閉＝Meta 不會自動蒐集按鈕文字與表單內容。
 */
export default function FacebookPixel() {
  const pathname = usePathname();

  useEffect(() => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = window as any;
    if (w.__KW_GA_ENABLED !== true) return;
    if (/(?:^|; )kw_internal=1(?:;|$)/.test(document.cookie)) return;
    if (!isMetaPixelPageAllowed(new URL(window.location.href))) return;

    if (!w.fbq) {
      const fbq: any = (...args: unknown[]) => {
        if (fbq.callMethod) fbq.callMethod(...args);
        else fbq.queue.push(args);
      };
      Object.assign(fbq, { push: fbq, loaded: true, version: '2.0', queue: [], disablePushState: true });
      w.fbq = fbq;
      w._fbq = w._fbq || fbq;
      const script = document.createElement('script');
      script.async = true;
      script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      document.head.appendChild(script);
      fbq('set', 'autoConfig', false, META_PIXEL_ID);
      fbq('init', META_PIXEL_ID);
    }
    w.fbq('track', 'PageView');
  }, [pathname]);

  return null;
}
