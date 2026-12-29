'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { trackMetaPageView } from '@/lib/meta-pixel';

export default function FacebookPixel() {
  const pathname = usePathname();

  useEffect(() => {
    trackMetaPageView();
  }, [pathname]);

  return null;
}
