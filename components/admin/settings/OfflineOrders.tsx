'use client';

import { useState } from 'react';
import { MAX_OFFLINE_ORDERS, parseDailyCapacity, type DailyCapacity } from '@/src/lib/offline-capacity';

/** 電話／現場／LINE 直接接的單佔用名額：選日期、填張數，立即存檔；可逐日復原。 */
export default function OfflineOrders({ capacity, onSaved }: { capacity: unknown; onSaved: (saved: DailyCapacity) => void }) {
    const [date, setDate] = useState('');
    const [count, setCount] = useState('');
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState('');
    const { offline_orders: recorded, special_dates: limits } = parseDailyCapacity(capacity);

    const save = async (targetDate: string, targetCount: number) => {
        setSaving(true);
        setMessage('');
        try {
            const response = await fetch('/api/admin/capacity/offline', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ date: targetDate, count: targetCount }),
            });
            const result = await response.json().catch(() => null);
            if (!response.ok || !result?.success) {
                setMessage(`❌ 尚未儲存：${result?.error || '請稍後再試'}`);
                return;
            }
            onSaved(result.data);
            setDate('');
            setCount('');
            setMessage(targetCount === 0 ? `✅ ${targetDate} 已復原為預設上限` : `✅ ${targetDate} 已扣 ${targetCount} 張`);
        } catch {
            setMessage('❌ 無法確認儲存結果，請重新整理後核對');
        } finally {
            setSaving(false);
        }
    };

    const add = () => {
        const value = Number(count);
        if (!date || !count.trim() || !Number.isInteger(value) || value < 1 || value > MAX_OFFLINE_ORDERS) {
            setMessage(`❌ 請選日期，張數填 1 到 ${MAX_OFFLINE_ORDERS} 的整數`);
            return;
        }
        void save(date, value);
    };

    const inputClass = 'bg-moon-black border border-moon-border px-3 py-2 text-sm text-moon-text focus:outline-hidden focus:border-moon-accent rounded';

    return (
        <div className="bg-moon-black/40 border border-moon-border/30 p-4 rounded-lg">
            <h3 className="text-sm text-moon-text font-bold mb-2">站外已接的單（電話／現場／LINE）</h3>
            <p className="text-xs text-moon-muted mb-4">
                填當天站外總共接了幾張，網站當天上限會自動扣掉（預設上限－張數，最低 0），商城與地圖一起生效。自取和宅配共用同一個當天上限設定，會各自套用。按下後立即儲存。
            </p>
            <div className="flex flex-wrap gap-2 mb-4">
                <input type="date" aria-label="站外接單日期" value={date} onChange={(e) => setDate(e.target.value)} className={inputClass} />
                <input type="number" min="1" max={MAX_OFFLINE_ORDERS} aria-label="站外已接幾張" placeholder="已接幾張" value={count} onChange={(e) => setCount(e.target.value)} className={`${inputClass} w-28`} />
                <button type="button" onClick={add} disabled={saving} className="bg-moon-white text-moon-black px-4 py-2 text-sm font-bold rounded hover:bg-moon-accent transition-colors disabled:opacity-50">
                    {saving ? '儲存中...' : '扣除名額'}
                </button>
            </div>
            {message && <p role="status" className={`text-sm mb-3 ${message.startsWith('✅') ? 'text-green-400' : 'text-red-400'}`}>{message}</p>}
            {Object.keys(recorded).length === 0 ? (
                <p className="text-sm text-moon-muted">目前沒有站外佔用紀錄</p>
            ) : (
                <ul className="space-y-2">
                    {Object.entries(recorded).sort(([a], [b]) => a.localeCompare(b)).map(([day, taken]) => (
                        <li key={day} className="flex items-center justify-between gap-3 bg-moon-dark px-3 py-2 border border-moon-border rounded text-sm">
                            <span className="text-moon-text">{day}：站外 {taken} 張，網站還可接上限 {limits[day] ?? 0} 張</span>
                            <button type="button" disabled={saving} onClick={() => save(day, 0)} className="shrink-0 text-xs text-moon-muted underline hover:text-moon-text disabled:opacity-50">復原</button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
