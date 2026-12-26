import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
    const baseUrl = 'https://shop.kiwimu.com';

    return {
        rules: [
            {
                userAgent: ['*', 'OAI-SearchBot', 'ChatGPT-User'],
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
                    '/admin$',
                    '/admin?',
                    '/admin/',
                    '/auth$',
                    '/auth?',
                    '/auth/',
                    '/account$',
                    '/account?',
                    '/account/',
                    '/checkout$',
                    '/checkout?',
                    '/checkout/',
                    '/order$',
                    '/order?',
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
                    '/*?t=',
                    '/*?*&t=',
                ],
            },
            { userAgent: 'GPTBot', disallow: '/' },
        ],
        sitemap: `${baseUrl}/sitemap.xml`,
        host: baseUrl,
    };
}
