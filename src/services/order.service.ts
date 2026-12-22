import { randomBytes } from 'crypto'
import { isOrderablePrice, isStoreOnlyCategory } from '@/lib/orderable'
import { isPickupOnlyItem } from '@/lib/delivery-type'
import { createAdminClient } from '@/lib/supabase-admin'
import type { OrderItem, PromoCodeValidation } from '@/lib/supabase'
import { claimGuestOrder, findRecentDuplicateOrder, insertOrder } from '@/src/repositories/order.repository'
import { EventBus } from '@/src/lib/event-bus'
import { after } from 'next/server'
import { DAY_BLOCK_MESSAGE, DELIVERY_TIME_SLOTS, getDayBlock, isDateKey, pickupSlotsFor } from '@/src/lib/business-days'
import { SHOP_CHECKOUT_SITE } from '@/src/lib/order-scope'
import {
  evaluateMenuItemAvailability,
  isMissingSupabaseRpcError,
  normalizeMenuItemAvailabilityResult,
  type MenuItemAvailabilitySettings,
} from '@/src/lib/menu-availability'
import { getDeliverySettings, getOrderRules, getBusinessHours } from '@/src/services/settings.service'
import { sanitizeOrderAttribution, clampAttributionField } from '@/src/lib/attribution'
import { formatPrice } from '@/lib/format-price'
import { validateCheckoutPromo, reserveCheckoutPromo, releaseCheckoutPromo, PromotionUnavailableError } from '@/src/services/promo-checkout.service'

export interface CreateOrderInput {
  customer_name: string
  phone: string
  email?: string
  pickup_time: string
  items: OrderItem[]
  total_price: string | number
  promo_code?: string
  discount_amount?: string | number
  original_price?: string | number
  final_price?: string | number
  payment_date?: string
  delivery_method?: string
  delivery_address?: string
  delivery_fee?: string | number
  delivery_notes?: string
  mbti_type?: string
  from_mbti_test?: boolean
  source_from?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
  utm_term?: string
  user_id?: string
}

export interface CreateOrderResult {
  orderId: string
  finalPrice: number
  /** 訂單實際上是否已屬於這位登入會員 */
  memberLinked: boolean
}

export class OrderValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrderValidationError'
  }
}

/**
 * insertOrder 已被呼叫之後發生的錯誤：DB 可能已提交訂單、只是回應失敗或後續處理拋錯，
 * 無法確定「訂單沒成立」。route 必須提醒顧客先確認訂單狀態，避免重複下單。
 * 原始錯誤保留在 cause，供 route 的 console.error 追查。
 * （寫入「之前」的失敗用一般 Error / OrderValidationError，代表訂單一定沒成立。）
 */
export class OrderPersistenceUncertainError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'OrderPersistenceUncertainError'
  }
}

interface MenuItemRow {
  id: string
  name: string
  is_available: boolean | null
  category_id?: string | null
  delivery_type?: string | null
}

interface MenuVariantRow {
  id: string
  menu_item_id: string
  variant_name: string | null
  price: number | string | null
}

interface CanonicalOrderItem extends OrderItem {
  menu_item_id: string
  variant_id: string
  pickup_only: boolean
}

interface PromoCodeUsageReservation {
  id: string
}

interface ReservationValidationRow {
  valid: boolean
  reason: string | null
}

interface CapacityValidationRow {
  available: boolean
  reason: string | null
}

interface MenuItemAvailabilityResult {
  available: boolean
  reason: string | null
}

function parsePrice(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0
  if (raw === null || raw === undefined) return 0
  const cleaned = String(raw).replace(/[^0-9.]/g, '')
  const value = cleaned === '' ? NaN : Number(cleaned)
  return Number.isFinite(value) ? value : 0
}

function getFirstRpcRow<T>(data: unknown): T | null {
  return Array.isArray(data) && data.length > 0 ? (data[0] as T) : null
}

function parsePickupTime(pickupTime: unknown): { date: string; slot: string } {
  const [date, slot = ''] = typeof pickupTime === 'string' ? pickupTime.trim().split(/\s+/) : []
  if (!isDateKey(date)) {
    throw new OrderValidationError('取貨日期格式錯誤')
  }

  return { date, slot }
}

/** 時段要和結帳頁提供的選項一致，不採信瀏覽器送來的任意文字。 */
function assertTimeSlot(date: string, slot: string, method: 'pickup' | 'delivery'): void {
  const slots = method === 'pickup' ? pickupSlotsFor(date) : DELIVERY_TIME_SLOTS
  if (!slots.includes(slot)) {
    throw new OrderValidationError(
      method === 'pickup' ? '這一天沒有這個取貨時段，請重新選擇' : '請重新選擇到貨時段'
    )
  }
}

function normalizeDeliveryMethod(
  deliveryMethod: string | undefined
): 'pickup' | 'delivery' {
  if (deliveryMethod === 'delivery') return 'delivery'
  if (deliveryMethod === undefined || deliveryMethod === 'pickup') return 'pickup'
  throw new OrderValidationError('取貨方式不正確')
}

function calculateDeliveryFee(
  deliveryMethod: string | undefined,
  subtotal: number,
  deliveryFee: number,
  freeDeliveryThreshold: number
): number {
  if (deliveryMethod !== 'delivery') return 0
  return freeDeliveryThreshold > 0 && subtotal >= freeDeliveryThreshold ? 0 : deliveryFee
}

export const MAX_QUANTITY = 1000

async function recalculateOrderPricing(items: OrderItem[]) {
  const adminClient = createAdminClient()

  const { data: menuItems, error: menuItemsError } = await adminClient
    .from('menu_items')
    .select('id, name, is_available, category_id, delivery_type')

  if (menuItemsError) {
    console.error('[recalculateOrderPricing] 無法讀取 menu_items，拒絕建立訂單:', menuItemsError.message)
    throw new Error('無法驗證商品價格，請稍後再試')
  }

  const { data: menuVariants, error: menuVariantsError } = await adminClient
    .from('menu_variants')
    // DB 實際欄位是 spec（無 variant_name），用 PostgREST 別名對齊 app 層命名
    .select('id, menu_item_id, variant_name:spec, price')

  if (menuVariantsError) {
    console.error('[recalculateOrderPricing] 無法讀取 menu_variants，拒絕建立訂單:', menuVariantsError.message)
    throw new Error('無法驗證商品價格，請稍後再試')
  }

  const menuItemRows = (menuItems ?? []) as MenuItemRow[]
  const variants = (menuVariants ?? []) as MenuVariantRow[]

  const quantities = new Map<string, number>()
  const canonicalItems: CanonicalOrderItem[] = items.map((item) => {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new OrderValidationError(`商品「${item.name}」數量格式錯誤`)
    }

    const compositeId = item.id || ''
    const exactVariantMatch = variants.find(
      (variant) =>
        compositeId.startsWith(`${variant.menu_item_id}-`) &&
        compositeId.endsWith(variant.id)
    )
    const fallbackVariantMatch = variants.find((variant) => {
      if (variant.variant_name !== (item.variant_name ?? '標準')) {
        return false
      }

      return menuItemRows.some(
        (menuItem) =>
          menuItem.id === variant.menu_item_id &&
          menuItem.name === item.name
      )
    })
    const matchedVariant = exactVariantMatch ?? fallbackVariantMatch

    if (!matchedVariant) {
      throw new OrderValidationError(`商品「${item.name}」規格已變更，請重新整理菜單後再試`)
    }

    const matchedMenuItem =
      menuItemRows.find((menuItem) => menuItem.id === matchedVariant.menu_item_id) ??
      menuItemRows.find((menuItem) => menuItem.name === item.name)

    if (!matchedMenuItem) {
      throw new OrderValidationError(`找不到商品「${item.name}」，請重新整理菜單後再試`)
    }

    if (matchedMenuItem.is_available === false) {
      throw new OrderValidationError(`商品「${matchedMenuItem.name}」目前不可訂購，請重新整理菜單`)
    }

    // 飲品一律門市供應（現做、冷熱當場決定），即使有價格也不開放線上訂購。
    if (isStoreOnlyCategory(matchedMenuItem.category_id)) {
      throw new OrderValidationError(`商品「${matchedMenuItem.name}」為門市供應，請至門市點購`)
    }

    const canonicalPrice = parsePrice(matchedVariant.price)
    if (!Number.isFinite(canonicalPrice) || canonicalPrice < 0) {
      throw new Error(`商品「${matchedMenuItem.name}」價格設定異常`)
    }
    // 0 元＝門市展示／門市限定，不開放線上訂購（不得以 $0 成立訂單）。
    if (!isOrderablePrice(canonicalPrice)) {
      throw new OrderValidationError(`商品「${matchedMenuItem.name}」為門市限定，無法線上訂購`)
    }

    // 同品項拆列、不同規格或以名稱配對，都按資料庫的商品 ID 合計。
    const quantity = (quantities.get(matchedMenuItem.id) ?? 0) + item.quantity
    if (quantity > MAX_QUANTITY) {
      throw new OrderValidationError(`商品「${matchedMenuItem.name}」一次最多訂 ${MAX_QUANTITY} 份，數量較多請直接用 LINE 聯絡我們`)
    }
    quantities.set(matchedMenuItem.id, quantity)

    return {
      quantity: item.quantity,
      id: `${matchedMenuItem.id}-${matchedVariant.id}`,
      name: matchedMenuItem.name,
      variant_name: matchedVariant.variant_name ?? '標準',
      price: canonicalPrice,
      menu_item_id: matchedMenuItem.id,
      variant_id: matchedVariant.id,
      pickup_only: isPickupOnlyItem(matchedMenuItem.delivery_type, matchedMenuItem.category_id),
    }
  })

  const subtotal = canonicalItems.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0
  )

  return { canonicalItems, subtotal }
}

/**
 * 公休日擋板：加休、每週公休、宅配不到貨日 → 拒絕訂單；特別開店日放行自取。
 * 判斷規則與結帳日曆共用 src/lib/business-days.ts。
 * 設定讀不到時 fail-open（不擋，維持原行為），避免因讀取失敗誤擋全部訂單。
 */
async function assertNotClosedDay(pickupDate: string, method: 'pickup' | 'delivery'): Promise<void> {
  let businessHours
  try {
    businessHours = await getBusinessHours()
  } catch (error) {
    console.error('[assertNotClosedDay] getBusinessHours 失敗，fail-open 略過公休檢查:', error)
    return
  }

  const block = getDayBlock(pickupDate, method, businessHours)
  if (block) throw new OrderValidationError(DAY_BLOCK_MESSAGE[block])
}

async function validateOrderAvailability(
  pickupTime: unknown,
  normalizedDeliveryMethod: 'pickup' | 'delivery',
  items: CanonicalOrderItem[]
): Promise<string> {
  const { date: pickupDate, slot } = parsePickupTime(pickupTime)
  await assertNotClosedDay(pickupDate, normalizedDeliveryMethod)
  assertTimeSlot(pickupDate, slot, normalizedDeliveryMethod)
  const adminClient = createAdminClient()

  const { data: reservationData, error: reservationError } = await adminClient.rpc(
    'validate_reservation',
    {
      pickup_date: pickupDate,
      is_rush_order: false,
    }
  )

  if (reservationError) {
    console.error('[validateOrderAvailability] validate_reservation error:', reservationError)
    throw new Error('無法驗證預訂日期，請稍後再試')
  }

  const reservation = getFirstRpcRow<ReservationValidationRow>(reservationData)
  if (!reservation?.valid) {
    throw new OrderValidationError(reservation?.reason ?? '此日期目前無法預訂')
  }

  const currentTime = new Date().toISOString()
  const uniqueMenuItemIds = [...new Set(items.map((item) => item.menu_item_id))]
  for (const menuItemId of uniqueMenuItemIds) {
    const availability = await checkMenuItemAvailabilityForOrder(
      adminClient,
      menuItemId,
      pickupDate,
      currentTime
    )
    if (!availability?.available) {
      throw new OrderValidationError(availability?.reason ?? '商品目前不可訂購')
    }
  }

  return `${pickupDate} ${slot}`
}

async function validateNewOrderCapacity(pickupDate: string, normalizedDeliveryMethod: 'pickup' | 'delivery') {
  const { data: capacityData, error: capacityError } = await createAdminClient().rpc(
    'check_daily_capacity',
    {
      check_date: pickupDate,
      delivery_method_param: normalizedDeliveryMethod,
    }
  )

  if (capacityError) {
    console.error('[validateNewOrderCapacity] check_daily_capacity error:', capacityError)
    throw new Error('無法驗證當日產能，請稍後再試')
  }

  const capacity = getFirstRpcRow<CapacityValidationRow>(capacityData)
  if (!capacity?.available) {
    throw new OrderValidationError(capacity?.reason ?? '當日已無可用名額')
  }
}

async function checkMenuItemAvailabilityForOrder(
  adminClient: ReturnType<typeof createAdminClient>,
  menuItemId: string,
  pickupDate: string,
  currentTime: string
): Promise<MenuItemAvailabilityResult | null> {
  const { data, error } = await adminClient.rpc(
    'check_menu_item_availability',
    {
      menu_item_id_param: menuItemId,
      delivery_date: pickupDate,
      p_current_time: currentTime,
    }
  )

  if (!error) {
    return normalizeMenuItemAvailabilityResult(data)
  }

  if (!isMissingSupabaseRpcError(error, 'check_menu_item_availability')) {
    console.error('[validateOrderAvailability] check_menu_item_availability error:', error)
    throw new Error('無法驗證商品可用性，請稍後再試')
  }

  const { data: settings, error: settingsError } = await adminClient
    .from('menu_item_availability')
    .select('is_available, available_from, available_until, unavailable_dates, available_weekdays, min_advance_hours')
    .eq('menu_item_id', menuItemId)
    .maybeSingle()

  if (settingsError) {
    console.error('[validateOrderAvailability] menu_item_availability fallback error:', settingsError)
    throw new Error('無法驗證商品可用性，請稍後再試')
  }

  return evaluateMenuItemAvailability(
    settings as MenuItemAvailabilitySettings | null,
    pickupDate,
    new Date(currentTime)
  )
}

/**
 * Server-side 優惠碼驗證（使用 admin client，不依賴瀏覽器 session）
 */
async function validatePromoCodeServer(code: string, amount: number, userId: string | null = null): Promise<PromoCodeValidation> {
  return validateCheckoutPromo(code, amount, userId)
}
async function reservePromoCodeUsage(code: string, amount: number, userId: string | null, orderId: string, discount: number): Promise<PromoCodeUsageReservation> {
  try { return await reserveCheckoutPromo(code, amount, userId, orderId, discount) }
  catch (error) {
    if (error instanceof PromotionUnavailableError) throw error
    throw new OrderValidationError(error instanceof Error ? error.message : '優惠碼暫時無法使用。')
  }
}
async function rollbackPromoCodeUsage(reservation: PromoCodeUsageReservation): Promise<void> {
  if (!(await releaseCheckoutPromo(reservation.id))) console.error('優惠名額尚未確認釋放，保留紀錄等待核對')
}

/**
 * 建立新訂單的完整業務流程：
 * 驗證手機格式 → 計算金額 → 生成 order_id → 寫入 DB → 觸發通知（fire-and-forget）
 * @param input - 前端送來的訂單資料（已通過 route 基本驗證）
 * @param authUserId - 從 supabase auth 取得的當前登入用戶 ID（未登入傳 null）
 * @returns 訂單 ID 與最終金額
 */
export async function createOrder(
  input: CreateOrderInput,
  authUserId: string | null
): Promise<CreateOrderResult> {
  if (input.user_id && input.user_id !== authUserId) {
    throw new OrderValidationError('登入資訊無法確認，請重新登入後再試。')
  }

  // 手機格式驗證（接受 +886、09XX 等台灣常見格式）
  const cleanedPhone = input.phone.replace(/[\s\-()+ ]/g, '')
  const phoneRegex = /^[0-9]{8,15}$/
  if (!phoneRegex.test(cleanedPhone)) {
    throw new OrderValidationError('手機號碼格式不正確')
  }

  const { canonicalItems, subtotal } = await recalculateOrderPricing(input.items)
  const [deliverySettings, orderRules] = await Promise.all([
    getDeliverySettings(),
    getOrderRules(),
  ])

  if (orderRules.minimum_order_amount > 0 && subtotal < orderRules.minimum_order_amount) {
    throw new OrderValidationError(
      `本店最低消費金額為 ${formatPrice(orderRules.minimum_order_amount)}`
    )
  }

  const normalizedDeliveryMethod = normalizeDeliveryMethod(input.delivery_method)
  if (normalizedDeliveryMethod === 'pickup' && !deliverySettings.pickup_available) {
    throw new OrderValidationError('目前未開放門市自取')
  }
  if (normalizedDeliveryMethod === 'delivery' && !deliverySettings.delivery_available) {
    throw new OrderValidationError('目前未開放宅配')
  }
  if (normalizedDeliveryMethod === 'delivery') {
    if (typeof input.delivery_address !== 'string' || !input.delivery_address.trim()) {
      throw new OrderValidationError('請填寫宅配地址')
    }
    const pickupOnlyItem = canonicalItems.find((item) => item.pickup_only)
    if (pickupOnlyItem) {
      throw new OrderValidationError(`商品「${pickupOnlyItem.name}」僅限門市自取，請改選門市自取或移除該商品`)
    }
  }

  const pickupTime = await validateOrderAvailability(
    input.pickup_time,
    normalizedDeliveryMethod,
    canonicalItems
  )

  const deliveryFee = calculateDeliveryFee(
    normalizedDeliveryMethod,
    subtotal,
    deliverySettings.delivery_fee,
    deliverySettings.free_delivery_threshold
  )

  let promoCode: string | null = null
  let discountAmount = 0
  let finalPrice = subtotal + deliveryFee
  let promoValidationError: string | null = null
  let promoUsageReservation: PromoCodeUsageReservation | null = null

  if (input.promo_code) {
    const normalizedPromoCode = input.promo_code.toUpperCase().trim()
    const promoValidation = await validatePromoCodeServer(normalizedPromoCode, subtotal, authUserId)
    promoCode = normalizedPromoCode
    if (promoValidation.valid) {
      discountAmount = promoValidation.discount_amount
      finalPrice = promoValidation.final_amount + deliveryFee
    } else {
      promoValidationError = promoValidation.message
    }
  }

  const originalPrice = subtotal
  const storedItems = canonicalItems.map(({ menu_item_id, variant_id, pickup_only, ...item }) => item)

  const orderId = `ORD-${randomBytes(8).toString('hex').toUpperCase()}`

  // R4：前端送來的歸因欄位不可信任（cookie/localStorage 壞掉、或有人直接打
  // /api/order）。一律經過長度上限（64 字）與格式驗證；mbti_type 格式不符
  // 或缺值一律當作沒有，絕不能讓建單失敗。from_mbti_test 不採信前端傳的布林
  // 值，改由伺服器依驗證後的 mbti_type 推導。
  const attribution = sanitizeOrderAttribution({
    mbti_type: input.mbti_type,
    utm_source: input.utm_source,
    utm_medium: input.utm_medium,
    utm_campaign: input.utm_campaign,
    utm_content: input.utm_content,
    utm_term: input.utm_term,
  })
  const sourceFrom = clampAttributionField(input.source_from) ?? 'shop'

  const orderData = {
    order_id: orderId,
    customer_name: input.customer_name,
    phone: input.phone,
    email: input.email ?? null,
    pickup_time: pickupTime,
    items: storedItems,
    total_price: finalPrice,
    original_price: originalPrice,
    final_price: finalPrice,
    discount_amount: discountAmount,
    promo_code: promoCode,
    payment_date: null,
    linepay_transaction_id: null,
    delivery_method: normalizedDeliveryMethod,
    delivery_address: input.delivery_address ?? null,
    delivery_fee: deliveryFee,
    delivery_notes: input.delivery_notes ?? null,
    mbti_type: attribution.mbti_type,
    from_mbti_test: attribution.from_mbti_test,
    checkout_site: SHOP_CHECKOUT_SITE,
    source_from: sourceFrom,
    utm_source: attribution.utm_source,
    utm_medium: attribution.utm_medium,
    utm_campaign: attribution.utm_campaign,
    utm_content: attribution.utm_content,
    utm_term: attribution.utm_term,
    user_id: authUserId,
    status: 'pending',
  } as const

  // 連點兩下、逾時後重送：10 分鐘內完全相同（含客人填寫內容）且仍待付款的單直接沿用，不再建第二張、不再重發通知。
  // 單次優惠碼若已隨原單核銷，先依原價與運費比對取回原單，避免重送被當成重複領用。
  const duplicateQuery = promoValidationError
    ? (({ final_price: _ignored, ...rest }) => rest)(orderData)
    : orderData
  const duplicate = await findRecentDuplicateOrder(duplicateQuery)
  if (duplicate) {
    let memberLinked = authUserId !== null && duplicate.user_id === authUserId
    let takenByOther = false
    // 先以訪客送單、登入後又重送：把原訂單補上會員（只補空值），不另建一張。
    if (authUserId && !memberLinked) {
      try {
        memberLinked = await claimGuestOrder(duplicate.order_id, authUserId)
        takenByOther = !memberLinked
      } catch (error) {
        // 訂單已成立，只是還沒綁定：回報未綁定，客人可在完成頁再按一次「存進護照」。
        console.error('[order] 沿用訂單時補會員失敗:', error)
      }
    }
    if (!takenByOther) {
      console.warn('[order] 重複送單，沿用既有訂單:', duplicate.order_id)
      return { orderId: duplicate.order_id, finalPrice: duplicate.final_price, memberLinked }
    }
  }

  if (promoValidationError) {
    throw new OrderValidationError(promoValidationError)
  }

  // 已成立的最後一張訂單仍可取回，只有新單才需要名額。寫入時 RPC 會再次鎖定並檢查。
  await validateNewOrderCapacity(pickupTime.slice(0, 10), normalizedDeliveryMethod)

  // ── 寫入邊界：從 insertOrder 被呼叫起，任何失敗都不能斷言「訂單沒成立」 ──
  // RPC 可能已提交、只是回應失敗；唯一能確定「沒寫入」的是 P0001（函式內 raise exception，交易已回滾）。
  let createdOrder: Awaited<ReturnType<typeof insertOrder>>
  if (promoCode) promoUsageReservation = await reservePromoCodeUsage(promoCode, subtotal, authUserId, orderId, discountAmount)
  try {
    createdOrder = await insertOrder(orderData)
  } catch (error) {
    const definitelyRolledBack = !!error && typeof error === 'object' &&
      'code' in error && error.code === 'P0001'
    if (promoUsageReservation && definitelyRolledBack) {
      // 回滾本身不得蓋掉原始錯誤的分類（否則寫入結果不明會被誤報成「尚未成立」）
      try {
        await rollbackPromoCodeUsage(promoUsageReservation)
      } catch (rollbackError) {
        console.error('優惠碼使用次數回滾失敗:', rollbackError)
      }
    }
    if (definitelyRolledBack) {
      throw new OrderValidationError(
        '當日已無可預訂名額，請選擇其他日期。'
      )
    }
    throw new OrderPersistenceUncertainError('訂單寫入結果不明', { cause: error })
  }

  try {
    console.log(`成功建立訂單: ${createdOrder.order_id}`)

    // Phase 2: emit("order.created") event bus
    // 所有後續副作用（加點、通知、integration）都由 event handlers 處理
    // after 由 Next.js 延長請求生命週期，避免回應後 serverless 中止通知。
    // 沒有 after context 的呼叫端改為等待；通知失敗不改變已成立的訂單。
    const dispatch = async () => {
      try {
        await EventBus.emit('order.created', {
          order: createdOrder,
          metadata: {
            createdAt: new Date().toISOString(),
            source: createdOrder.source_from ?? 'shop',
          },
        })
      } catch (error) {
        console.error('事件發送錯誤（不影響訂單）:', error)
      }
    }
    try {
      after(dispatch)
    } catch {
      await dispatch()
    }

    return {
      orderId: createdOrder.order_id,
      finalPrice,
      memberLinked: authUserId !== null && createdOrder.user_id === authUserId,
    }
  } catch (error) {
    // 寫入已成功，但回傳前拋錯：訂單其實已成立，同樣不能對顧客說「尚未成立」
    throw new OrderPersistenceUncertainError('訂單已寫入但後續處理失敗', { cause: error })
  }
}

/**
 * 驗證優惠碼並計算折扣金額
 * @param code - 優惠碼字串
 * @param subtotal - 訂單小計（未折扣）
 * @returns PromoCodeValidation 物件
 */
export async function applyPromoCode(
  code: string,
  subtotal: number,
  userId: string | null = null
): Promise<PromoCodeValidation> {
  return validatePromoCodeServer(code, subtotal, userId)
}
