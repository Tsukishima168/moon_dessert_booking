// 後台營業設定的數字檢查：設定頁儲存前與 PUT /api/admin/settings 共用同一套規則。
// 空值（NaN／null）不能存：資料庫的 validate_reservation 遇到空值會略過天數限制。

const MAX_AMOUNT = 100000

const NUMBER_FIELDS: Record<string, Record<string, { label: string; min: number; max: number }>> = {
  reservation_rules: {
    min_advance_days: { label: '最少提前天數', min: 0, max: 30 },
    max_advance_days: { label: '最多提前天數', min: 1, max: 365 },
    rush_order_fee_percentage: { label: '急單加價百分比', min: 0, max: 100 },
  },
  daily_capacity: {
    default_limit: { label: '每日接單上限', min: 1, max: 100 },
  },
  delivery_settings: {
    delivery_fee: { label: '運費', min: 0, max: MAX_AMOUNT },
    free_delivery_threshold: { label: '免運門檻', min: 0, max: MAX_AMOUNT },
  },
  order_rules: {
    minimum_order_amount: { label: '最低消費金額', min: 0, max: MAX_AMOUNT },
  },
}

const isIntegerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** @returns 給店主看的錯誤訊息；沒問題（或這個設定沒有數字欄）回傳 null */
export function validateSettingNumbers(settingKey: string, settingValue: unknown): string | null {
  const fields = Object.hasOwn(NUMBER_FIELDS, settingKey) ? NUMBER_FIELDS[settingKey] : null
  if (!fields) return null
  if (typeof settingValue !== 'object' || settingValue === null || Array.isArray(settingValue)) {
    return '設定內容格式不正確'
  }

  const values = settingValue as Record<string, unknown>
  for (const [field, { label, min, max }] of Object.entries(fields)) {
    if (!isIntegerIn(values[field], min, max)) return `${label}請填 ${min} 到 ${max} 的整數`
  }

  if (settingKey === 'reservation_rules' && Number(values.min_advance_days) > Number(values.max_advance_days)) {
    return '最少提前天數不能大於最多提前天數'
  }

  // 特殊日期的 0 代表當天不接單，是合法值。
  if (settingKey === 'daily_capacity' && values.special_dates !== undefined) {
    const special = values.special_dates
    if (typeof special !== 'object' || special === null || Array.isArray(special)) return '特殊日期格式不正確'
    for (const [date, limit] of Object.entries(special)) {
      if (!isIntegerIn(limit, 0, 100)) return `${date} 的接單上限請填 0 到 100 的整數`
    }
  }
  return null
}

/** 數字欄清空時保留為 NaN（畫面顯示空白），儲存時才會被擋下，不會悄悄變成 0。 */
export const parseNumberInput = (raw: string): number => (raw.trim() === '' ? NaN : Number(raw))
export const numberInputValue = (value: number): number | '' => (Number.isFinite(value) ? value : '')
