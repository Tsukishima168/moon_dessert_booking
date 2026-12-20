import { shareMetadata } from '@/lib/share-metadata';
import type { Metadata } from 'next';
import Link from 'next/link';
import Eyebrow from '@/components/ui/Eyebrow';
import SectionHeading from '@/components/ui/SectionHeading';

export const metadata: Metadata = {
  title: '門市資訊',
  description:
    '月島甜點門市資訊：台南市安南區本原街一段 97 巷 168 號，果菜市場周邊。週一公休；週二至五 13:00–18:00；週六 11:00–19:00；週日 11:00–18:00。',
  alternates: { canonical: '/location' },
  ...shareMetadata({
    title: '門市資訊 | MOON MOON 月島甜點',
    description: '台南市安南區本原街一段 97 巷 168 號，果菜市場周邊。週一公休；週二至五 13:00–18:00；週六 11:00–19:00；週日 11:00–18:00。',
    url: 'https://shop.kiwimu.com/location',
  }),
};

const GOOGLE_MAPS_QUERY = encodeURIComponent('台南市安南區本原街一段97巷168號 月島甜點');

export default function LocationPage() {
  return (
    <div className="min-h-screen bg-moon-black">
      {/* Hero */}
      <section className="border-b border-moon-border">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 brand-section text-center">
          <div className="flex justify-center mb-6">
            <Eyebrow bordered>LOCATION · 門市資訊</Eyebrow>
          </div>
          <h1 className="brand-display text-2xl sm:text-3xl lg:text-4xl mb-6 leading-snug sm:leading-9 lg:leading-10">
            安南區・本原街，
            <br className="hidden sm:block" />
            果菜市場邊上的甜點工作室。
          </h1>
          <p className="brand-body text-sm sm:text-base text-moon-text/90 max-w-2xl mx-auto">
            這裡不是觀光大街，而是日常會經過的地方——就像甜點本來該有的位置。
          </p>
        </div>
      </section>

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* 地址與時間 */}
        <section className="brand-section">
          <SectionHeading className="mb-8 sm:mb-12" title="地址與營業時間" />
          <div className="space-y-4 max-w-2xl mx-auto text-center">
            <p className="brand-body text-sm sm:text-base text-moon-text">
              台南市安南區本原街一段 97 巷 168 號（709 台南市，果菜市場周邊）
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-muted/90">
              週一公休；週二至五 13:00–18:00；週六 11:00–19:00；週日 11:00–18:00
              <br />
              臨時營業異動請看<a href="https://www.instagram.com/moon_moon_dessert/" target="_blank" rel="noopener noreferrer" className="text-moon-accent underline underline-offset-4 hover:text-moon-text transition-colors">月島 Instagram 公告</a>；已預訂的取貨日期與時段以訂單內容為準
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-text">
              電話：<a href="tel:062475468" className="text-moon-accent underline underline-offset-4 hover:text-moon-text transition-colors">06-247-5468</a>
            </p>
            <p className="brand-body text-sm sm:text-base text-moon-gold">
              來店前需要確認位置或取貨安排，請透過 LINE 官方帳號 @kiwimu 聯繫我們。
            </p>
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${GOOGLE_MAPS_QUERY}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-xs sm:text-sm tracking-[0.2em] text-moon-accent underline underline-offset-4 hover:text-moon-text transition-colors"
            >
              在 Google 地圖開啟 ↗
            </a>
          </div>
        </section>

        {/* 自取時段 */}
        <section className="brand-section border-t border-moon-border/40">
          <SectionHeading className="mb-8 sm:mb-12" title="自取時段" subtitle="依門市營業時間安排" />
          <p className="brand-body text-sm sm:text-base text-moon-muted max-w-2xl mx-auto text-center">
            週二至五 13:00–18:00；週六 11:00–19:00；週日 11:00–18:00；週一公休。實際可選的日期與時段以結帳頁為準，請依訂單內容到店。如需提早、延後或變更取貨安排，請先透過 LINE 確認。
          </p>
        </section>

        {/* CTA */}
        <section className="brand-section border-t border-moon-border/40 text-center">
          <p className="brand-body text-base sm:text-lg text-moon-text mb-6">
            想直接預訂再來取貨？
          </p>
          <Link
            href="/"
            className="inline-block shop-cta px-8 py-4 text-xs sm:text-sm tracking-[0.3em] transition-colors"
          >
            直接預訂本季甜點
          </Link>
        </section>
      </div>
    </div>
  );
}
