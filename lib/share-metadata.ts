import type { Metadata } from 'next';

export const shopLogo = 'https://res.cloudinary.com/dvizdsv4m/image/upload/v1768743629/Dessert-Chinese_u8uoxt.png';

// Next replaces nested metadata at the page boundary. Keep both cards page-specific.
export function shareMetadata({ title, description, url, image }: {
  title: string;
  description: string;
  url: string;
  image?: string | null;
}): Pick<Metadata, 'openGraph' | 'twitter'> {
  const siteName = 'MOON MOON 月島甜點';
  const photo = image?.trim();
  const images = photo
    ? [{ url: photo, alt: title }]
    : [{ url: shopLogo, alt: siteName, width: 2174, height: 312 }];
  return {
    openGraph: { type: 'article', locale: 'zh_TW', siteName, title, description, url, images },
    twitter: { card: photo ? 'summary_large_image' : 'summary', title, description, images },
  };
}
