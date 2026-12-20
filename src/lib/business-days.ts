// 營業日判斷：結帳日曆（瀏覽器）與建單檢查（伺服器）共用同一套規則，純函式、不依賴環境。
// 順序：special_closures（加休）＞ special_openings（加開，僅自取）＞ closed_days（每週固定公休）。
// 每日產能（daily_capacity.special_dates）不在這裡判斷，伺服器端由 check_daily_capacity 把關。
// map-kiwimu-com 有對應的實作，兩邊的判斷順序必須一致。

export interface BusinessDayRules {
  /** 0=週日…6=週六 */
  closed_days: number[]
  /** YYYY-MM-DD */
  special_closures: string[]
  /** YYYY-MM-DD；原本公休但特別開店的日子 */
  special_openings: string[]
}

export type DayBlock = 'special_closure' | 'closed_weekday' | 'no_delivery'

export const DEFAULT_CLOSED_DAYS: number[] = [1]

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/

/** 真實存在的 YYYY-MM-DD（2026-02-31、2027-2-8 都不算）。 */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_KEY.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** 用 UTC 計算，避免依執行環境的時區偏移算錯星期。 */
export function weekdayOf(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay()
}

const dateList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(isDateKey)
    : []

/** 解析 business_settings.business_hours；讀不到 closed_days 時回退週一公休，空陣列＝沒有固定公休。 */
export function parseBusinessDayRules(raw: unknown): BusinessDayRules {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  return {
    closed_days: Array.isArray(o.closed_days)
      ? o.closed_days.filter((n): n is number => Number.isInteger(n) && n >= 0 && n <= 6)
      : DEFAULT_CLOSED_DAYS,
    special_closures: dateList(o.special_closures),
    special_openings: dateList(o.special_openings),
  }
}

/** 這天不能選的原因；可以選則回 null。 */
export function getDayBlock(
  dateKey: string,
  method: 'pickup' | 'delivery',
  rules: BusinessDayRules
): DayBlock | null {
  if (rules.special_closures.includes(dateKey)) return 'special_closure'
  const weekday = weekdayOf(dateKey)
  const closedWeekday = rules.closed_days.includes(weekday)
  if (method === 'delivery') {
    // 宅配週日不到貨；特別開店日只開放門市自取。
    return weekday === 0 || closedWeekday ? 'no_delivery' : null
  }
  if (rules.special_openings.includes(dateKey)) return null
  return closedWeekday ? 'closed_weekday' : null
}

export const DAY_BLOCK_LABEL: Record<DayBlock, string> = {
  special_closure: '店休',
  closed_weekday: '公休',
  no_delivery: '不配送',
}

export const DAY_BLOCK_MESSAGE: Record<DayBlock, string> = {
  special_closure: '這一天店休，請選擇其他日期',
  closed_weekday: '該日為公休日，請選擇其他取貨日期',
  no_delivery: '宅配該日無法到貨，請選擇其他日期',
}

const WEEKDAY_PICKUP_SLOTS = ['13:00-14:00', '14:00-15:00', '15:00-16:00', '16:00-17:00', '17:00-18:00']
const SUNDAY_PICKUP_SLOTS = ['11:00-12:00', '12:00-13:00', ...WEEKDAY_PICKUP_SLOTS]
const SATURDAY_PICKUP_SLOTS = [...SUNDAY_PICKUP_SLOTS, '18:00-19:00']

/** 依公告營業時間提供自取時段：平日 13:00–18:00、週六 11:00–19:00、週日 11:00–18:00。 */
export function pickupSlotsFor(dateKey: string | undefined): string[] {
  if (!isDateKey(dateKey)) return SATURDAY_PICKUP_SLOTS
  const weekday = weekdayOf(dateKey)
  if (weekday === 6) return SATURDAY_PICKUP_SLOTS
  if (weekday === 0) return SUNDAY_PICKUP_SLOTS
  return WEEKDAY_PICKUP_SLOTS
}

export const DELIVERY_TIME_SLOTS = ['上午', '下午']

/** 宅配單的「日期＋上午／下午」；舊單可能只有日期。是鐘點時間或其他格式時回傳 null。 */
export function parseDeliveryTime(value: unknown): { date: string; slot: string } | null {
  const [date, slot = '', ...rest] = typeof value === 'string' ? value.trim().split(/\s+/) : []
  if (!isDateKey(date) || rest.length || (slot && !DELIVERY_TIME_SLOTS.includes(slot))) return null
  return { date, slot }
}

/** 後台日期欄位：接受逗號、頓號、空白分隔；寫錯的日期要回報，不能默默失效。 */
export function parseDateListInput(text: string): { dates: string[]; invalid: string[] } {
  const parts = text.split(/[\s,，、]+/).filter(Boolean)
  return {
    dates: [...new Set(parts.filter(isDateKey))].sort(),
    invalid: parts.filter((part) => !isDateKey(part)),
  }
}
