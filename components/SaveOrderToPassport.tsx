'use client';

import { useState } from 'react';
import { getResolvedUser, getServerSessionUser } from '@/lib/client-auth';
import { trackShopEvent } from '@/lib/shop-analytics';
import { openPassportLogin } from '@/src/lib/auth-storage';

/** 訪客下單後，登入把這筆訂單存進護照。訂單憑證在 httpOnly cookie，這裡只需要訂單編號。 */
export default function SaveOrderToPassport({ orderId, pickup, onSaved }: { orderId: string; pickup: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const save = async () => {
    try {
      const response = await fetch('/api/order/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || '暫時無法存入，請稍後再試。');
      trackShopEvent('order_claim', { result: 'success' });
      onSaved();
    } catch (error) {
      trackShopEvent('order_claim', { result: 'failed' });
      setMessage(error instanceof TypeError ? '網路不穩，請再試一次。' : (error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setMessage('');
    const member = await getServerSessionUser().catch(() => null) ?? await getResolvedUser().catch(() => null);
    if (member) return save();
    openPassportLogin({
      returnTo: window.location.href,
      intent: 'shop_checkout_login',
      onComplete: () => void save(),
      onError: () => {
        setBusy(false);
        setMessage('登入未完成，請再試一次。');
      },
    });
  };

  return (
    <div className="border border-moon-border/30 p-4 space-y-3">
      <p className="text-sm leading-relaxed text-moon-text">把這筆訂單存進護照，之後登入就查得到。{pickup && '現在存好，取貨完成後實付每滿 NT$100 累積 1 點。'}</p>
      <button type="button" onClick={() => void start()} disabled={busy}
        className="flex min-h-11 w-full items-center justify-center border border-moon-border text-sm text-moon-text transition-colors hover:border-moon-accent disabled:opacity-60">
        {busy ? '處理中…' : '登入並存進護照'}
      </button>
      {message && <p role="alert" className="text-xs leading-relaxed text-moon-muted">{message}</p>}
    </div>
  );
}
