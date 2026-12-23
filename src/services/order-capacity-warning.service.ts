import { DAY_BLOCK_LABEL, getDayBlock, isDateKey, parseBusinessDayRules } from '@/src/lib/business-days'
import type { AdminOrder } from '@/src/repositories/order.repository'
import { checkDailyCapacity } from '@/src/repositories/product.repository'
import { fetchBusinessSettings } from '@/src/repositories/settings.repository'

/**
 * 後台改取貨日、或把已取消的單恢復時，那一天會多佔一個名額：檢查公休與接單上限。
 * 名額數字直接用下單同一個資料庫函式（check_daily_capacity：兩站合計、分取貨方式、排除已取消）。
 * 需要檢查時，這張單一定還沒算在目標日裡（換日前在別天，恢復前是已取消），所以不會重複算到自己；
 * 同一天只改時段不會多佔名額，不檢查。
 * @returns 需要管理員確認的原因；沒有問題回傳 null
 */
export async function getCapacityWarning(
  order: Pick<AdminOrder, 'pickup_time' | 'status' | 'delivery_method'>,
  changes: { pickup_time?: unknown; status?: unknown }
): Promise<string | null> {
  if ((changes.status ?? order.status) === 'cancelled') return null
  const previousDate = String(order.pickup_time ?? '').slice(0, 10)
  const date = String(changes.pickup_time ?? order.pickup_time ?? '').slice(0, 10)
  if (order.status !== 'cancelled' && date === previousDate) return null

  if (!isDateKey(date)) return '取貨日期無法辨識，不能確認當天名額。'
  const method = order.delivery_method === 'delivery' ? 'delivery' : 'pickup'
  try {
    const [settings, capacity] = await Promise.all([fetchBusinessSettings(), checkDailyCapacity(date, method)])
    const block = getDayBlock(date, method, parseBusinessDayRules(settings.business_hours))
    if (block) return `${date} 是${DAY_BLOCK_LABEL[block]}日。`
    if (!capacity) return `目前無法確認 ${date} 的名額。`
    if (capacity.available) return null
    return capacity.capacity_limit === 0
      ? `${date} 的接單上限是 0（已關閉預訂或已滿）。`
      : `${date} 已有 ${capacity.current_count} 張訂單，上限 ${capacity.capacity_limit} 張。`
  } catch (error) {
    console.error('[getCapacityWarning] 名額檢查失敗:', error)
    return `目前無法確認 ${date} 的名額。`
  }
}
