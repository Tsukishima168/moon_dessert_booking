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
