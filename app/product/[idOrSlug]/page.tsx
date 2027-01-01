import { shareMetadata } from '@/lib/share-metadata';
import { productCategoryLabel } from '@/lib/product-copy';
import type { Metadata } from 'next';
import Image from 'next/image';
import { ProductHeroPhoto } from '@/components/ProductPhotoMorph';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import Eyebrow from '@/components/ui/Eyebrow';
import SectionHeading from '@/components/ui/SectionHeading';
import ProductNotice from '@/components/ProductNotice';
import ProductPageActions from '@/components/ProductPageActions';
import ProductViewTracker from '@/components/ProductViewTracker';
import { getMenuItemBySlugOrId } from '@/lib/supabase';
import type { MenuItemWithVariants } from '@/lib/supabase';
import { getDeliveryTypeLabel, isPickupOnlyItem } from '@/lib/delivery-type';
import { getOrderableVariants, isOrderablePrice, isStoreOnlyCategory } from '@/lib/orderable';
import { getDeliverySettings } from '@/src/services/settings.service';
import { formatPrice } from '@/lib/format-price';

// 商品資料（含價格/庫存）可能隨時變動，不做靜態快取，每次請求即時查詢。
export const dynamic = 'force-dynamic';

const SITE_URL = 'https://shop.kiwimu.com';
const SITE_NAME = 'MOON MOON 月島甜點';
const getProduct = cache(getMenuItemBySlugOrId);

interface ProductPageParams {
  params: Promise<{ idOrSlug: string }>;
}

// 只計入可線上訂購（價格 > 0）的規格；沒有時回傳 null＝門市限定，不顯示 $0。
function getMinPrice(item: MenuItemWithVariants): number | null {
  const variants = getOrderableVariants(item.variants);
  if (variants.length > 0) return Math.min(...variants.map((v) => v.price));
  if (item.variants.length === 0 && isOrderablePrice(item.price)) return item.price;
  return null;
}

function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export async function generateMetadata({ params }: ProductPageParams): Promise<Metadata> {
  const { idOrSlug } = await params;
  const item = await getProduct(idOrSlug);

  if (!item) {
    return { title: '找不到商品' };
  }

  const rawDescription = item.tagline?.trim() || item.description?.trim() || `${item.name}｜查看月島甜點的商品規格與供應資訊，取貨安排以訂購頁面為準。`;
  const description = rawDescription.length > 120
    ? `${rawDescription.slice(0, 120)}…`
    : rawDescription;
  const canonicalSlug = item.slug || item.id;
  const url = `${SITE_URL}/product/${canonicalSlug}`;

  return {
    title: item.name,
    description,
    alternates: { canonical: `/product/${canonicalSlug}` },
    ...shareMetadata({
      title: `${item.name} | ${SITE_NAME}`,
      description,
      url,
      image: item.image_url?.trim() || item.gallery_urls?.find(photo => photo?.trim()),
    }),
  };
}

export default async function ProductPage({ params }: ProductPageParams) {
  const { idOrSlug } = await params;
  // 商品與宅配設定並行讀取；getDeliverySettings 讀取失敗時回預設（開放），不會 reject。
  const [item, deliverySettings] = await Promise.all([
    getProduct(idOrSlug),
    getDeliverySettings(),
  ]);

  if (!item) {
    notFound();
  }

  const galleryImages = Array.from(new Set(
    [item.image_url, ...(item.gallery_urls ?? [])]
      .filter((url): url is string => Boolean(url))
  ));

  const minPrice = getMinPrice(item);
  // 宅配總開關關閉時（結帳頁宅配是「暫停開放」），不標「可宅配」。讀取失敗時沿用服務層預設（開放）。
  const deliveryLabel = getDeliveryTypeLabel(item.delivery_type, item.category, deliverySettings.delivery_available);
  const isPickupOnly = isPickupOnlyItem(item.delivery_type, item.category);
  const canonicalSlug = item.slug || item.id;
  const productUrl = `${SITE_URL}/product/${canonicalSlug}`;

  const hasSpecs = Boolean(
    item.size_info ||
    item.included_items ||
    item.storage_info ||
    (item.ingredients && item.ingredients.length > 0) ||
    (item.allergens && item.allergens.length > 0)
  );

  const orderableVariantCount = getOrderableVariants(item.variants).length;
  const isStoreSupplied = isStoreOnlyCategory(item.category);
  const availability = !item.is_available || orderableVariantCount === 0
    ? 'https://schema.org/OutOfStock'
    : isStoreSupplied
      ? 'https://schema.org/InStoreOnly'
      : 'https://schema.org/InStock';

  const categoryDisplayName = productCategoryLabel(item.category, item.category);
  const effectiveLeadDays =
    typeof item.lead_time_days === 'number' && Number.isInteger(item.lead_time_days) && item.lead_time_days > 0
      ? item.lead_time_days
      : 3;

  const productFaqs = [
    {
      question: `「${item.name}」需要提前幾天預訂？怎麼取貨？`,
      answer: isStoreSupplied
        ? '此品項僅於台南市安南區本原街一段97巷168號門市現場供應，不開放線上預訂。營業時間：週一公休，週二至五 13:00–18:00，週六 11:00–19:00，週日 11:00–18:00。'
        : `目前線上預訂最快 ${effectiveLeadDays} 天後可取貨（不含公休與額滿日），取貨地點為台南市安南區本原街一段97巷168號（果菜市場後面），實際可選日期與時段以結帳頁為準。`,
    },
    {
      question: `「${item.name}」可以宅配或門市自取嗎？`,
      answer: isStoreSupplied
        ? '僅供店內現場飲用／外帶，未提供宅配。'
        : isPickupOnly
          ? '此品項目前僅提供台南門市自取，無法宅配。詳細配送規範請見「取貨與配送」頁。'
          : deliverySettings.delivery_available
            ? '提供台南門市自取，並支援依結帳頁開放時段安排宅配；實際配送規則與運費請見「取貨與配送」頁。'
            : '目前以台南門市自取為主，宅配服務依結帳頁與「取貨與配送」頁最新公告為準。',
    },
    {
      question: `想確認「${item.name}」的過敏原、保存方式或退換貨規定？`,
      answer: [
        item.storage_info ? `保存方式：${item.storage_info}。` : null,
        item.allergens && item.allergens.length > 0 ? `已知過敏原：${item.allergens.join('、')}。` : null,
        '若需進一步確認過敏原、客製或取貨異動，請加 LINE 官方帳號 @kiwimu 詢問；退換貨規則請參閱本站「退換貨說明」頁。',
      ]
        .filter(Boolean)
        .join(''),
    },
  ];

  const productSchema = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Product',
        '@id': `${productUrl}#product`,
        name: item.name,
        ...(galleryImages.length > 0 ? { image: galleryImages } : {}),
        ...(item.description ? { description: item.description } : {}),
        ...(item.size_info ? { size: item.size_info } : {}),
        category: categoryDisplayName,
        brand: { '@type': 'Brand', name: SITE_NAME },
        // 門市限定（沒有可線上訂購的價格）不輸出 offers，避免搜尋結果出現 $0。
        ...(minPrice !== null ? {
          offers: {
            '@type': 'Offer',
            url: productUrl,
            price: minPrice,
            priceCurrency: 'TWD',
            availability,
            ...(item.available_until ? { priceValidUntil: item.available_until.slice(0, 10) } : {}),
          },
        } : {}),
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${productUrl}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '月島甜點預訂', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: categoryDisplayName, item: `${SITE_URL}/#category-${item.category}` },
          { '@type': 'ListItem', position: 3, name: item.name, item: productUrl },
        ],
      },
      {
        '@type': 'FAQPage',
        '@id': `${productUrl}#faq`,
        mainEntity: productFaqs.map((faq) => ({
          '@type': 'Question',
          name: faq.question,
          acceptedAnswer: { '@type': 'Answer', text: faq.answer },
        })),
      },
    ],
  };

  return (
    <div className="shop-product min-h-screen bg-moon-black">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(productSchema) }}
      />
      <ProductViewTracker itemId={item.id} itemName={item.name} price={minPrice ?? 0} variants={item.variants.filter(variant => isOrderablePrice(variant.price))} />

      {/* 商品主資訊 */}
      <section className="border-b border-moon-border">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 brand-section">
          <div className="grid md:grid-cols-2 gap-8 lg:gap-12 items-start">
            {/* 圖片區 */}
            {galleryImages.length > 0 && (
              <div className="space-y-3">
                <ProductHeroPhoto id={item.id} src={galleryImages[0]} alt={item.name} sizes="(max-width: 768px) 100vw, 50vw" />
                {galleryImages.length > 1 && (
                  <div className="grid grid-cols-4 gap-2">
                    {galleryImages.slice(1).map((url, i) => (
                      <div key={`${url}-${i}`} className="relative aspect-square bg-moon-gray overflow-hidden">
                        <Image
                          src={url}
                          alt={`${item.name} ${i + 2}`}
                          fill
                          className="object-cover"
                          sizes="120px"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 文字/購買區 */}
            <div className={galleryImages.length > 0 ? '' : 'md:col-span-2 max-w-2xl'}>
              {item.category && (
                <Eyebrow bordered className="mb-4">
                  {productCategoryLabel(item.category)}
                </Eyebrow>
              )}

              <h1 className="brand-display text-2xl sm:text-3xl mb-2 leading-snug sm:leading-9">
                {item.name}
              </h1>

              {item.tagline && (
                <p className="brand-body text-sm sm:text-base text-moon-muted/90 mb-4">
                  {item.tagline}
                </p>
              )}

              {deliveryLabel && (
                <span
                  className={`inline-block text-xs tracking-widest px-3 py-1 mb-4 border ${isPickupOnly
                      ? 'border-moon-gold text-moon-gold'
                      : 'border-moon-border/60 text-moon-muted'
                    }`}
                >
                  {deliveryLabel}
                </span>
              )}

              <div className="text-xl sm:text-2xl text-moon-accent font-light mb-6">
                {minPrice === null ? (
                  <span className="text-base sm:text-lg">{isStoreSupplied ? '門市供應' : '門市限定'}</span>
                ) : (
                  <>
                    {formatPrice(minPrice)}
                    {orderableVariantCount > 1 && (
                      <span className="text-xs text-moon-muted ml-2">起</span>
                    )}
                  </>
                )}
              </div>

              {item.description && (
                <p className="brand-body text-sm text-moon-muted/90 mb-6 leading-relaxed">
                  {item.description}
                </p>
              )}

              <ProductPageActions
                item={{
                  id: item.id,
                  name: item.name,
                  image_url: item.image_url,
                  is_available: item.is_available,
                  variants: item.variants,
                  category: item.category,
                }}
              />

              <div className="mt-6">
                <ProductNotice leadTimeDays={item.lead_time_days} />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 規格區 */}
      {hasSpecs && (
        <section className="border-b border-moon-border/40">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 brand-section">
            <SectionHeading className="mb-8 sm:mb-12" title="商品規格" />
            <div className="max-w-2xl mx-auto space-y-5">
              {item.size_info && (
                <div>
                  <span className="text-xs text-moon-muted tracking-widest">尺寸/份量</span>
                  <p className="brand-body text-sm text-moon-text mt-1">{item.size_info}</p>
                </div>
              )}
              {item.included_items && (
                <div>
                  <span className="text-xs text-moon-muted tracking-widest">附贈</span>
                  <p className="brand-body text-sm text-moon-text mt-1">{item.included_items}</p>
                </div>
              )}
              {item.storage_info && (
                <div>
                  <span className="text-xs text-moon-muted tracking-widest">保存方式</span>
                  <p className="brand-body text-sm text-moon-text mt-1">{item.storage_info}</p>
                </div>
              )}
              {item.ingredients && item.ingredients.length > 0 && (
                <div>
                  <span className="text-xs text-moon-muted tracking-widest">成分</span>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {item.ingredients.map((ingredient) => (
                      <span
                        key={ingredient}
                        className="text-xs border border-moon-border/60 text-moon-muted px-2 py-1"
                      >
                        {ingredient}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {item.allergens && item.allergens.length > 0 && (
                <div>
                  <span className="text-xs text-moon-muted tracking-widest">過敏原</span>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {item.allergens.map((allergen) => (
                      <span
                        key={allergen}
                        className="text-xs border border-moon-gold/60 text-moon-gold px-2 py-1"
                      >
                        {allergen}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 商品常見問題（與 FAQPage JSON-LD 同步，僅寫已確認事實） */}
      <section className="border-b border-moon-border/40">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 brand-section">
          <SectionHeading className="mb-8 sm:mb-10" title="預訂與取貨常見問題" />
          <div className="max-w-2xl mx-auto space-y-3">
            {productFaqs.map((faq) => (
              <details
                key={faq.question}
                className="border border-moon-border/60 bg-moon-dark/40 px-5 open:pb-4"
              >
                <summary className="cursor-pointer py-4 text-sm font-medium text-moon-text leading-relaxed">
                  {faq.question}
                </summary>
                <p className="brand-body text-sm text-moon-muted leading-relaxed">
                  {faq.answer}
                </p>
              </details>
            ))}
            <p className="text-sm text-moon-muted flex flex-wrap gap-x-5">
              <Link href="/shipping" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-moon-accent">取貨與配送說明</Link>
              <Link href="/refund" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-moon-accent">退換貨說明</Link>
              <Link href="/faq" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-moon-accent">全部常見問題</Link>
              <a
                href="https://line.me/R/ti/p/%40kiwimu"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-moon-accent"
              >
                LINE@ @kiwimu 詢問
              </a>
            </p>
          </div>
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 text-center">
        <Link
          href="/"
          className="text-xs text-moon-muted tracking-widest hover:text-moon-accent transition-colors"
        >
          ← 回全部商品
        </Link>
      </div>
    </div>
  );
}
