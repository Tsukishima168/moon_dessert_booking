'use client';

import { useEffect, useState } from 'react';
import { Settings, Save, Calendar, Clock, DollarSign } from 'lucide-react';
import { EmptyState } from '@/components/shared/empty-state';
import { LoadingState } from '@/components/shared/loading-state';
import { PageHeader } from '@/components/shared/page-header';
import ExtendedSettings from '@/components/admin/settings/ExtendedSettings';
import OfflineOrders from '@/components/admin/settings/OfflineOrders';
import { numberInputValue, parseNumberInput, validateSettingNumbers } from '@/src/lib/settings-validation';

interface ReservationRules {
    min_advance_days: number;
    max_advance_days: number;
    allow_rush_orders: boolean;
    rush_order_fee_percentage: number;
}

interface DailyCapacity {
    default_limit: number;
    special_dates: Record<string, number>;
    /** 站外已接張數；對應日期的 special_dates 由系統換算 */
    offline_orders?: Record<string, number>;
}

interface BusinessSettings {
    reservation_rules: ReservationRules;
    daily_capacity: DailyCapacity;
}

/** 站外接單是立即存檔；頁面上還沒儲存的手動鎖定要保留，只換掉站外紀錄對應的日期。 */
function keepUnsavedLocks(draft: DailyCapacity, saved: { special_dates: Record<string, number>; offline_orders: Record<string, number> }) {
    const dates = Object.fromEntries(Object.entries(draft.special_dates).filter(([date]) => draft.offline_orders?.[date] === undefined));
    for (const date of Object.keys(saved.offline_orders)) dates[date] = saved.special_dates[date];
    return dates;
}

export default function SettingsPage() {
    const [settings, setSettings] = useState<BusinessSettings | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState('');

    useEffect(() => {
        fetchSettings();
    }, []);

    const fetchSettings = async () => {
        try {
            const response = await fetch('/api/admin/settings');
            if (!response.ok) throw new Error('Failed to fetch settings');
            const data = await response.json();
            setSettings(data);
        } catch (error) {
            console.error('取得設定錯誤:', error);
            setMessage('載入設定失敗');
        } finally {
            setLoading(false);
        }
    };

    const updateSetting = async (key: string, value: any) => {
        const invalid = validateSettingNumbers(key, value);
        if (invalid) {
            setMessage(`❌ 尚未儲存：${invalid}`);
            return;
        }
        setSaving(true);
        setMessage('');

        try {
            const response = await fetch('/api/admin/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    setting_key: key,
                    setting_value: value,
                }),
            });

            if (!response.ok) throw new Error('Failed to update setting');

            setMessage('✅ 設定已儲存');
            setTimeout(() => setMessage(''), 3000);
            await fetchSettings();
        } catch (error) {
            console.error('更新設定錯誤:', error);
            setMessage('❌ 儲存失敗');
        } finally {
            setSaving(false);
        }
    };

    const handleReservationRulesChange = (field: keyof ReservationRules, value: any) => {
        if (!settings) return;
        const updated = {
            ...settings.reservation_rules,
            [field]: value,
        };
        setSettings({
            ...settings,
            reservation_rules: updated,
        });
    };

    const handleDailyCapacityChange = (value: number) => {
        if (!settings) return;
        const updated = {
            ...settings.daily_capacity,
            default_limit: value,
        };
        setSettings({
            ...settings,
            daily_capacity: updated,
        });
    };

    const saveReservationRules = () => {
        if (!settings) return;
        updateSetting('reservation_rules', settings.reservation_rules);
    };

    const saveDailyCapacity = () => {
        if (!settings) return;
        updateSetting('daily_capacity', settings.daily_capacity);
    };

    if (loading) {
        return <LoadingState fullScreen text="載入設定中..." className="bg-moon-black" />;
    }

    if (!settings) {
        return (
            <div className="min-h-screen bg-moon-black flex items-center justify-center px-4">
                <EmptyState
                    title="無法載入設定"
                    description="可以重新整理頁面，或稍後再試一次。"
                    className="w-full max-w-md border-moon-border bg-moon-dark/30"
                />
            </div>
        );
    }

    // 站外接單換算出來的日期列在自己的區塊，不混進手動鎖定清單。
    const lockedDates = Object.entries(settings.daily_capacity.special_dates)
        .filter(([date]) => settings.daily_capacity.offline_orders?.[date] === undefined);

    return (
        <div className="min-h-screen bg-moon-black p-6">
            <div className="max-w-4xl mx-auto">
                <PageHeader
                    title="營業設定"
                    description="管理預訂規則、產能限制與前台可預約邊界。"
                    icon={<Settings className="text-moon-accent" size={22} />}
                    meta="這裡改的是店家營運參數，不會直接曝光敏感資訊"
                    className="mb-8"
                />

                {/* Message */}
                {message && (
                    <div className={`mb-6 p-4 border ${message.includes('✅')
                        ? 'border-green-500/30 bg-green-500/10 text-green-400'
                        : 'border-red-500/30 bg-red-500/10 text-red-400'
                        }`}>
                        {message}
                    </div>
                )}

                {/* Reservation Rules */}
                <div className="border border-moon-border bg-moon-dark/30 p-6 mb-6">
                    <div className="flex items-center gap-3 mb-6">
                        <Calendar className="text-moon-accent" size={20} />
                        <h2 className="text-lg text-moon-text font-light tracking-wider">
                            預訂規則
                        </h2>
                    </div>

                    <div className="space-y-6">
                        {/* Minimum Advance Days */}
                        <div>
                            <label className="block text-sm text-moon-muted mb-2">
                                最少提前天數 <span className="text-moon-accent">*</span>
                            </label>
                            <input
                                type="number"
                                min="0"
                                max="30"
                                value={numberInputValue(settings.reservation_rules.min_advance_days)}
                                onChange={(e) => handleReservationRulesChange('min_advance_days', parseNumberInput(e.target.value))}
                                className="w-full bg-moon-black border border-moon-border px-4 py-3 text-moon-text focus:outline-hidden focus:border-moon-accent"
                            />
                            <p className="text-xs text-moon-muted/60 mt-1">
                                客戶至少需提前幾天預訂 (例如: 3 = 需提前3天)
                            </p>
                        </div>

                        {/* Maximum Advance Days */}
                        <div>
                            <label className="block text-sm text-moon-muted mb-2">
                                最多提前天數
                            </label>
                            <input
                                type="number"
                                min="1"
                                max="365"
                                value={numberInputValue(settings.reservation_rules.max_advance_days)}
                                onChange={(e) => handleReservationRulesChange('max_advance_days', parseNumberInput(e.target.value))}
                                className="w-full bg-moon-black border border-moon-border px-4 py-3 text-moon-text focus:outline-hidden focus:border-moon-accent"
                            />
                            <p className="text-xs text-moon-muted/60 mt-1">
                                客戶最多可以提前幾天預訂 (例如: 30 = 一個月內)
                            </p>
                        </div>

                        {/* Allow Rush Orders */}
                        <div>
                            <label className="flex items-center gap-3 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={settings.reservation_rules.allow_rush_orders}
                                    onChange={(e) => handleReservationRulesChange('allow_rush_orders', e.target.checked)}
                                    className="w-5 h-5"
                                />
                                <div>
                                    <span className="text-moon-text">允許急單預訂</span>
                                    <p className="text-xs text-moon-muted/60">
                                        客戶可以預訂低於最少提前天數的訂單(需加價)
                                    </p>
                                </div>
                            </label>
                        </div>

                        {/* Rush Order Fee */}
                        {settings.reservation_rules.allow_rush_orders && (
                            <div>
                                <label className="block text-sm text-moon-muted mb-2">
                                    急單加價百分比 (%)
                                </label>
                                <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    value={numberInputValue(settings.reservation_rules.rush_order_fee_percentage)}
                                    onChange={(e) => handleReservationRulesChange('rush_order_fee_percentage', parseNumberInput(e.target.value))}
                                    className="w-full bg-moon-black border border-moon-border px-4 py-3 text-moon-text focus:outline-hidden focus:border-moon-accent"
                                />
                                <p className="text-xs text-moon-muted/60 mt-1">
                                    例如: 20 = 急單需加價 20%
                                </p>
                            </div>
                        )}

                        <button
                            onClick={saveReservationRules}
                            disabled={saving}
                            className="flex items-center gap-2 bg-moon-accent text-moon-black px-6 py-3 hover:bg-moon-text transition-colors disabled:opacity-50"
                        >
                            <Save size={18} />
                            {saving ? '儲存中...' : '儲存預訂規則'}
                        </button>
                    </div>
                </div>

                {/* Daily Capacity */}
                <div className="border border-moon-border bg-moon-dark/30 p-6 mb-6">
                    <div className="flex items-center gap-3 mb-6">
                        <Clock className="text-moon-accent" size={20} />
                        <h2 className="text-lg text-moon-text font-light tracking-wider">
                            每日產能
                        </h2>
                    </div>

                    <div className="space-y-6">
                        <div>
                            <label className="block text-sm text-moon-muted mb-2">
                                每日接單上限 <span className="text-moon-accent">*</span>
                            </label>
                            <input
                                type="number"
                                min="1"
                                max="100"
                                value={numberInputValue(settings.daily_capacity.default_limit)}
                                onChange={(e) => handleDailyCapacityChange(parseNumberInput(e.target.value))}
                                className="w-full bg-moon-black border border-moon-border px-4 py-3 text-moon-text focus:outline-hidden focus:border-moon-accent"
                            />
                            <p className="text-xs text-moon-muted/60 mt-1">
                                每天最多可接幾張訂單 (整顆蛋糕產能)
                            </p>
                        </div>

                        <div className="bg-moon-black/40 border border-moon-border/30 p-4 rounded-lg">
                            <div className="flex items-center gap-2 mb-4">
                                <DollarSign size={16} className="text-moon-accent" />
                                <span className="text-sm text-moon-text font-bold">滿單與特休日期鎖定 (特殊日期設定)</span>
                            </div>
                            <p className="text-xs text-moon-muted/80 mb-4">
                                在這裡加入你想要**關閉預訂**的日期。這些日期會同步到 Map 與 Shop 的前台日曆，變成灰色不可點擊的狀態。
                            </p>

                            {/* 加入新日期的 UI */}
                            <div className="flex gap-2 mb-6">
                                <input
                                    type="date"
                                    id="new-special-date"
                                    className="bg-moon-black border border-moon-border px-3 py-2 text-sm text-moon-text focus:outline-hidden focus:border-moon-accent rounded"
                                />
                                <button
                                    onClick={() => {
                                        const dateInput = document.getElementById('new-special-date') as HTMLInputElement;
                                        const newDate = dateInput.value;
                                        if (!newDate) return;

                                        if (settings.daily_capacity.special_dates[newDate] !== undefined) {
                                            alert(settings.daily_capacity.offline_orders?.[newDate] !== undefined
                                                ? '這天有站外接單紀錄，請先在下方復原再關閉預訂。'
                                                : '這個日期已經在清單中了！');
                                            return;
                                        }

                                        const updatedSpecialDates = {
                                            ...settings.daily_capacity.special_dates,
                                            [newDate]: 0 // 產能設為 0 代表關閉預訂
                                        };

                                        setSettings({
                                            ...settings,
                                            daily_capacity: {
                                                ...settings.daily_capacity,
                                                special_dates: updatedSpecialDates
                                            }
                                        });
                                        dateInput.value = ''; // 清空欄位
                                    }}
                                    className="bg-moon-accent text-moon-black px-4 py-2 text-sm font-bold rounded hover:bg-moon-text transition-colors"
                                >
                                    新增鎖定日期
                                </button>
                            </div>

                            {/* 已鎖定日期列表 */}
                            {lockedDates.length > 0 ? (
                                <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                                    {lockedDates
                                        .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
                                        .map(([date, limit]) => (
                                            <div key={date} className="flex items-center justify-between bg-moon-dark px-3 py-2 border border-moon-border rounded">
                                                <div>
                                                    <span className="text-moon-text text-sm block">{date}</span>
                                                    <span className="text-red-400 text-xs">{limit === 0 ? '產能: 0 (關閉)' : `當日上限: ${limit}`}</span>
                                                </div>
                                                <button
                                                    className="text-moon-muted hover:text-red-500 transition-colors p-1"
                                                    onClick={() => {
                                                        const updatedSpecialDates = { ...settings.daily_capacity.special_dates };
                                                        delete updatedSpecialDates[date];

                                                        setSettings({
                                                            ...settings,
                                                            daily_capacity: {
                                                                ...settings.daily_capacity,
                                                                special_dates: updatedSpecialDates
                                                            }
                                                        });
                                                    }}
                                                    title="移除此日期鎖定"
                                                >
                                                    ✕
                                                </button>
                                            </div>
                                        ))}
                                </div>
                            ) : (
                                <div className="text-center py-6 border border-dashed border-moon-border/50 text-moon-muted text-sm rounded">
                                    尚無設定特殊鎖定日期
                                </div>
                            )}
                        </div>

                        <OfflineOrders
                            capacity={settings.daily_capacity}
                            onSaved={(saved) => setSettings((current) => current && {
                                ...current,
                                daily_capacity: {
                                    ...current.daily_capacity,
                                    special_dates: keepUnsavedLocks(current.daily_capacity, saved),
                                    offline_orders: saved.offline_orders,
                                },
                            })}
                        />

                        <button
                            onClick={saveDailyCapacity}
                            disabled={saving}
                            className="flex items-center gap-2 bg-moon-accent text-moon-black px-6 py-3 hover:bg-moon-text transition-colors disabled:opacity-50"
                        >
                            <Save size={18} />
                            {saving ? '儲存中...' : '儲存產能設定'}
                        </button>
                    </div>
                </div>

                {/* Summary */}
                <div className="border border-moon-accent/30 bg-moon-accent/5 p-6">
                    <h3 className="text-sm text-moon-accent mb-4 tracking-wider">目前設定摘要</h3>
                    <div className="grid grid-cols-2 gap-4 text-sm">
                        <div>
                            <span className="text-moon-muted">最少提前:</span>
                            <span className="text-moon-text ml-2">{settings.reservation_rules.min_advance_days} 天</span>
                        </div>
                        <div>
                            <span className="text-moon-muted">每日上限:</span>
                            <span className="text-moon-text ml-2">{settings.daily_capacity.default_limit} 筆</span>
                        </div>
                        <div>
                            <span className="text-moon-muted">允許急單:</span>
                            <span className="text-moon-text ml-2">{settings.reservation_rules.allow_rush_orders ? '是' : '否'}</span>
                        </div>
                        {settings.reservation_rules.allow_rush_orders && (
                            <div>
                                <span className="text-moon-muted">急單加價:</span>
                                <span className="text-moon-text ml-2">+{settings.reservation_rules.rush_order_fee_percentage}%</span>
                            </div>
                        )}
                    </div>
                </div>

                {/* 進階業務設定（鞏固式補全：店家資訊／付款／配送／訂單規則／通知／營業時間）*/}
                <div className="mt-6">
                    <ExtendedSettings />
                </div>
            </div>
        </div>
    );
}
