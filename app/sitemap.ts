import { MetadataRoute } from 'next';
import { getMenuItems } from '@/lib/supabase';
import pageDates from '@/lib/page-dates.json';

// 每小時重算一次，後台上架或下架商品不用等重新部署。
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const baseUrl = 'https://shop.kiwimu.com';
    // 說明頁的 lastmod 由 scripts/page-dates.mjs 在建置時算出（內容真的有改才會變）。
    // 首頁與商品的內容來自資料庫，沒有可信的修改時間，不提供 lastmod。
    const staticEntries: MetadataRoute.Sitemap = [
        {
            url: baseUrl,
            changeFrequency: 'weekly' as const,
            priority: 1.0,
        },
        {
            url: `${baseUrl}/about`,
            lastModified: pageDates['/about'].date,
            changeFrequency: 'monthly' as const,
            priority: 0.8,
        },
        {
            url: `${baseUrl}/faq`,
            lastModified: pageDates['/faq'].date,
            changeFrequency: 'monthly' as const,
            priority: 0.7,
        },
        {
            url: `${baseUrl}/shipping`,
            lastModified: pageDates['/shipping'].date,
            changeFrequency: 'monthly' as const,
            priority: 0.7,
        },
        {
            url: `${baseUrl}/refund`,
            lastModified: pageDates['/refund'].date,
            changeFrequency: 'monthly' as const,
            priority: 0.6,
        },
        {
            url: `${baseUrl}/location`,
            lastModified: pageDates['/location'].date,
            changeFrequency: 'monthly' as const,
            priority: 0.7,
        },
        {
            url: `${baseUrl}/terms`,
            lastModified: pageDates['/terms'].date,
            changeFrequency: 'yearly' as const,
            priority: 0.3,
        },
        {
            url: `${baseUrl}/privacy`,
            lastModified: pageDates['/privacy'].date,
            changeFrequency: 'yearly' as const,
            priority: 0.3,
        },
    ];

    // 動態收錄可售商品詳情頁（P0-1）：slug 優先，缺 slug 用 id。
    // 建置或本機讀不到資料庫時只回靜態頁，不讓整份 sitemap 掛掉。
    // 上線後每小時重算時讀不到就丟錯，Next 會繼續用上一份，商品網址不會暫時消失。
    let productEntries: MetadataRoute.Sitemap = [];
    try {
        const menuItems = await getMenuItems();
        productEntries = menuItems
            .filter((item) => item.is_available && item.variants.length > 0)
            .map((item) => ({
                url: `${baseUrl}/product/${item.slug || item.id}`,
                changeFrequency: 'weekly' as const,
                priority: 0.6,
            }));
    } catch (error) {
        console.error('sitemap: 讀取商品資料錯誤:', error);
        if (process.env.NODE_ENV === 'production' && process.env.NEXT_PHASE !== 'phase-production-build') throw error;
    }

    return [...staticEntries, ...productEntries];
}
