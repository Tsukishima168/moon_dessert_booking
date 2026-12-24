'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { XCircle } from 'lucide-react';
import Link from 'next/link';

const REASON_MAP: Record<string, string> = {
  missing_params: '付款資訊不完整，請重新嘗試。',
  order_not_found: '找不到對應訂單，請聯繫月島甜點確認。',
  confirm_failed: 'LINE Pay 確認付款失敗，請重新嘗試或改用其他付款方式。',
  payment_not_verified: '這筆訂單的付款尚未完成確認，請稍後再試或聯繫月島甜點。',
  transaction_mismatch: '付款交易與訂單資訊不一致，請聯繫月島甜點確認。',
  order_update_failed: '付款已完成，但系統尚未成功更新訂單，請聯繫月島甜點協助處理。',
  link_expired: '這個訂單連結已過期或無效（與付款結果無關）。請登入會員中心查看訂單，或聯繫月島甜點確認。',
  server_error: '系統發生錯誤，請稍後再試或聯繫月島甜點。',
};

function ErrorContent() {
  const searchParams = useSearchParams();
  const reason = searchParams?.get('reason') ?? 'server_error';
  const code = searchParams?.get('code');
  const message = REASON_MAP[reason] ?? REASON_MAP.server_error;

  return (
    <div className="min-h-screen bg-moon-black flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <XCircle className="w-12 h-12 shop-status-error mx-auto" />
          <h2 className="brand-title text-xl">付款狀態需要確認</h2>
          <p className="brand-eyebrow">PAYMENT STATUS</p>
        </div>

        <div className="border border-red-400/20 p-5 space-y-3 bg-red-400/5">
          <p className="text-sm leading-relaxed text-moon-text">{message}</p>
          <p className="text-sm leading-relaxed text-moon-muted">若 LINE Pay 已顯示扣款成功，請先確認訂單狀態或聯繫我們，避免重複付款。</p>
          {code && (
            <p className="text-xs text-moon-muted">錯誤代碼：{code}</p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Link
            href="/checkout"
            className="flex min-h-11 items-center justify-center border border-moon-border text-moon-text py-3 text-xs tracking-widest hover:border-moon-accent hover:text-moon-accent transition-colors"
          >
            返回結帳頁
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

export default function OrderErrorPage() {
  return (
    // 網址參數在瀏覽器才讀得到；先佔住一整個畫面高，頁尾才不會載入後往下跳
    <Suspense fallback={<div className="min-h-screen bg-moon-black" />}>
      <ErrorContent />
    </Suspense>
  );
}
