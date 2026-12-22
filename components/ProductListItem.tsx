'use client';

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Plus, Minus, ChevronDown, ChevronUp } from 'lucide-react';
import type { MenuItemWithVariants } from '@/lib/supabase';
import { trackShopEvent } from '@/lib/shop-analytics';
import { useCartStore } from '@/store/cartStore';
import { getOrderableVariants, isStoreOnlyCategory } from '@/lib/orderable';
import { getDeliveryTypeLabel, isPickupOnlyItem } from '@/lib/delivery-type';
import { formatPrice } from '@/lib/format-price';

interface ProductListItemProps {
  item: MenuItemWithVariants;
  displayOnly?: boolean; // 只展示，不開放預訂（例如飲料）
  deliveryAvailable?: boolean; // 宅配總開關（/api/settings）；false 時不顯示「可宅配」，預設 true＝維持原行為
}

export default function ProductListItem({ item, displayOnly = false, deliveryAvailable = true }: ProductListItemProps) {
  const addItem = useCartStore((state) => state.addItem);
  const openCart = useCartStore((state) => state.openCart);
  // 只有價格 > 0 的規格可以線上訂購；0 元規格是門市限定。
  const variants = getOrderableVariants(item.variants);
  const [selectedVariant, setSelectedVariant] = useState(variants[0]);
  const [quantity, setQuantity] = useState(1);
  const [isExpanded, setIsExpanded] = useState(false);
  const [added, setAdded] = useState(false);

  const handleAddToCart = () => {
    if (!selectedVariant || !item.is_available || isDisplayOnly) return;
    for (let i = 0; i < quantity; i++) {
      addItem({
        id: `${item.id}-${selectedVariant.id}`,
        name: item.name,
        price: selectedVariant.price,
        image_url: item.image_url,
        variant_name: selectedVariant.variant_name,
      });
    }

    openCart();
    trackShopEvent('add_to_cart', {
      currency: 'TWD',
      value: selectedVariant.price * quantity,
      items: [{
        item_id: item.id,
        item_name: item.name,
        item_variant: selectedVariant.variant_name,
        price: selectedVariant.price,
        quantity,
      }],
    });
    setQuantity(1);
    setAdded(true);
    setTimeout(() => {
      setAdded(false);
      setIsExpanded(false); // 顯示加入回饋後自動收合
    }, 1100);
  };

  // 配送標示（P2-lite）
  const deliveryLabel = getDeliveryTypeLabel(item.delivery_type, item.category, deliveryAvailable);
  const isPickupOnly = isPickupOnlyItem(item.delivery_type, item.category);
  const productHref = `/product/${item.slug || item.id}`;

  // 是否為純展示（例如飲料）
  const isDisplayOnly =
    displayOnly ||
    isStoreOnlyCategory(item.category) ||
    (!item.is_available && item.variants.length === 0 && /drink/i.test(item.category || ''));

  // 商品真正售完的判斷：只看 is_available === false
  if ((!item.is_available || variants.length === 0) && !isDisplayOnly) {
    return (
      <div className="border-b border-moon-border/30 py-3 px-4 opacity-50">
        <div className="flex items-center justify-between">
          <div className="flex-1">
            <h3 className="text-sm text-moon-muted">{item.name}</h3>
          </div>
          <span className="text-xs text-moon-muted tracking-wider">{item.is_available ? (item.variants.length > 0 ? '門市限定' : '暫不開放預訂') : '已售完'}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="shop-mobile-product border-b border-moon-border/30">
      {/* 收合狀態 - 純文字列表 */}
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        aria-expanded={isExpanded}
        className="w-full py-3 px-4 hover:bg-moon-gray/30 transition-colors text-left"
      >
        <div className="flex items-center justify-between gap-4">
          <div className="shop-mobile-thumb">{item.image_url?.trim() ? <Image src={item.image_url} alt="" fill sizes="80px" className="object-cover" /> : <span aria-hidden="true">—</span>}</div>
          <div className="flex-1 min-w-0">
            <h3 className="text-sm sm:text-base text-moon-accent font-light tracking-wide line-clamp-2 leading-snug sm:leading-6">
              {item.name}
            </h3>
            {item.description?.trim() && (
              <p className="text-xs sm:text-sm text-moon-muted mt-1 line-clamp-2">
                {item.description}
              </p>
            )}
            <p className="shop-mobile-price">{isDisplayOnly ? (variants.length > 0 ? `${formatPrice(Math.min(...variants.map(v => v.price)))}・門市供應` : '門市供應') : <>{formatPrice(variants.length > 0 ? Math.min(...variants.map(v => v.price)) : item.price)}{variants.length > 1 ? ' 起' : ''}</>}</p>
          </div>

          <div className="flex items-center gap-2">
            {deliveryLabel && (
              <span
                className={`text-xs tracking-widest px-1.5 py-0.5 border ${isPickupOnly
                    ? 'border-moon-gold text-moon-gold'
                    : 'border-moon-border/60 text-moon-muted'
                  }`}
              >
                {deliveryLabel}
              </span>
            )}
            {item.recommended && (
              <span className="text-xs bg-moon-accent text-moon-black px-2 py-0.5 tracking-wider hidden sm:inline">
                推薦
              </span>
            )}
            {isExpanded ? (
              <ChevronUp size={18} className="text-moon-muted" />
            ) : (
              <ChevronDown size={18} className="text-moon-muted" />
            )}
          </div>
        </div>
      </button>

      {/* 展開狀態 - 完整資訊 */}
      {isExpanded && (
        <div className="px-4 pb-4 bg-moon-dark/50 animate-fadeIn">
          {/* 商品圖片 */}
          <div className="relative aspect-square w-full bg-moon-gray mb-4 overflow-hidden">
            {item.image_url && item.image_url.trim() !== '' ? (
              <Image
                src={item.image_url}
                alt={item.name}
                fill
                className="object-cover"
                sizes="(max-width: 640px) calc(100vw - 32px), (max-width: 768px) 100vw, 50vw"
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                }}
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center">
                <span className="text-xl opacity-20">—</span>
              </div>
            )}
          </div>

          {/* 商品描述 */}
          {item.description && (
            <p className="text-xs sm:text-sm text-moon-muted leading-relaxed sm:leading-5 mb-2 sm:mb-3">
              {item.description}
            </p>
          )}

          {/* 查看詳情 — 導向獨立商品頁 */}
          <Link
            href={productHref}
            className="text-xs text-moon-muted/70 hover:text-moon-accent tracking-wider mb-3 inline-block transition-colors"
          >
            查看詳情 →
          </Link>

          {/* 僅門市供應提示（例如飲料） */}
          {isDisplayOnly && (
            <p className="text-xs text-moon-muted italic mb-4">
              此品項目前僅於月島甜點店內提供，暫不開放線上預訂。
            </p>
          )}

          {/* 規格選擇（僅可預訂的商品才顯示） */}
          {!isDisplayOnly && variants.length > 1 && (
            <div className="mb-4">
              <label className="text-xs text-moon-muted tracking-wider mb-2 block">
                選擇規格
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                {variants.map((variant) => (
                  <button
                    key={variant.id}
                    aria-pressed={selectedVariant?.id === variant.id}
                    onClick={() => setSelectedVariant(variant)}
                    className={`
                      w-full sm:flex-1 py-2 px-2 sm:px-3 text-xs tracking-wider border transition-all
                      ${selectedVariant.id === variant.id
                        ? 'border-moon-accent bg-moon-accent text-moon-black'
                        : 'border-moon-border text-moon-muted hover:border-moon-muted'
                      }
                    `}
                  >
                    <div>{variant.variant_name}</div>
                    <div className="font-light text-xs">{formatPrice(variant.price)}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 數量和加入購物車（僅可預訂的商品才顯示） */}
          {!isDisplayOnly && (
            <div className="flex flex-col sm:flex-row gap-2 sm:gap-3 items-stretch">
              {/* 數量選擇 */}
              <div className="flex items-center border border-moon-border">
                <button
                  aria-label={`減少 ${item.name} 數量`}
                  onClick={() => setQuantity(Math.max(1, quantity - 1))}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center p-3 hover:bg-moon-border transition-colors"
                >
                  <Minus size={14} className="text-moon-text" />
                </button>
                <span className="px-4 text-sm text-moon-text flex-1 text-center">{quantity}</span>
                <button
                  aria-label={`增加 ${item.name} 數量`}
                  onClick={() => setQuantity(quantity + 1)}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center p-3 hover:bg-moon-border transition-colors"
                >
                  <Plus size={14} className="text-moon-text" />
                </button>
              </div>

              {/* 加入購物車按鈕 */}
              <button
                onClick={handleAddToCart}
                disabled={added}
                className={`w-full sm:flex-1 py-3 text-xs sm:text-sm tracking-widest transition-colors ${added
                  ? 'bg-green-500/20 text-green-400 border border-green-500/40 animate-added-pop'
                  : 'shop-cta'
                  }`}
              >
                {added ? '✓ 已加入購物車' : `加入購物車 ${selectedVariant?.price ? formatPrice(selectedVariant.price * quantity) : ''}`}
              </button>
            </div>
          )}

          {/* MBTI 推薦理由 */}
          {item.recommended && item.reason && (
            <div className="mt-3 pt-3 border-t border-moon-border/30">
              <p className="text-xs text-moon-accent/80 italic text-center">
                {item.reason}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
