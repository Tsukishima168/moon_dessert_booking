'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  RefreshCw,
  ChevronRight,
} from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { PageHeader } from '@/components/shared/page-header';
import { SearchFilterBar } from '@/components/shared/search-filter-bar';
import { pickupTimeLabel } from '@/src/lib/order-scope';
import { getOrderStatusMeta, StatusBadge } from '@/components/shared/status-badge';

interface OrderItem {
  name: string;
  variant_name?: string;
  quantity: number;
  price: number;
}

interface AdminOrder {
  order_id: string;
  checkout_site: 'map' | 'shop';
  customer_name: string;
  phone: string;
  pickup_time: string;
  delivery_method?: string;
  delivery_address?: string | null;
  delivery_notes?: string | null;
  items: OrderItem[];
  final_price: number;
  total_price: number;
  status: string;
  payment_method: string | null;
  created_at: string;
}

function buildItemsSummary(items: OrderItem[]): string {
  return items
    .map(item => {
      const v = item.variant_name ? `(${item.variant_name})` : '';
      return `${item.name}${v} ×${item.quantity}`;
    })
    .join(' / ');
}

// 出貨地址與客人備註：列表就要看得到，避免漏看。
function OrderExtras({ order }: { order: AdminOrder }) {
  const notes = order.delivery_notes?.trim();
  return (
    <>
      {order.delivery_method === 'delivery' && (
        <span className="block break-words text-moon-text">宅配：{order.delivery_address || '未填地址'}</span>
      )}
      {notes && <span className="line-clamp-2 break-words text-moon-text">備註：{notes}</span>}
    </>
  );
}

function formatDate(s: string): string {
  try {
    const d = new Date(s);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch { return s; }
}

const STATUS_FILTERS = ['all', 'pending', 'paid', 'ready', 'completed', 'cancelled'] as const;

export default function AdminOrdersPage() {
  const router = useRouter();
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const [site, setSite] = useState('all');
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [revision, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  const filter = new URLSearchParams({ site, status: statusFilter }).toString();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    setOrders([]);
    fetch(`/api/admin/orders?limit=200&offset=${offset}&${filter}`, { signal: controller.signal })
      .then(res => res.json())
      .then(json => {
        if (!json.success) throw new Error();
        if (!controller.signal.aborted) {
          setOrders(json.data || []);
          setHasMore(json.hasMore);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filter, revision, offset]);

  const filtered = orders.filter(o => {
    if (!search) return true;
    const q = search.toLowerCase();
    return (
      o.order_id.toLowerCase().includes(q) ||
      o.customer_name.toLowerCase().includes(q) ||
      o.phone.includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-moon-black">
      {/* Header */}
      <header className="border-b border-moon-border bg-moon-dark sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <PageHeader
            title="訂單管理"
            description="查看、搜尋與處理目前的訂單。"
            meta="從這裡進入單筆訂單頁做細部處理。"
            className="flex-1 max-sm:[&_p]:hidden max-sm:[&_.text-xs]:hidden"
          />
          <button
            aria-label="重新載入訂單"
            onClick={() => refresh(n => n + 1)}
            disabled={loading}
            className="p-2 text-moon-muted hover:text-moon-accent transition-colors"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-4">
        <div className="flex flex-wrap items-center gap-4 text-sm text-moon-text">
          <label>訂單來源
            <select className="ml-2 bg-moon-dark border border-moon-border p-2" value={site} onChange={e => { setSite(e.target.value); setOffset(0); }}>
              <option value="all">全部來源</option>
              <option value="map">地圖 Map</option>
              <option value="shop">商城 Shop</option>
            </select>
          </label>
          <a className="underline" href={`/api/admin/orders/export?${filter}`}>依來源與狀態匯出 CSV</a>
        </div>
        <SearchFilterBar
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder="本頁搜尋訂單號 / 姓名 / 電話"
          filters={STATUS_FILTERS.map((status) => ({
            value: status,
            label: status === 'all' ? '全部' : getOrderStatusMeta(status).label,
          }))}
          activeFilter={statusFilter}
          onFilterChange={value => { setStatusFilter(value); setOffset(0); }}
        />

        {(offset > 0 || hasMore) && <nav aria-label="訂單分頁" className="flex gap-4 items-center text-sm">
          <button disabled={loading || offset === 0} onClick={() => setOffset(offset - 200)}>上一頁</button>
          <span>第 {offset / 200 + 1} 頁</span>
          <button disabled={loading || !hasMore} onClick={() => setOffset(offset + 200)}>下一頁</button>
        </nav>}
        <p className="text-xs text-moon-muted">
          本頁符合搜尋的有 <span className="text-moon-text">{filtered.length}</span> 筆
        </p>

        {/* 表格 */}
        {loading ? (
          <LoadingState text="載入訂單中..." />
        ) : failed ? (
          <p role="alert">訂單載入失敗，請重新整理或重新登入後台。</p>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="沒有符合的訂單"
            description="換個篩選條件，或清空搜尋關鍵字再試一次。"
          />
        ) : (
          <div className="border border-moon-border overflow-x-auto">
            <ul className="divide-y divide-moon-border lg:hidden">
              {filtered.map(order => (
                <li key={order.order_id}>
                  <button type="button" className="block w-full text-left space-y-2 p-4 text-sm text-moon-text"
                    onClick={() => router.push(`/admin/orders/${encodeURIComponent(order.order_id)}`)}>
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs break-all">{order.checkout_site === 'map' ? '地圖' : '商城'} · {order.order_id}</span>
                      <StatusBadge status={order.status} />
                    </span>
                    <span className="block">{order.delivery_method === 'delivery' ? '到貨' : '取貨'}　{pickupTimeLabel(order.checkout_site, order.pickup_time)}</span>
                    <span className="block break-all">{order.customer_name}　{order.phone}</span>
                    <OrderExtras order={order} />
                    <span className="flex justify-between gap-2">
                      <span className="text-moon-muted break-all">{buildItemsSummary(order.items || [])}</span>
                      <strong>${(order.final_price ?? order.total_price ?? 0).toLocaleString()}</strong>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <table className="hidden lg:table w-full text-xs min-w-[700px]">
              <thead>
                <tr className="border-b border-moon-border bg-moon-dark/60">
                  <th className="text-left px-4 py-3 text-moon-muted font-normal tracking-wider">訂單編號</th>
                  <th className="text-left px-4 py-3 text-moon-muted font-normal tracking-wider">客人</th>
                  <th className="text-left px-4 py-3 text-moon-muted font-normal tracking-wider">電話</th>
                  <th className="text-left px-4 py-3 text-moon-muted font-normal tracking-wider">取貨／到貨時間</th>
                  <th className="text-left px-4 py-3 text-moon-muted font-normal tracking-wider">品項</th>
                  <th className="text-right px-4 py-3 text-moon-muted font-normal tracking-wider">金額</th>
                  <th className="text-center px-4 py-3 text-moon-muted font-normal tracking-wider">狀態</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((order, i) => {
                  const price = order.final_price ?? order.total_price ?? 0;
                  return (
                    <tr
                      key={order.order_id}
                      onClick={() => router.push(`/admin/orders/${encodeURIComponent(order.order_id)}`)}
                      className={`border-b border-moon-border/50 hover:bg-moon-dark/50 cursor-pointer transition-colors ${
                        i % 2 === 0 ? '' : 'bg-moon-dark/20'
                      }`}
                    >
                      <td className="px-4 py-3 font-mono text-moon-accent text-[11px]">
                        <a href={`/admin/orders/${encodeURIComponent(order.order_id)}`} onClick={e => e.stopPropagation()}>
                          {order.checkout_site === 'map' ? '地圖' : '商城'} · {order.order_id}
                        </a>
                      </td>
                      <td className="px-4 py-3 text-moon-text">{order.customer_name}</td>
                      <td className="px-4 py-3 text-moon-muted">{order.phone}</td>
                      <td className="px-4 py-3 text-moon-muted whitespace-nowrap">
                        {pickupTimeLabel(order.checkout_site, order.pickup_time)}
                      </td>
                      <td className="px-4 py-3 text-moon-muted max-w-[240px]">
                        <span className="block truncate">{buildItemsSummary(order.items || [])}</span>
                        <OrderExtras order={order} />
                      </td>
                      <td className="px-4 py-3 text-right text-moon-accent font-light">
                        ${price.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <StatusBadge status={order.status} />
                      </td>
                      <td className="px-4 py-3 text-moon-muted">
                        <ChevronRight size={14} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
