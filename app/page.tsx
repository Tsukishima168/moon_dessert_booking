import { Suspense } from 'react';
import HomePageClient from '@/components/HomePageClient';
import { getCategories, getMenuItems } from '@/lib/supabase';
import type { MenuCategory, MenuItemWithVariants } from '@/lib/supabase';
import { getDeliverySettings } from '@/src/services/settings.service';

// 商品供應與價格會即時異動，每次請求由伺服器端直接預抓菜單、分類與宅配設定，
// 避免首屏空白骨架與三段客戶端請求瀑布，同時讓搜尋引擎與 AI 爬蟲直接讀到完整商品清單。
export const dynamic = 'force-dynamic';

interface HomePageProps {
  searchParams: Promise<{ mbti?: string | string[] }>;
}

function readSingleParam(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim() || null;
  return null;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  const mbtiType = readSingleParam(params?.mbti);

  const [menuResult, categoriesResult, deliveryResult] = await Promise.allSettled([
    getMenuItems(mbtiType || undefined),
    getCategories(),
    getDeliverySettings(),
  ]);

  const menuOk = menuResult.status === 'fulfilled' && Array.isArray(menuResult.value);
  const categoriesOk = categoriesResult.status === 'fulfilled' && Array.isArray(categoriesResult.value);
  const serverLoaded = menuOk && categoriesOk;

  const initialMenuItems: MenuItemWithVariants[] = menuOk ? menuResult.value : [];
  const initialCategories: MenuCategory[] = categoriesOk ? categoriesResult.value : [];
  const initialDeliveryAvailable =
    deliveryResult.status === 'fulfilled' ? deliveryResult.value.delivery_available : false;

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-moon-black flex items-center justify-center">
          <div className="text-center">
            <h1 className="text-xl text-moon-text">台南安南區・月島甜點預訂</h1>
            <p className="my-4 px-4 text-moon-muted">千層蛋糕、戚風、巴斯克與提拉米蘇，可預訂本原街門市自取。</p>
            <nav aria-label="訂購資訊" className="flex flex-wrap justify-center gap-5 text-moon-text underline">
              <a href="https://map.kiwimu.com/menu">查看菜單 ↗</a>
              <a href="/location">門市交通</a>
              <a href="/faq">訂購常見問題</a>
            </nav>
            <noscript>請啟用 JavaScript 以選擇商品及完成訂購。</noscript>
          </div>
        </div>
      }
    >
      <HomePageClient
        initialMenuItems={initialMenuItems}
        initialCategories={initialCategories}
        initialDeliveryAvailable={initialDeliveryAvailable}
        initialMbtiType={mbtiType}
        serverLoaded={serverLoaded}
      />
    </Suspense>
  );
}
