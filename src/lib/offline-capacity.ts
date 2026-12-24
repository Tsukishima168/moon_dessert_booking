// 站外（電話／現場／LINE 直接接）的單佔用每日名額。純函式，後台設定頁與 API 共用。
// 實際生效的是 daily_capacity.special_dates[日期]＝預設上限－張數（最低 0），商城與地圖站都讀這一份。
// offline_orders 只記「哪幾天、幾張」，用來和手動關閉（special_dates=0）區分，才能安全復原。
import { isDateKey } from '@/src/lib/business-days'

export interface DailyCapacity {
  default_limit: number
  special_dates: Record<string, number>
  offline_orders: Record<string, number>
  [key: string]: unknown
}

export const MAX_OFFLINE_ORDERS = 100
/** 與資料庫函式 check_daily_capacity 的預設值一致 */
const FALLBACK_LIMIT = 5

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const numberMap = (value: unknown): Record<string, number> =>
  isRecord(value)
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
    : {}

export function parseDailyCapacity(raw: unknown): DailyCapacity {
  const value = isRecord(raw) ? raw : {}
  return {
    ...value,
    default_limit: typeof value.default_limit === 'number' ? value.default_limit : FALLBACK_LIMIT,
    special_dates: numberMap(value.special_dates),
    offline_orders: numberMap(value.offline_orders),
  }
}

const limitFor = (defaultLimit: number, count: number) => Math.max(0, defaultLimit - count)

/** 設定某天站外已接幾張；0＝復原成預設上限。手動關閉或另設上限的日期一律不動。 */
export function setOfflineOrders(
  raw: unknown,
  date: string,
  count: number
): { value: DailyCapacity } | { error: string } {
  const capacity = parseDailyCapacity(raw)
  if (!isDateKey(date)) return { error: '日期格式不正確' }
  if (!Number.isInteger(count) || count < 0 || count > MAX_OFFLINE_ORDERS) {
    return { error: `站外張數請填 0 到 ${MAX_OFFLINE_ORDERS} 的整數` }
  }
  const recorded = Object.hasOwn(capacity.offline_orders, date)
  if (!recorded && Object.hasOwn(capacity.special_dates, date)) {
    return {
      error: capacity.special_dates[date] === 0
        ? `${date} 已設為關閉預訂，沒有名額可扣`
        : `${date} 已另外設定上限 ${capacity.special_dates[date]} 張，請先移除該設定`,
    }
  }
  const special_dates = { ...capacity.special_dates }
  const offline_orders = { ...capacity.offline_orders }
  if (count === 0) {
    if (recorded) delete special_dates[date]
    delete offline_orders[date]
  } else {
    offline_orders[date] = count
    special_dates[date] = limitFor(capacity.default_limit, count)
  }
  return { value: { ...capacity, special_dates, offline_orders } }
}

/**
 * 設定頁整包儲存 daily_capacity 時用：站外張數以資料庫現況為準（舊分頁不能洗掉或復活紀錄），
 * 並依新的預設上限重算那幾天。頁面上新鎖定的日期視為手動關閉，優先於站外紀錄。
 */
export function mergeDailyCapacity(submitted: unknown, current: unknown): DailyCapacity {
  const next = parseDailyCapacity(submitted)
  const saved = parseDailyCapacity(current)
  const special_dates = { ...next.special_dates }
  const offline_orders = { ...saved.offline_orders }
  for (const date of Object.keys(next.offline_orders)) {
    if (Object.hasOwn(offline_orders, date)) continue
    if (Object.hasOwn(saved.special_dates, date)) special_dates[date] = saved.special_dates[date]
    else delete special_dates[date]
  }
  for (const [date, count] of Object.entries(offline_orders)) {
    const lockedByHand = Object.hasOwn(special_dates, date) && !Object.hasOwn(next.offline_orders, date)
    if (lockedByHand) delete offline_orders[date]
    else special_dates[date] = limitFor(next.default_limit, count)
  }
  return { ...next, special_dates, offline_orders }
}
