import { isPickupTimeUnconfirmed, pickupTimeLabel } from './order-scope'

// 後台訂單 ↔ 「訂單資料庫」試算表的比對規則。純函式：不連線、不寫入任何一邊。
// 訂單資料庫一列是一個品項，付款與取貨時間以它為準；後台只有網站單。

export const SHEET_HEADERS = ['金流', '付款狀態', '來源', '取貨日期', '姓名', '電話', '品項', '規格', '數量', '蠟燭', '折扣', '方式／時段', '價格', '聯絡窗口', '附註'] as const

export interface BackendOrder {
  order_id: string
  checkout_site: string
  customer_name: string
  phone: string
  pickup_time: string
  status: string
  final_price?: number | string | null
  total_price?: number | string | null
  items: Array<{ name: string; variant_name?: string; quantity: number }> | null
}

interface Item { name: string; spec: string; quantity: number }

export interface SheetOrder {
  rows: number[]
  orderIds: string[]
  source: string
  isB2b: boolean
  payment: string
  statuses: string[]
  date: string
  time: string
  name: string
  phone: string
  items: Item[]
  /** 只要有一列價格不是數字就是 null */
  amount: number | null
}

export interface ReconcileSide {
  name: string
  phone: string
  pickup: string
  status: string
  items: string
  amount: number | null
  orderId?: string
  rows?: number[]
  source?: string
}

export interface ReconcileEntry { backend?: ReconcileSide; sheet?: ReconcileSide; notes: string[] }

export interface ReconcileResult {
  status: ReconcileEntry[]
  data: ReconcileEntry[]
  review: ReconcileEntry[]
  backendOnly: ReconcileEntry[]
  sheetOnly: ReconcileEntry[]
  matched: ReconcileEntry[]
  days: Array<{ date: string; web: number; direct: number; b2b: number }>
  badRows: number[]
}

const ORDER_ID = /ORD-?[0-9A-F]{10,}/gi
export const digits = (value: unknown) => String(value ?? '').replace(/\D/g, '').replace(/^886(?=9\d{8}$)/, '0')
// 09、9 這類是 B 端的佔位電話，不能拿來對單。
const usablePhone = (phone: string) => phone.length >= 8

export function parseSheetDate(value: unknown): string | null {
  const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(String(value ?? '').trim())
  if (!match) return null
  const iso = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null
}

function parsePrice(value: unknown): number | null {
  const text = String(value ?? '').replace(/NT\$|[$,\s]/g, '')
  return /^\d+(\.\d+)?$/.test(text) ? Number(text) : null
}

/** 欄位順序變了就停下來，不能照舊位置硬讀。 */
export function assertSheetHeader(header: unknown[] | undefined): void {
  if (!SHEET_HEADERS.every((title, i) => String(header?.[i] ?? '').trim() === title)) throw new Error('SHEET_HEADER_CHANGED')
}

/** 依取貨日＋電話（沒有可用電話就用姓名）把多個品項列合成一張單；有訂單編號時以編號區分。 */
export function groupSheetRows(values: unknown[][], from: string): { orders: SheetOrder[]; badRows: number[] } {
  const groups = new Map<string, SheetOrder>()
  const badRows: number[] = []
  values.forEach((row, index) => {
    const cell = (i: number) => String(row[i] ?? '').trim()
    if (index === 0 || !row.some(value => String(value ?? '').trim())) return
    const date = parseSheetDate(cell(3))
    if (!date) { badRows.push(index + 1); return }
    if (date < from) return
    const phone = digits(cell(5))
    const orderIds = [...new Set((cell(14).match(ORDER_ID) ?? []).map(id => id.toUpperCase()))]
    const isB2b = cell(2) === 'PEN'
    const key = [date, usablePhone(phone) ? phone : `name:${cell(4)}`, isB2b, cell(11), orderIds.join()].join('|')
    let order = groups.get(key)
    if (!order) {
      order = {
        rows: [], orderIds, source: cell(2), isB2b, payment: cell(0), statuses: [], date,
        time: cell(11), name: cell(4), phone, items: [], amount: 0,
      }
      groups.set(key, order)
    }
    order.rows.push(index + 1)
    if (!order.statuses.includes(cell(1))) order.statuses.push(cell(1))
    order.items.push({ name: cell(6), spec: cell(7), quantity: Number(cell(8)) || 0 })
    const price = parsePrice(cell(12))
    order.amount = order.amount === null || price === null ? null : order.amount + price
  })
  return { orders: [...groups.values()], badRows }
}

// 網站品名 → 訂單資料庫品名（去掉空白與 ｜ 之後比對）。查不到就不判斷，由人看。
const ITEM_NAMES: Record<string, string> = {
  北海道經典巴斯克乳酪: 'D原味巴斯克',
  檸檬巴斯克乳酪: 'D檸檬巴斯克',
  鹹蛋黃巴斯克乳酪: 'D鹹蛋黃巴斯克',
  草莓巴斯克乳酪: 'D草莓巴斯克',
  草莓檸檬巴斯克乳酪: 'D草莓檸檬巴斯克',
  北海道十勝戚風蛋糕: 'E十勝原味戚風蛋糕',
  檸檬蘋果戚風蛋糕: 'E檸檬蘋果戚風蛋糕',
  烤焦糖布丁戚風蛋糕: 'E烤焦糖布丁戚風蛋糕',
  綜合莓果戚風蛋糕: 'E綜合莓果戚風蛋糕',
  莓果巧克力戚風蛋糕: 'E莓果巧克力戚風蛋糕',
  綜合水果戚風蛋糕: 'E十勝綜合水果戚風蛋糕',
  十勝草莓莓果戚風蛋糕: 'E十勝草莓莓果戚風蛋糕',
  檸檬草莓戚風蛋糕: 'E檸檬草莓莓果戚風蛋糕',
  草莓巧克力莓果戚風蛋糕: 'E巧克力草莓莓果戚風蛋糕',
  北海道十勝低糖原味千層蛋糕: 'F北海道十勝低糖原味千層',
  北海道十勝低糖香草千層蛋糕: 'F北海道十勝低糖香草千層',
  巧克力布朗尼千層蛋糕: 'F法芙娜巧克力布朗尼千層',
  檸檬日本柚子千層蛋糕: 'F檸檬日本柚子千層',
  特濃靜岡焙茶拿鐵千層蛋糕: 'F靜岡焙茶千層',
  蜜香紅茶拿鐵千層蛋糕: 'F蜜香紅茶千層',
  北海道十勝莓果草莓千層蛋糕: 'H十勝低糖原味莓果草莓千層',
  檸檬日本柚子草莓千層蛋糕: 'H檸檬日本柚子草莓千層',
  卡士達十勝草莓千層蛋糕: 'H卡士達十勝草莓千層',
  巧克力莓果草莓千層蛋糕: 'H巧克力莓果草莓千層',
  經典提拉米蘇: 'A經典提拉米蘇',
  小山園抹茶提拉米蘇: 'A小山園抹茶米蘇',
  烤焦糖布丁摩卡提拉米蘇: 'A烤焦糖布丁摩卡米蘇',
  日本柚子蘋果乳酪提拉米蘇: 'A日本柚子蘋果乳酪米蘇',
  貝里詩奶酒提拉米蘇: 'A奶酒提拉米蘇',
  經典烤布丁乾濕分離: '焦糖烤布丁',
}
const compact = (name: string) => name.replace(/[\s｜|]/g, '')
const specOf = (spec: string) => (!spec || spec === '單個' ? '個' : spec)

function tally(items: Item[], keyOf: (item: Item) => string): string {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(keyOf(item), (counts.get(keyOf(item)) ?? 0) + item.quantity)
  return [...counts].map(([key, count]) => `${key}×${count}`).sort().join('、')
}

function itemNote(backend: BackendOrder, sheet: SheetOrder): string | null {
  const web = (backend.items ?? []).map(item => ({
    name: ITEM_NAMES[compact(item.name)] ?? '', spec: specOf(item.variant_name ?? ''), quantity: item.quantity,
  }))
  const listed = sheet.items.map(item => ({ ...item, spec: specOf(item.spec) }))
  const bySpec = (item: Item) => item.spec
  if (tally(web, bySpec) !== tally(listed, bySpec)) return '規格或數量不同'
  if (web.some(item => !item.name)) return '品名沒有對照，請人工看'
  // 客訂在訂單資料庫只寫「客訂」，內容在附註。
  if (listed.some(item => item.name === '客訂')) return '訂單資料庫寫「客訂」，請人工看品項'
  const full = (item: Item) => `${compact(item.name)} ${item.spec}`
  return tally(web, full) === tally(listed, full) ? null : '品項不同'
}

const STATUS_MAP: Record<string, string> = { 未付款: 'pending', 已付款: 'paid', 取貨並付款: 'completed', 取消: 'cancelled' }
const STATUS_LABEL: Record<string, string> = { pending: '待付款', paid: '已付款', preparing: '製作中', ready: '可取貨', completed: '已完成', cancelled: '已取消' }

const amountOf = (order: BackendOrder) => Number(order.final_price ?? order.total_price ?? 0)

const backendSide = (order: BackendOrder): ReconcileSide => ({
  orderId: order.order_id, name: order.customer_name, phone: order.phone,
  pickup: pickupTimeLabel(order.checkout_site, order.pickup_time), status: STATUS_LABEL[order.status] ?? order.status,
  items: (order.items ?? []).map(item => `${item.name} ${item.variant_name ?? ''} ×${item.quantity}`).join('、'), amount: amountOf(order),
})
const sheetSide = (order: SheetOrder): ReconcileSide => ({
  rows: order.rows, source: order.source, name: order.name, phone: order.phone, pickup: `${order.date} ${order.time}`,
  status: order.statuses.map(status => status || '空白').join('／'),
  items: order.items.map(item => `${item.name} ${item.spec} ×${item.quantity}`).join('、'), amount: order.amount,
})

function compare(backend: BackendOrder, sheet: SheetOrder): { bucket: 'status' | 'data' | 'review' | 'matched'; notes: string[] } {
  const notes: string[] = []
  if (backend.pickup_time.slice(0, 10) !== sheet.date) notes.push('取貨日不同')
  const backendHour = isPickupTimeUnconfirmed(backend.checkout_site, backend.pickup_time) ? null : /[ T](\d{2}):/.exec(backend.pickup_time)?.[1]
  const sheetHour = /(\d{1,2}):\d{2}/.exec(sheet.time)?.[1]?.padStart(2, '0')
  if (backendHour && sheetHour && backendHour !== sheetHour) notes.push('取貨時間不同')
  // 現金且價格 0 是「已入 POS」的記法，不是金額錯。
  const inPos = sheet.payment === '現金' && sheet.amount === 0
  if (sheet.amount === null) notes.push('訂單資料庫的價格不是數字')
  else if (!inPos && sheet.amount !== amountOf(backend)) notes.push('金額不同')
  const items = itemNote(backend, sheet)
  if (items) notes.push(items)

  const expected = sheet.statuses.length === 1 ? STATUS_MAP[sheet.statuses[0]] : undefined
  if (!expected) return { bucket: 'review', notes: [sheet.statuses.length > 1 ? '同一張單的付款狀態不一致' : '付款狀態無法對照', ...notes] }
  // 後台的製作中、可取貨都是已付款之後的階段。
  const actual = ['preparing', 'ready'].includes(backend.status) ? 'paid' : backend.status
  const sameStatus = actual === expected
  if (notes.length) return { bucket: 'data', notes: sameStatus ? notes : ['狀態不同', ...notes] }
  return sameStatus ? { bucket: 'matched', notes } : { bucket: 'status', notes: [`後台應為「${STATUS_LABEL[expected]}」`] }
}

export function reconcileOrders(backend: BackendOrder[], values: unknown[][], from: string, today: string): ReconcileResult {
  assertSheetHeader(values[0])
  const { orders: sheets, badRows } = groupSheetRows(values, from)
  const result: ReconcileResult = { status: [], data: [], review: [], backendOnly: [], sheetOnly: [], matched: [], days: [], badRows }
  const openBackend = new Set(backend)
  const openSheets = new Set(sheets)
  const directSheets = new Set<SheetOrder>()

  const pair = (order: BackendOrder, sheet: SheetOrder) => {
    openBackend.delete(order)
    openSheets.delete(sheet)
    const { bucket, notes } = compare(order, sheet)
    result[bucket].push({ backend: backendSide(order), sheet: sheetSide(sheet), notes })
  }

  // 1. 訂單編號
  for (const sheet of sheets) {
    if (!sheet.orderIds.length) continue
    const hits = backend.filter(order => sheet.orderIds.includes(order.order_id.toUpperCase()))
    if (hits.length === 1 && openBackend.has(hits[0])) { pair(hits[0], sheet); continue }
    openSheets.delete(sheet)
    hits.forEach(order => openBackend.delete(order))
    result.review.push({ sheet: sheetSide(sheet), notes: [hits.length ? '附註的訂單編號對到不只一張單' : '附註的訂單編號在後台找不到'] })
  }

  // 2. 電話＋取貨日；3. 電話＋金額（改過日期的單）。已取消的單只在沒有其他選擇時才拿來對。
  const byDate = (order: BackendOrder, sheet: SheetOrder) => order.pickup_time.slice(0, 10) === sheet.date
  const byAmount = (order: BackendOrder, sheet: SheetOrder) => amountOf(order) === sheet.amount
  for (const same of [byDate, byAmount]) {
    for (const sheet of [...openSheets]) {
      if (sheet.isB2b || !usablePhone(sheet.phone)) continue
      const all = [...openBackend].filter(order => digits(order.phone) === sheet.phone && same(order, sheet) &&
        (same !== byAmount || order.status !== 'completed'))
      const active = all.filter(order => order.status !== 'cancelled')
      // 改過日期的比對不碰已取消的單，避免把舊的取消單拉回來。
      const candidates = active.length || same === byAmount ? active : all
      // 有多張時，只有一張的品項、金額、日期完全相符才採用；仍分不出來就交給人。
      const exact = candidates.length > 1 ? candidates.filter(order => ['status', 'matched'].includes(compare(order, sheet).bucket)) : []
      const hits = exact.length === 1 ? exact : candidates
      if (!hits.length) continue
      const rivals = [...openSheets].filter(other => other !== sheet && !other.isB2b && other.phone === sheet.phone && same(hits[0], other))
      if (hits.length === 1 && !rivals.length) { pair(hits[0], sheet); continue }
      openSheets.delete(sheet)
      hits.forEach(order => {
        openBackend.delete(order)
        result.review.push({ backend: backendSide(order), sheet: sheetSide(sheet), notes: ['同一支電話有多張相似的單，請人工看'] })
      })
    }
  }

  for (const order of openBackend) {
    if (order.status !== 'cancelled') result.backendOnly.push({ backend: backendSide(order), notes: ['訂單資料庫沒有這張單，客人可能沒有轉貼到 LINE@'] })
  }
  for (const sheet of openSheets) {
    if (sheet.statuses.every(status => status === '取消')) continue
    if (!sheet.isB2b) directSheets.add(sheet)
    if (!sheet.isB2b && sheet.date >= today) {
      result.sheetOnly.push({ sheet: sheetSide(sheet), notes: [usablePhone(sheet.phone) ? '不是網站單，後台名額沒算到' : '電話不完整，無法對單'] })
    }
  }

  const days = new Map<string, { date: string; web: number; direct: number; b2b: number }>()
  const count = (date: string, key: 'web' | 'direct' | 'b2b') => {
    if (date < today) return
    const day = days.get(date) ?? { date, web: 0, direct: 0, b2b: 0 }
    day[key]++
    days.set(date, day)
  }
  backend.forEach(order => { if (order.status !== 'cancelled') count(order.pickup_time.slice(0, 10), 'web') })
  directSheets.forEach(sheet => count(sheet.date, 'direct'))
  sheets.forEach(sheet => { if (sheet.isB2b && !sheet.statuses.every(status => status === '取消')) count(sheet.date, 'b2b') })
  result.days = [...days.values()].sort((a, b) => a.date.localeCompare(b.date))

  const pickupOf = (entry: ReconcileEntry) => (entry.sheet ?? entry.backend)?.pickup ?? ''
  for (const key of ['status', 'data', 'review', 'backendOnly', 'sheetOnly', 'matched'] as const) {
    result[key].sort((a, b) => pickupOf(a).localeCompare(pickupOf(b)))
  }
  return result
}
