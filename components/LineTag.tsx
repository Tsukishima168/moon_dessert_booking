'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { trackLinePageView } from '@/lib/line-tag';

export default function LineTag() {
  const pathname = usePathname();

  useEffect(() => {
    trackLinePageView();
  }, [pathname]);

  return null;
}
