import { createAdminClient } from '@/lib/supabase-admin'
import type { Order, OrderItem } from '@/lib/supabase'
import { ADMIN_ORDER_SITES, type AdminSite, SHOP_CHECKOUT_SITE } from '@/src/lib/order-scope'

// 後台完整訂單型別（含新欄位）
export interface AdminOrder {
  id: string
  order_id: string
  customer_name: string
  phone: string
  email: string | null
  pickup_time: string
  items: OrderItem[]
  total_price: number
  original_price: number
  final_price: number
  discount_amount: number
  promo_code: string | null
  payment_date: string | null
  payment_method: string | null
  linepay_transaction_id: string | null
  delivery_method: string
  delivery_address: string | null
  delivery_fee: number
  delivery_notes: string | null
  checkout_site: AdminSite
  user_id: string | null
  source_from: string
  admin_notes: string | null
  status: string
  created_at: string
  updated_at: string | null
}

export interface UpdateOrderPayload {
  pickup_time?: string
  items?: OrderItem[]
  total_price?: number
  original_price?: number
  final_price?: number
  discount_amount?: number
  promo_code?: string | null
  payment_method?: string | null
  linepay_transaction_id?: string | null
  status?: string
  payment_date?: string | null
  admin_notes?: string | null
  updated_at?: string
}

export interface InsertOrderPayload {
  order_id: string
  customer_name: string
  phone: string
  email: string | null
  pickup_time: string
  items: OrderItem[]
  total_price: number
  original_price: number
  final_price: number
  discount_amount: number
  promo_code: string | null
  payment_date: string | null
  linepay_transaction_id: string | null
  delivery_method: string
  delivery_address: string | null
  delivery_fee: number
  delivery_notes: string | null
  mbti_type: string | null
  from_mbti_test: boolean
  checkout_site: string
  source_from: string
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  utm_content: string | null
  utm_term: string | null
  user_id: string | null
  status: string
}

/** jsonb 會重排物件鍵的順序，比對品項前先把鍵排序 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** 同一位客人短時間內重送同一張單時，沿用既有訂單的時間窗（毫秒） */
export const DUPLICATE_ORDER_WINDOW_MS = 10 * 60 * 1000

/** 客人自己填的內容：任何一項不同就是更正過的新訂單，不能沿用舊單（例如補上過敏備註）。 */
const CUSTOMER_FIELDS = ['customer_name', 'email', 'delivery_address', 'delivery_notes', 'promo_code'] as const

/** null、空字串、前後空白視為相同 */
const normalizeText = (value: unknown): string => String(value ?? '').trim()

/**
 * 找 10 分鐘內同電話、同取貨時間、同取貨方式、同金額、同品項、同客人填寫內容、仍待付款的商城訂單。
 * 用來擋連點、逾時重送造成的重複訂單（重複會多發 Discord 與確認信）。
 * 已屬於會員的訂單只回給同一位會員；沒有會員的訂單由呼叫端決定是否認領。
 * 查詢失敗回傳 null，由呼叫端照常建單，不能因為防重複而擋住正常下單。
 */
export async function findRecentDuplicateOrder(
  payload: Pick<InsertOrderPayload, 'phone' | 'pickup_time' | 'delivery_method' | 'checkout_site' | 'items' | 'user_id' | typeof CUSTOMER_FIELDS[number]> & {
    final_price?: number
    original_price?: number
    delivery_fee?: number
  }
): Promise<{ order_id: string; final_price: number; user_id: string | null } | null> {
  try {
    const adminClient = createAdminClient()
    const since = new Date(Date.now() - DUPLICATE_ORDER_WINDOW_MS).toISOString()
    let query = adminClient
      .from('orders')
      .select('order_id, final_price, items, user_id, customer_name, email, delivery_address, delivery_notes, promo_code')
      .eq('checkout_site', payload.checkout_site)
      .eq('phone', payload.phone)
      .eq('pickup_time', payload.pickup_time)
      .eq('delivery_method', payload.delivery_method)
      .eq('status', 'pending')
      .gte('created_at', since)
    if (payload.final_price !== undefined) {
      query = query.eq('final_price', payload.final_price)
    } else {
      if (payload.original_price !== undefined) query = query.eq('original_price', payload.original_price)
      if (payload.delivery_fee !== undefined) query = query.eq('delivery_fee', payload.delivery_fee)
    }
    const { data, error } = await query
      .order('created_at', { ascending: false })
      .limit(5)
    if (error || !data) {
      if (error) console.error('重複訂單查詢失敗（照常建單）:', error)
      return null
    }
    const wanted = stableStringify(payload.items)
    const match = data.find((row) =>
      stableStringify(row.items) === wanted &&
      CUSTOMER_FIELDS.every((field) => normalizeText(row[field]) === normalizeText(payload[field])) &&
      (row.user_id == null || row.user_id === payload.user_id)
    )
    return match
      ? { order_id: String(match.order_id), final_price: Number(match.final_price), user_id: match.user_id ?? null }
      : null
  } catch (error) {
    console.error('重複訂單查詢失敗（照常建單）:', error)
    return null
  }
}

/**
 * 將訂單資料寫入 orders 資料表（使用 admin client 繞過 RLS）
 * @param payload - 完整的訂單欄位
 */
export async function insertOrder(payload: InsertOrderPayload): Promise<AdminOrder> {
  const adminClient = createAdminClient()
  const { data, error } = await adminClient.rpc('insert_order_with_capacity_check', {
    order_payload: payload,
  }).maybeSingle()
  if (error) {
    console.error('Supabase atomic order insert error:', error)
    throw error
  }
  if (!data) throw new Error('訂單建立後沒有收到資料')
  return data as AdminOrder
}

/**
 * 依訂單 ID 查詢單筆訂單（後台完整欄位）
 * @param orderId - 訂單 ID（格式 ORD{timestamp}）
 * @returns AdminOrder 物件，找不到時回傳 null
 */
export async function findAdminOrderById(
  orderId: string
): Promise<AdminOrder | null> {
  const adminClient = createAdminClient()
  const { data, error } = await adminClient
    .from('orders')
    .select('*')
    .eq('order_id', orderId)
    .in('checkout_site', ADMIN_ORDER_SITES)
    .maybeSingle()
  if (error) throw error
  return data as AdminOrder | null
}

/**
 * 更新訂單欄位（後台管理用）
 * @param previous - 讀取時的訂單版本
 * @param payload - 要更新的欄位（部分更新）
 * @returns 更新後的 AdminOrder
 */
export async function updateOrder(
  previous: AdminOrder,
  payload: UpdateOrderPayload
): Promise<AdminOrder | null> {
  const query = createAdminClient()
    .from('orders')
    .update(payload)
    .eq('order_id', previous.order_id)
    .eq('checkout_site', previous.checkout_site)
    .eq('status', previous.status)
  // 在同一筆 UPDATE 比對，防止讀取後到寫入前又有人改單。
  const versioned = previous.updated_at == null
    ? query.is('updated_at', null)
    : query.eq('updated_at', previous.updated_at)
  const { data, error } = await versioned.select('*').maybeSingle()
  if (error) throw error
  return data as AdminOrder | null
}

// 結帳成功頁摘要型別（僅含頁面實際需要的欄位）
// user_id 僅供伺服器端做「登入用戶擁有此訂單」的授權判斷，不可傳給前端元件渲染。
export interface OrderSuccessSummary {
  order_id: string
  status: string
  payment_method: string | null
  payment_date: string | null
  final_price: number
  items: OrderItem[]
  user_id: string | null
}

/**
 * 依訂單 ID 查詢結帳成功頁所需的訂單摘要欄位
 * @param orderId - 訂單 ID（格式 ORD{timestamp}）
 * @returns OrderSuccessSummary 物件，找不到時回傳 null
 */
export async function findOrderSuccessSummary(
  orderId: string,
  checkoutSite: string = SHOP_CHECKOUT_SITE
): Promise<OrderSuccessSummary | null> {
  const adminClient = createAdminClient()
  const { data, error } = await adminClient
    .from('orders')
    .select('order_id, status, payment_method, payment_date, final_price, items, user_id')
    .eq('order_id', orderId)
    .eq('checkout_site', checkoutSite)
    .maybeSingle()
  if (error) throw error
  return data as OrderSuccessSummary | null
}

/**
 * 把訪客訂單存進會員帳號：只補空白的 user_id，已屬於別人的訂單不改。
 * @returns 訂單現在是否屬於這位會員（重按也算成功）
 */
export async function claimGuestOrder(orderId: string, userId: string): Promise<boolean> {
  const adminClient = createAdminClient()
  const { data, error } = await adminClient
    .from('orders')
    .update({ user_id: userId })
    .eq('order_id', orderId)
    .eq('checkout_site', SHOP_CHECKOUT_SITE)
    .is('user_id', null)
    .select('order_id')
  if (error) throw error
  if (data?.length === 1) return true
  return (await findOrderSuccessSummary(orderId))?.user_id === userId
}

/**
 * 依用戶 ID 查詢該用戶所有訂單（依建立時間降序）
 * @param userId - Supabase auth user ID
 * @returns Order 陣列
 */
export async function findOrdersByUserId(
  userId: string,
  checkoutSite: string = SHOP_CHECKOUT_SITE
): Promise<Order[]> {
  const adminClient = createAdminClient()
  const { data, error } = await adminClient
    .from('orders')
    .select('*')
    .eq('user_id', userId)
    .eq('checkout_site', checkoutSite)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data || []) as Order[]
}

/**
 * 更新訂單狀態
 * @param orderId - 訂單 ID
 * @param status - 目標狀態字串
 */
export async function updateOrderStatus(
  orderId: string,
  status: string,
  checkoutSite: string = SHOP_CHECKOUT_SITE
): Promise<void> {
  const adminClient = createAdminClient()
  const { error } = await adminClient
    .from('orders')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('order_id', orderId)
    .eq('checkout_site', checkoutSite)
  if (error) throw error
}

/**
 * 查詢指定日期的已確認訂單數量（用於座位容量計算）
 * @param date - ISO 日期字串，格式 YYYY-MM-DD
 * @returns 訂單數量
 */
export async function countConfirmedOrdersByDate(
  date: string,
  checkoutSite: string = SHOP_CHECKOUT_SITE
): Promise<number> {
  const adminClient = createAdminClient()
  const { count, error } = await adminClient
    .from('orders')
    .select('*', { count: 'exact', head: true })
    .eq('checkout_site', checkoutSite)
    .like('pickup_time', `${date}%`)
    .in('status', ['pending', 'paid', 'confirmed', 'preparing', 'ready'])
  if (error) throw error
  return count ?? 0
}

/**
 * 查詢訂單列表（後台用），支援狀態篩選與筆數上限
 * @param status - 狀態篩選，'all' 或 undefined 表示不篩選
 * @param limit - 回傳筆數上限，預設 100
 * @returns Order 陣列
 */
export async function findAdminOrders(
  status?: string,
  limit: number = 100,
  sites: readonly AdminSite[] = ADMIN_ORDER_SITES,
  offset = 0
): Promise<Order[]> {
  const adminClient = createAdminClient()
  let query = adminClient
    .from('orders')
    .select('*')
    .in('checkout_site', sites)
    .order('created_at', { ascending: false })
    .order('order_id', { ascending: false })
    .range(offset, offset + limit - 1)

  if (status && status !== 'all') {
    query = query.eq('status', status)
  }

  const { data, error } = await query
  if (error) throw error
  return (data || []) as Order[]
}

export type UnpaidHold = Pick<
  AdminOrder,
  'order_id' | 'checkout_site' | 'customer_name' | 'phone' | 'email' | 'pickup_time' | 'delivery_method'
  | 'final_price' | 'total_price' | 'created_at' | 'updated_at'
>

/**
 * 佔用名額的未付款單：取貨日在 fromDate（含）之後、狀態待付款，依取貨日排序
 * @param fromDate - YYYY-MM-DD（pickup_time 是以日期開頭的文字，可直接比大小）
 */
export async function findUnpaidHolds(fromDate: string, limit: number): Promise<UnpaidHold[]> {
  const { data, error } = await createAdminClient()
    .from('orders')
    .select('order_id, checkout_site, customer_name, phone, email, pickup_time, delivery_method, final_price, total_price, created_at, updated_at')
    .in('checkout_site', ADMIN_ORDER_SITES)
    .eq('status', 'pending')
    .gte('pickup_time', fromDate)
    .order('pickup_time', { ascending: true })
    .order('order_id', { ascending: true })
    .limit(limit)
  if (error) throw error
  return (data || []) as UnpaidHold[]
}
