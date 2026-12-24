'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { XCircle } from 'lucide-react';
import Link from 'next/link';

function CancelContent() {
  const searchParams = useSearchParams();
  const orderId = searchParams?.get('orderId');

  return (
    <div className="min-h-screen bg-moon-black flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <XCircle className="w-12 h-12 text-moon-muted mx-auto" />
          <h2 className="brand-title text-xl">已取消付款</h2>
          <p className="brand-eyebrow">PAYMENT CANCELLED</p>
        </div>

        <div className="border border-moon-border/30 p-5 space-y-3 bg-moon-dark/40">
          {orderId && (
            <div className="flex justify-between text-sm">
              <span className="text-moon-muted">訂單編號</span>
              <span className="text-moon-accent font-mono tracking-widest">{orderId}</span>
            </div>
          )}
          <p className="text-xs text-moon-muted">
            您已取消 LINE Pay 付款。訂單仍保留，若需完成付款請重新結帳或聯繫我們。
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Link
            href="/checkout"
            className="flex min-h-11 items-center justify-center border border-moon-border text-moon-text py-3 text-xs tracking-widest hover:border-moon-accent hover:text-moon-accent transition-colors"
          >
            返回結帳重新付款
          </Link>
          <a
            href="https://line.me/R/ti/p/%40kiwimu"
            className="flex items-center justify-center min-h-11 text-center text-xs tracking-widest text-moon-text border border-moon-border py-3 hover:border-moon-accent hover:text-moon-accent transition-colors"
          >
            聯繫月島甜點
          </a>
        </div>
      </div>
    </div>
  );
}

export default function OrderCancelPage() {
  return (
    // 網址參數在瀏覽器才讀得到；先佔住一整個畫面高，頁尾才不會載入後往下跳
    <Suspense fallback={<div className="min-h-screen bg-moon-black" />}>
      <CancelContent />
    </Suspense>
  );
}
