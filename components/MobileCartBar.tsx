'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { ShoppingBag } from 'lucide-react';
import { useCartStore } from '@/store/cartStore';
import { trackShopEvent } from '@/lib/shop-analytics';
import { formatPrice } from '@/lib/format-price';

/**
 * MobileCartBar — 行動版底部 sticky 結帳列
 * 購物車有商品、且非結帳/後台頁時出現，常駐引導下單。
 * z-30：低於 CartSidebar 遮罩(z-40)/抽屜(z-50)，購物車開啟時被蓋住。
 */
export default function MobileCartBar() {
  const pathname = usePathname();
  const { items, getTotalItems, getFinalPrice, promoCode, discountAmount, openCart } = useCartStore();
  const [hasHydrated, setHasHydrated] = useState(false);

  useEffect(() => {
    setHasHydrated(true);
  }, []);

  const totalItems = hasHydrated ? getTotalItems() : 0;
  const finalPrice = hasHydrated ? getFinalPrice() : 0;

  // 只在「可繼續選購」的情境出現；結帳/訂單結果/會員/登入/後台都不勾引結帳
  const hidden =
    !hasHydrated ||
    totalItems === 0 ||
    pathname?.startsWith('/admin') ||
    pathname?.startsWith('/checkout') ||
    pathname?.startsWith('/order') ||
    pathname?.startsWith('/account') ||
    pathname?.startsWith('/auth');

  if (hidden) return null;

  return (
    <>
    {/* 頁底留白：固定列高度（約 74px）加安全區，捲到底時頁尾不被遮住；沒商品時整段不渲染 */}
    <div aria-hidden className="md:hidden" style={{ height: 'calc(76px + env(safe-area-inset-bottom))' }} />
    <div
      className="shop-mobile-cart fixed bottom-0 inset-x-0 z-30 md:hidden border-t border-moon-border bg-moon-black animate-fadeIn"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="flex items-stretch gap-3 p-3">
        <button
          type="button"
          onClick={openCart}
          className="flex items-center gap-2 px-1 text-left"
          aria-label={`查看購物車，共 ${totalItems} 件，小計 ${formatPrice(finalPrice)}`}
        >
          <div className="relative shrink-0">
            <ShoppingBag size={22} className="text-moon-accent" />
            <span key={totalItems} className="cart-count absolute -right-2 -top-2 flex h-5 min-w-5 px-1 items-center justify-center rounded-full bg-moon-accent text-xs font-bold text-moon-black">
              {totalItems}
            </span>
          </div>
          <div className="leading-tight">
            <p className="text-xs tracking-widest text-moon-muted">小計</p>
            <p className="text-sm font-light text-moon-accent">{formatPrice(finalPrice)}</p>
          </div>
        </button>
        <Link
          href="/checkout"
          onClick={() => {
            trackShopEvent('begin_checkout', {
              currency: 'TWD',
              value: finalPrice,
              coupon: promoCode || undefined,
              discount: discountAmount || undefined,
              items: items.map((item) => ({
                item_id: item.id,
                item_name: item.name,
                item_variant: item.variant_name || '單一規格',
                price: item.price,
                quantity: item.quantity,
              })),
            });
          }}
          className="flex-1 flex items-center justify-center shop-cta text-sm tracking-widest font-medium transition-colors"
        >
          前往結帳
        </Link>
      </div>
    </div>
    </>
  );
}
