import { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
    const baseUrl = 'https://shop.kiwimu.com';

    return {
        rules: [
            {
                userAgent: '*',
                allow: [
                    '/',
                    '/about',
                    '/faq',
                    '/shipping',
                    '/refund',
                    '/location',
                    '/terms',
                    '/privacy',
                    '/product/',
                    '/llms.txt',
                ],
                disallow: [
                    '/api/',
                    '/admin/',
                    '/auth/',
                    '/account/',
                    '/checkout/',
                    '/order/',
                    // 只擋敏感參數。不要用 '/*?*'：會連追蹤連結（?from=）和商品圖 /_next/image?url= 一起擋掉。
                    '/*?*token=',
                    '/*?*access_token=',
                    '/*?*refresh_token=',
                    '/*?*id_token=',
                    '/*?*code=',
                    '/*?*state=',
                    '/*?*orderId=',
                    '/*?*transactionId=',
                    '/*?*email=',
                ],
            },
        ],
        sitemap: `${baseUrl}/sitemap.xml`,
        host: baseUrl,
    };
}
