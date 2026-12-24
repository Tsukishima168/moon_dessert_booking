'use client';

import { useEffect, useState } from 'react';
import { pickupTimeLabel } from '@/src/lib/order-scope';

interface UnpaidHold {
    order_id: string;
    checkout_site: 'map' | 'shop';
    customer_name: string;
    phone: string;
    email: string | null;
    pickup_time: string;
    delivery_method: string;
    final_price: number | null;
    total_price: number;
    created_at: string;
    updated_at: string | null;
}

export function waitedLabel(createdAt: string, now: number = Date.now()): string {
    const hours = Math.floor((now - Date.parse(createdAt)) / 3_600_000);
    if (!Number.isFinite(hours)) return '時間不明';
    if (hours < 1) return '不到 1 小時';
    return hours < 24 ? `${hours} 小時` : `${Math.floor(hours / 24)} 天 ${hours % 24} 小時`;
}

/** 佔用名額的未付款單：逐張確認後取消，釋放當天名額。 */
export default function UnpaidHolds({ onCancelled }: { onCancelled: () => void }) {
    const [holds, setHolds] = useState<UnpaidHold[] | null>(null);
    const [hasMore, setHasMore] = useState(false);
    const [error, setError] = useState('');
    const [cancelling, setCancelling] = useState<string | null>(null);

    const load = async () => {
        try {
            const response = await fetch('/api/admin/orders/unpaid');
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) throw new Error('load failed');
            setHolds(result.data);
            setHasMore(Boolean(result.hasMore));
            setError('');
        } catch {
            setHolds(null);
            setError('未付款訂單讀取失敗，這不代表沒有未付款單。');
        }
    };

    useEffect(() => {
        void load();
    }, []);

    const cancel = async (hold: UnpaidHold) => {
        const mail = hold.email ? '取消後會立刻寄取消通知信給客人。' : '這張單沒有 Email，請自行通知客人。';
        if (!window.confirm(`確定取消 ${hold.customer_name} 的訂單 ${hold.order_id}？\n請先核對試算表，確認客人真的還沒付款。\n${mail}`)) return;
        setCancelling(hold.order_id);
        try {
            const response = await fetch(`/api/admin/orders/${encodeURIComponent(hold.order_id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'cancelled', expected_updated_at: hold.updated_at ?? null }),
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) window.alert(result?.message || '取消失敗，訂單沒有變更。');
            else {
                const failed = Object.entries(result.notification?.channels ?? {})
                    .filter(([, channel]) => (channel as { state: string }).state === 'failed')
                    .map(([key]) => key);
                if (failed.length) window.alert(`訂單已取消，但 ${failed.join('、')} 通知失敗，請自行告知客人。`);
                onCancelled();
            }
        } catch {
            window.alert('無法確認取消結果，請核對訂單。');
        } finally {
            setCancelling(null);
            await load();
        }
    };

    return (
        <section className="border border-moon-border bg-moon-dark/70 p-6">
            <div className="flex items-center justify-between gap-3 mb-2">
                <h3 className="text-sm tracking-wider text-moon-text">佔用名額的未付款單{holds ? `（${holds.length}${hasMore ? '+' : ''}）` : ''}</h3>
                <button onClick={load} className="border border-moon-border px-3 py-1.5 text-xs text-moon-muted hover:border-moon-muted">重新整理</button>
            </div>
            <p className="text-xs text-moon-muted mb-4">今天起取貨、網站狀態仍是待付款的訂單。付款以試算表為準，取消前請先核對。</p>
            {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            {!error && !holds && <p className="text-sm text-moon-muted">讀取中…</p>}
            {holds?.length === 0 && <p className="text-sm text-moon-muted">目前沒有未付款單佔用名額。</p>}
            {!!holds?.length && (
                <ul className="divide-y divide-moon-border/50">
                    {holds.map(hold => (
                        <li key={hold.order_id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                            <div className="space-y-0.5 min-w-0">
                                <a href={`/admin/orders/${encodeURIComponent(hold.order_id)}`} className="font-mono text-moon-accent underline break-all">
                                    {hold.checkout_site === 'map' ? '地圖' : '商城'} · {hold.order_id}
                                </a>
                                <p className="text-moon-text">{hold.customer_name} · {hold.phone} · ${hold.final_price ?? hold.total_price}</p>
                                <p className="text-moon-muted">
                                    {hold.delivery_method === 'delivery' ? '到貨' : '取貨'}：{pickupTimeLabel(hold.checkout_site, hold.pickup_time)} · 已等 <span className="text-yellow-400">{waitedLabel(hold.created_at)}</span>
                                </p>
                            </div>
                            <button
                                onClick={() => cancel(hold)}
                                disabled={cancelling !== null}
                                className="shrink-0 border border-red-500/40 px-3 py-2 text-red-400 hover:bg-red-500/10 disabled:opacity-60"
                            >
                                {cancelling === hold.order_id ? '取消中…' : '取消並釋放名額'}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {hasMore && <p className="mt-3 text-xs text-moon-muted">只顯示取貨日最近的 {holds?.length} 張。</p>}
        </section>
    );
}
