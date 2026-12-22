import type { DateAvailability } from '@/lib/supabase'
import { DAY_BLOCK_MESSAGE, getDayBlock, type BusinessDayRules } from '@/src/lib/business-days'
import { getBusinessHours } from '@/src/services/settings.service'
import {
  checkDailyCapacity,
  validateReservationDate,
  checkMenuItemAvailability,
  findAvailableDates,
  type CapacityResult,
  type ReservationValidation,
} from '@/src/repositories/product.repository'

export type { CapacityResult, ReservationValidation }
export type PublicCapacity = Pick<CapacityResult, 'date' | 'available' | 'reason'>

/**
 * 驗證預訂日期是否符合規則，RPC 無回傳時給予寬鬆預設值
 * @param date - ISO 日期字串，格式 YYYY-MM-DD
 * @param isRushOrder - 是否為急單，預設 false
 * @returns ReservationValidation
 */
export async function validateReservation(
  date: string,
  isRushOrder: boolean = false
): Promise<ReservationValidation> {
  const result = await validateReservationDate(date, isRushOrder)
  return result ?? {
    valid: true,
    reason: '符合預訂規則',
    min_date: null,
    max_date: null,
  }
}

/**
 * 查詢菜單品項在指定日期的可用性
 * Fail-closed：RPC 失敗時回傳不可用，避免超賣或錯誤放行
 * @param date - 配送/取貨日期 ISO 字串
 * @param menuItemId - 指定品項 UUID，null 表示查詢全部
 * @returns RPC 回傳資料，或失敗時的 fail-safe 預設值
 */
export async function getMenuItemAvailability(
  date: string,
  menuItemId: string | null
): Promise<unknown> {
  try {
    return await checkMenuItemAvailability(date, menuItemId)
  } catch {
    return { available: false, reason: '系統暫時無法確認可用性，請稍後再試' }
  }
}

const MAX_RANGE_DAYS = 93
const OPEN_REASON = '可預訂'
const FULL_REASON = '當日接單已滿，請選擇其他日期'

/** 公休規則讀不到時不擋（與建單檢查一致），由建單那一關把關。 */
async function readDayRules(): Promise<BusinessDayRules | null> {
  try {
    return await getBusinessHours()
  } catch (error) {
    console.error('[product.service] 讀取公休設定失敗，略過公休檢查:', error)
    return null
  }
}

/**
 * 查詢指定日期與取貨方式的產能狀況
 * 若 RPC 失敗或無回傳，fail-closed 避免前台誤放行不可驗證的日期
 * @param date - ISO 日期字串，格式 YYYY-MM-DD
 * @param deliveryMethod - 取貨方式，預設 'pickup'
 * @returns PublicCapacity
 */
export async function getAvailableCapacity(
  date: string,
  deliveryMethod: 'pickup' | 'delivery' = 'pickup'
): Promise<PublicCapacity> {
  const rules = await readDayRules()
  const block = rules && getDayBlock(date, deliveryMethod, rules)
  if (block) return { date, available: false, reason: DAY_BLOCK_MESSAGE[block] }

  try {
    const result = await checkDailyCapacity(date, deliveryMethod)
    if (result) {
      // 這是公開查詢，只回能不能訂，不透露當天有幾筆訂單。
      return { date, available: result.available, reason: result.available ? OPEN_REASON : FULL_REASON }
    }
  } catch {
    // Fall through to fail-closed response below.
  }

  return {
    date,
    available: false,
    reason: '目前無法確認當日產能，請稍後再試',
  }
}

/**
 * 取得指定日期範圍的可預訂日期清單
 * 錯誤時回傳空陣列，不阻擋前台顯示
 * @param startDate - 起始日期 YYYY-MM-DD
 * @param endDate - 結束日期 YYYY-MM-DD
 * @param deliveryMethod - 取貨方式，預設 'pickup'
 * @returns DateAvailability 陣列
 */
export async function getAvailableDateRange(
  startDate: string,
  endDate: string,
  deliveryMethod: 'pickup' | 'delivery' = 'pickup'
): Promise<DateAvailability[]> {
  const dates = enumerateIsoDates(startDate, endDate, MAX_RANGE_DAYS)
  if (!dates.length) return []
  const lastDate = dates[dates.length - 1]
  let range: DateAvailability[]
  try {
    range = await findAvailableDates(startDate, lastDate, deliveryMethod)
  } catch {
    return buildAvailableDateRangeFallback(dates, deliveryMethod)
  }
  const rules = await readDayRules()
  return range.map(({ date, available, reason, type }) => {
    const block = rules && getDayBlock(date, deliveryMethod, rules)
    if (block) return { date, available: false, reason: DAY_BLOCK_MESSAGE[block], type: 'closed' }
    if (available) return { date, available, reason: OPEN_REASON }
    return { date, available, reason: type === 'capacity' ? FULL_REASON : reason, type }
  })
}

async function buildAvailableDateRangeFallback(
  dates: string[],
  deliveryMethod: 'pickup' | 'delivery'
): Promise<DateAvailability[]> {
  return Promise.all(dates.map(async (date) => {
    const [reservation, capacity] = await Promise.all([
      validateReservation(date, false),
      getAvailableCapacity(date, deliveryMethod),
    ])

    const available = reservation.valid && capacity.available
    const reason = !reservation.valid
      ? reservation.reason
      : capacity.available
        ? capacity.reason
        : capacity.reason || '當日已達產能上限'

    return {
      date,
      available,
      reason,
      type: !reservation.valid ? 'reservation' : available ? undefined : 'capacity',
    }
  }))
}

function enumerateIsoDates(startDate: string, endDate: string, maxDays: number) {
  const start = new Date(`${startDate}T00:00:00Z`)
  const end = new Date(`${endDate}T00:00:00Z`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return []
  }

  const dates: string[] = []
  for (const current = new Date(start); current <= end && dates.length < maxDays; current.setUTCDate(current.getUTCDate() + 1)) {
    dates.push(current.toISOString().slice(0, 10))
  }

  return dates
}
