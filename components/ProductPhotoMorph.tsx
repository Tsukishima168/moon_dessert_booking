'use client';

import { ViewTransition, useState } from 'react';
import Image from 'next/image';

// 記住剛點的縮圖：進商品頁時先墊在大圖底下，大圖還沒載完也不會閃一塊灰。
let lastThumb: { id: string; src: string } | null = null;

const transitionName = (id: string) => `dessert-photo-${id.replace(/[^\w-]/g, '_')}`;

interface PhotoProps {
  id: string;
  src: string;
  alt: string;
  sizes: string;
}

export function ProductThumbPhoto({ id, src, alt, sizes }: PhotoProps) {
  return (
    <ViewTransition name={transitionName(id)} share="dessert-photo" default="none">
      <span className="shop-photo-frame">
        <Image src={src} alt={alt} fill sizes={sizes} className="object-cover" />
      </span>
    </ViewTransition>
  );
}

export function rememberThumb(id: string, link: HTMLElement) {
  const src = link.querySelector('img')?.currentSrc;
  if (src) lastThumb = { id, src };
}

export function ProductHeroPhoto({ id, src, alt, sizes }: PhotoProps) {
  const [thumb] = useState(() => (lastThumb?.id === id ? lastThumb.src : null));
  return (
    <ViewTransition name={transitionName(id)} share="dessert-photo" default="none">
      <div
        className="relative aspect-square w-full bg-moon-gray bg-cover bg-center overflow-hidden"
        style={thumb ? { backgroundImage: `url(${JSON.stringify(thumb)})` } : undefined}
      >
        <Image src={src} alt={alt} fill className="object-cover" sizes={sizes} priority />
      </div>
    </ViewTransition>
  );
}
