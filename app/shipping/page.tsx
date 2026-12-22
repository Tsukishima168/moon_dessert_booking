import { shareMetadata } from '@/lib/share-metadata';
import type { Metadata } from 'next';
import Link from 'next/link';
import Eyebrow from '@/components/ui/Eyebrow';
import SectionHeading from '@/components/ui/SectionHeading';
import LinkifyText from '@/components/ui/LinkifyText';

export const metadata: Metadata = {
  title: '運送與取貨資訊',
  description:
    '月島甜點自取須知：自取地點與時段、可預訂日期；目前宅配暫停開放。',
  alternates: { canonical: '/shipping' },
  ...shareMetadata({
    title: '運送與取貨資訊 | MOON MOON 月島甜點',
    description: '自取須知：地點、時段、預訂前置天數；目前宅配暫停開放。',
    url: 'https://shop.kiwimu.com/shipping',
  }),
};

export default function ShippingPage() {
  return (
    <div className="min-h-screen bg-moon-black">
      {/* Hero */}
      <section className="border-b border-moon-border">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 brand-section text-center">
          <div className="flex justify-center mb-6">
            <Eyebrow bordered>SHIPPING · 運送與取貨</Eyebrow>
          </div>
          <h1 className="brand-display text-2xl sm:text-3xl lg:text-4xl mb-6 leading-snug sm:leading-9 lg:leading-10">
            本原街自取，
            <br className="hidden sm:block" />
            配送安排先確認。
          </h1>
          <p className="brand-body text-sm sm:text-base text-moon-text/90 max-w-2xl mx-auto">
            目前宅配暫停開放，僅提供門市自取；實際可選日期與時段以結帳頁當下顯示為準。
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* 自取資訊 */}
        <section className="brand-section">
          <SectionHeading className="mb-8 sm:mb-12" title="門市自取" subtitle="本原街一段 97 巷" />
          <div className="space-y-4 max-w-2xl mx-auto">
            <p className="brand-body text-sm sm:text-base text-moon-muted/90">
              自取地址：台南市安南區本原街一段 97 巷 168 號（月島甜點店，果菜市場周邊）。
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-muted/90">
              週一公休；週二至五 13:00–18:00；週六 11:00–19:00；週日 11:00–18:00。臨時營業異動請看<a href="https://www.instagram.com/moon_moon_dessert/" target="_blank" rel="noopener noreferrer" className="text-moon-accent underline underline-offset-4 hover:text-moon-text transition-colors">月島 Instagram 公告</a>。自取時段依營業時間安排，實際可選的日期與時段以結帳頁為準，請依訂單內容取貨。
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-muted/90">
              請從結帳頁可選的日期安排預訂。不同品項所需準備時間可能不同，急件請先透過 LINE 確認能否安排。
            </p>
          </div>
        </section>

        {/* 宅配資訊 */}
        <section className="brand-section border-t border-moon-border/40">
          <SectionHeading className="mb-8 sm:mb-12" title="宅配到府" subtitle="目前暫停開放" />
          <div className="space-y-4 max-w-2xl mx-auto">
            <p className="brand-body text-sm sm:text-base text-moon-muted/90">
              目前宅配暫停開放，僅提供門市自取。以下為日後恢復宅配時的說明，恢復時會於結帳頁公告。
              恢復後配送地點與到貨安排，請在下單前透過 LINE 確認。
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-muted/90">
              恢復後運費與免運門檻以結帳頁當下顯示的金額為準；若有特殊配送需求，請先聯繫我們確認。
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-gold">
              恢復後，請先提供收件縣市、區域與希望到貨日期，讓我們確認是否可以配送及相關費用。
            </p>
          </div>
        </section>

        {/* 保存與運送注意事項 */}
        <section className="brand-section border-t border-moon-border/40">
          <SectionHeading className="mb-8 sm:mb-12" title="保存與運送注意事項" />
          <div className="space-y-4 max-w-2xl mx-auto">
            <p className="brand-body text-sm sm:text-base text-moon-gold">
              <LinkifyText text="不同甜點的保存與食用方式不同。保存溫度與期限、成分與過敏原、運送方式，請私訊 LINE（https://line.me/R/ti/p/@kiwimu）詢問；取貨時也會提供說明。" />
            </p>
          </div>
        </section>

        {/* CTA */}
        <section className="brand-section border-t border-moon-border/40 text-center">
          <p className="brand-body text-base sm:text-lg text-moon-text mb-6">
            還有其他問題？先看看常見問題整理。
          </p>
          <Link
            href="/faq"
            className="inline-block shop-cta px-8 py-4 text-xs sm:text-sm tracking-[0.3em] transition-colors"
          >
            查看常見問題
          </Link>
        </section>
      </div>
    </div>
  );
}
