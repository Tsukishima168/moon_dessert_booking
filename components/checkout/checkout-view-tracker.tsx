'use client';

import { useEffect, useRef } from 'react';
import { trackShopEvent } from '@/lib/shop-analytics';
import type { CartItem } from '@/store/cartStore';

interface CheckoutViewTrackerProps {
  items: CartItem[];
  value: number;
  coupon: string | null;
  discount: number;
}

export default function CheckoutViewTracker({ items, value, coupon, discount }: CheckoutViewTrackerProps) {
  const tracked = useRef(false);
  useEffect(() => {
    if (tracked.current || items.length === 0) return;
    tracked.current = trackShopEvent('begin_checkout', {
      currency: 'TWD',
      value,
      coupon: coupon || undefined,
      discount: discount || undefined,
      items: items.map(item => ({
        item_id: item.id,
        item_name: item.name,
        item_variant: item.variant_name || '單一規格',
        price: Number(item.price),
        quantity: item.quantity,
      })),
    });
  }, [items, value, coupon, discount]);

  return null;
}
