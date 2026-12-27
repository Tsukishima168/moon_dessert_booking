import { isDateKey } from './business-days'
import { assertSheetHeader, digits, groupSheetRows, parseSheetDate, reconcileOrders, type BackendOrder, type SheetOrder } from './order-reconcile'

export const SYNC_HEADER = ['金流', '付款狀態', '來源', '取貨日期', '姓名', '電話', '品項', '規格', '數量', '蠟燭', '折扣', '方式／時段', '價格', '聯絡窗口', '附註', '收件人姓名', '收件人電話', '宅配地址', 'uuid']
const STATUS: Record<string, string> = { 未付款: 'pending', 已付款: 'paid', 取貨並付款: 'completed', 取消: 'cancelled' }
const ORDER_ID = /\bORD-?[0-9A-F]{10,}\b/gi

export interface SheetSnapshot {
  capturedAt: number
  sheetId: string
  rows: string[][]
  dryRun: boolean
}

export interface SyncOrder extends BackendOrder {
  delivery_method: string
  payment_date: string | null
  updated_at: string | null
}

export interface SheetLink { sheet_row_uuid: string; order_id: string }
export interface SyncIssue { rows: number[]; code: string; orderId?: string; date?: string }
export interface OrderAction {
  orderId: string
  rows: number[]
  uuids: string[]
  expectedStatus: string
  expectedVersion: string | null
  targetStatus: string
  pickupTime?: string
}
export interface SyncPlan { orders: OrderAction[]; offline: Record<string, number>; blockedDates: string[]; issues: SyncIssue[] }

const cell = (row: unknown[] | undefined, i: number) => String(row?.[i] ?? '').trim()
const ids = (value: string) => [...new Set((value.match(ORDER_ID) ?? []).map(x => x.toUpperCase()))]
const day = (time: string) => time.slice(0, 10)

export function parseSnapshot(input: unknown, expectedSheetId: string, now = Date.now()): SheetSnapshot {
  if (!input || typeof input !== 'object') throw new Error('INVALID_SNAPSHOT')
  const { capturedAt, sheetId, rows, dryRun } = input as Partial<SheetSnapshot>
  if (sheetId !== expectedSheetId || !Number.isSafeInteger(capturedAt) || Math.abs(now - capturedAt!) > 120_000 ||
      !Array.isArray(rows) || rows.length < 2 || rows.length > 10_000 || typeof dryRun !== 'boolean' ||
      rows.some(row => !Array.isArray(row) || row.length !== 19 || row.some(value => typeof value !== 'string' || value.length > 4096))) {
    throw new Error('INVALID_SNAPSHOT')
  }
  if (SYNC_HEADER.some((value, i) => cell(rows[0], i) !== value)) throw new Error('SHEET_HEADER_CHANGED')
  return { capturedAt: capturedAt!, sheetId, rows, dryRun }
}

function pickupTime(sheet: SheetOrder, order: SyncOrder): string | undefined {
  if (!sheet.time.includes('自取') || order.delivery_method !== 'pickup') return undefined
  const time = /(?:^|\D)(\d{1,2}):(\d{2})(?:\s*[-–~～]\s*(\d{1,2}):(\d{2}))?/.exec(sheet.time)
  if (!time) return undefined
  const start = `${time[1].padStart(2, '0')}:${time[2]}`
  const end = time[3] ? `${time[3].padStart(2, '0')}:${time[4]}` : ''
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || (end && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(end) || end <= start))) return undefined
  const previous = order.pickup_time.slice(11).trim()
  if (day(order.pickup_time) === sheet.date && (previous === start || previous === `${start}-${end}` || (!end && previous.startsWith(`${start}-`)))) return undefined
  return `${sheet.date} ${start}${end ? `-${end}` : ''}`
}

/** The sheet can confirm forward transitions, but never revive cancelled orders or undo completed payment automatically. */
export function statusSteps(current: string, target: string): string[] | null {
  if (current === target) return []
  if (target === 'paid' && ['ready', 'preparing'].includes(current)) return []
  if (current === 'pending' && target === 'paid') return ['paid']
  if (current === 'pending' && target === 'completed') return ['paid', 'completed']
  if (['paid', 'ready', 'preparing'].includes(current) && target === 'completed') return ['completed']
  if (['pending', 'paid', 'ready', 'preparing'].includes(current) && target === 'cancelled') return ['cancelled']
  return null
}

/** Build a conservative snapshot plan; uncertain rows remain visible and do not release capacity. */
export function planSheetSync(backend: SyncOrder[], source: string[][], links: SheetLink[], from: string, today: string): SyncPlan {
  assertSheetHeader(source[0])
  if (!isDateKey(from) || !isDateKey(today)) throw new Error('INVALID_DATE')
  const issues: SyncIssue[] = []
  const blocked = new Set<string>()
  const addIssue = (rows: number[], code: string, orderId?: string, date?: string) => {
    issues.push({ rows, code, ...(orderId && { orderId }), ...(date && { date }) })
    if (date && date >= today) blocked.add(date)
  }
  const existingLinks = new Map(links.map(link => [link.sheet_row_uuid, link.order_id.toUpperCase()]))
  const uuidCounts = new Map<string, number>()
  for (const row of source.slice(1)) {
    const uuid = cell(row, 18)
    if (uuid) uuidCounts.set(uuid, (uuidCounts.get(uuid) ?? 0) + 1)
  }
  const values = source.map(row => [...row])
  const rejected = new Set<number>()
  const knownGroups = new Map<string, Set<string>>()
  const groupIds = new Map<string, Set<string>>()
  const groupKey = (row: string[], date: string) => [date, digits(cell(row, 5)), cell(row, 11), cell(row, 2) === 'PEN'].join('|')
  for (let i = 1; i < values.length; i++) {
    const row = values[i]
    if (!row.some(Boolean)) continue
    const date = parseSheetDate(cell(row, 3))
    if (!date || date < from) continue
    const uuid = cell(row, 18)
    const explicit = ids(cell(row, 14))
    const linked = existingLinks.get(uuid)
    if ((uuid && ((uuidCounts.get(uuid) ?? 0) > 1 || uuid.length > 128)) || explicit.length > 1 || (linked && explicit.length && explicit[0] !== linked)) {
      rejected.add(i)
      addIssue([i + 1], 'ROW_ID_CONFLICT', linked || explicit[0], date)
      continue
    }
    const orderId = explicit[0] || linked
    if (orderId) {
      row[14] = `${row[14]} ${orderId}`
      const key = groupKey(row, date)
      const groups = knownGroups.get(orderId) ?? new Set<string>()
      groups.add(key)
      knownGroups.set(orderId, groups)
      const members = groupIds.get(key) ?? new Set<string>()
      members.add(orderId)
      groupIds.set(key, members)
    }
  }
  // A single explicit/linked ORD is often written on only one item row of a multi-item order.
  for (let i = 1; i < values.length; i++) {
    if (rejected.has(i)) continue
    const row = values[i]
    const date = parseSheetDate(cell(row, 3))
    if (!date || date < from || digits(cell(row, 5)).length < 8) continue
    const candidates = groupIds.get(groupKey(row, date))
    if (ids(cell(row, 14)).length || !candidates?.size) continue
    if (candidates.size === 1) row[14] = `${row[14]} ${[...candidates][0]}`
    else {
      rejected.add(i)
      addIssue([i + 1], 'AMBIGUOUS_ITEM_GROUP', undefined, date)
    }
  }
  // Never allow one website order to appear as several independent sheet groups.
  for (let i = 1; i < values.length; i++) {
    if (rejected.has(i)) continue
    const row = values[i]
    const orderId = ids(cell(row, 14))[0]
    if (orderId && (knownGroups.get(orderId)?.size ?? 0) > 1) {
      rejected.add(i)
      addIssue([i + 1], 'ORDER_GROUP_CONFLICT', orderId, parseSheetDate(cell(row, 3)) ?? undefined)
    }
  }
  for (const i of rejected) values[i] = Array(19).fill('')
  const relevantBackend = backend.filter(order => day(order.pickup_time) >= from || knownGroups.has(order.order_id.toUpperCase()))
  const result = reconcileOrders(relevantBackend, values, from, today)
  const grouped = groupSheetRows(values, from).orders
  const byRow = new Map(grouped.flatMap(group => group.rows.map(row => [row, group] as const)))
  const byOrder = new Map(backend.map(order => [order.order_id, order]))
  const orders: OrderAction[] = []
  const offline: Record<string, number> = {}
  for (const row of result.badRows) addIssue([row], 'INVALID_SHEET_DATE')

  for (const entry of [...result.matched, ...result.status, ...result.data]) {
    const orderId = entry.backend?.orderId
    const group = byRow.get(entry.sheet?.rows?.[0] ?? 0)
    const order = orderId && byOrder.get(orderId)
    if (!group || !order || !orderId) continue
    const date = group.date
    const stable = group.orderIds.includes(orderId.toUpperCase())
    const target = group.statuses.length === 1 ? STATUS[group.statuses[0]] : undefined
    const notes = entry.notes.filter(note => note !== '狀態不同' && !note.startsWith('後台應為'))
    const timeOnly = notes.every(note => ['取貨日不同', '取貨時間不同'].includes(note))
    const newTime = pickupTime(group, order)
    const amountMatches = group.amount !== null && group.amount === Number(order.final_price ?? order.total_price)
    if (!target || !amountMatches || group.phone.length < 8 || group.phone !== digits(order.phone) ||
        !timeOnly || (notes.length > 0 && (!stable || !newTime)) || (newTime && !stable && day(order.pickup_time) !== date) ||
        (group.time.includes('自取') && order.delivery_method !== 'pickup') ||
        (group.time.includes('宅配') && order.delivery_method !== 'delivery')) {
      addIssue(group.rows, 'ORDER_DATA_MISMATCH', orderId, date)
      continue
    }
    const steps = statusSteps(order.status, target)
    if (!steps || (order.status === 'completed' && newTime) ||
        (target === 'cancelled' && ['paid', 'ready', 'preparing'].includes(order.status) && !stable)) {
      addIssue(group.rows, 'REVIEW_STATUS_CHANGE', orderId, date)
      continue
    }
    // A ready order without a verified payment past cannot generate points via a completed-only transition.
    if (target === 'completed' && ['ready', 'preparing'].includes(order.status) && !order.payment_date) {
      addIssue(group.rows, 'PAYMENT_HISTORY_MISSING', orderId, date)
      continue
    }
    const uuids = [...new Set(group.rows.map(row => cell(source[row - 1], 18)).filter(Boolean))]
    orders.push({ orderId, rows: group.rows, uuids, expectedStatus: order.status, expectedVersion: order.updated_at, targetStatus: target, ...(newTime && { pickupTime: newTime }) })
    if (date !== day(order.pickup_time) && target !== 'cancelled') {
      // Don't release either date's existing offline reservations during an uncertain reschedule.
      blocked.add(date)
      blocked.add(day(order.pickup_time))
    }
  }
  for (const entry of result.review) {
    const rows = entry.sheet?.rows ?? []
    const group = byRow.get(rows[0] ?? 0)
    addIssue(rows, 'AMBIGUOUS_ORDER', entry.backend?.orderId, group?.date)
  }
  for (const entry of result.sheetOnly) {
    const rows = entry.sheet?.rows ?? []
    const group = byRow.get(rows[0] ?? 0)
    if (!group || group.date < today || group.isB2b) continue
    if (group.statuses.length !== 1 || !Object.hasOwn(STATUS, group.statuses[0]) || group.phone.length < 8 || group.amount === null || !group.time) {
      addIssue(rows, 'UNCONFIRMED_OFFLINE_ORDER', undefined, group.date)
      continue
    }
    if (group.statuses[0] === '取消' || !group.time.includes('自取')) continue
    // A phone linked to another website order is not enough to assume this is an offline order.
    if (relevantBackend.some(order => !['cancelled', 'completed'].includes(order.status) && digits(order.phone) === group.phone &&
        (day(order.pickup_time) >= today || Number(order.final_price ?? order.total_price) === group.amount))) {
      addIssue(rows, 'POSSIBLE_WEBSITE_ORDER', undefined, group.date)
      continue
    }
    offline[group.date] = (offline[group.date] ?? 0) + 1
  }
  return { orders, offline, blockedDates: [...blocked].sort(), issues }
}
