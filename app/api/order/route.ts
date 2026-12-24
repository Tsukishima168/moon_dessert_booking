import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase-server'
import {
  createOrder,
  MAX_QUANTITY,
  OrderPersistenceUncertainError,
  OrderValidationError,
} from '@/src/services/order.service'
import { setConsent } from '@/src/repositories/marketing.repository'
import { generateOrderPaymentToken, orderPaymentCookieName, ORDER_PAYMENT_TOKEN_TTL_S } from '@/src/lib/order-payment-token'
import { checkOrderCreateRateLimit } from '@/src/lib/order-rate-limit'
import { isSameOriginMutation } from '@/src/lib/request-origin'

// 伺服器端上限，數字比照 map 站 api/map-order.ts；結帳頁備註上限 300 字，正常訂單不會碰到。
const MAX_ITEMS_COUNT = 100
const TEXT_LIMITS = [
  { field: 'customer_name', label: '姓名', max: 100 },
  { field: 'phone', label: '電話', max: 30 },
  { field: 'email', label: 'Email', max: 254 },
  { field: 'delivery_notes', label: '備註', max: 1000 },
  { field: 'delivery_address', label: '地址', max: 500 },
] as const

// POST /api/order - 建立新訂單
export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request)) return NextResponse.json({ success: false, message: '請從本站重新操作。' }, { status: 403 })
  let orderCreated = false
  try {
    const body = await request.json()

    // 必填欄位守衛
    const { customer_name, phone, pickup_time, items, total_price } = body
    if (!customer_name || !phone || !pickup_time || !items || total_price === undefined || total_price === null) {
      return NextResponse.json(
        { success: false, message: '缺少必要欄位' },
        { status: 400 }
      )
    }
    for (const { field, label, max } of TEXT_LIMITS) {
      const value = body[field]
      if (value === undefined || value === null) continue
      if (typeof value !== 'string') {
        return NextResponse.json({ success: false, message: `${label}格式不正確，請重新填寫` }, { status: 400 })
      }
      if (value.length > max) {
        return NextResponse.json({ success: false, message: `${label}太長了，請控制在 ${max} 字以內` }, { status: 400 })
      }
    }
    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { success: false, message: '購物車是空的' },
        { status: 400 }
      )
    }

    if (items.length > MAX_ITEMS_COUNT) {
      return NextResponse.json(
        { success: false, message: `每筆訂單最多可填 ${MAX_ITEMS_COUNT} 列商品` },
        { status: 400 }
      )
    }

    // 驗證每個 item 的結構：name(string), quantity(正整數), price(number/string)
    for (const item of items) {
      if (typeof item !== 'object' || item === null) {
        return NextResponse.json(
          { success: false, message: '商品資料格式錯誤' },
          { status: 400 }
        )
      }
      if (
        typeof item.name !== 'string' || item.name.trim() === '' || item.name.length > 200 ||
        [item.id, item.variant_name].some(value => value != null && (typeof value !== 'string' || value.length > 200))
      ) {
        return NextResponse.json(
          { success: false, message: '商品名稱缺失或格式錯誤' },
          { status: 400 }
        )
      }
      if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity < 1) {
        return NextResponse.json(
          { success: false, message: `商品「${item.name}」數量必須為正整數` },
          { status: 400 }
        )
      }
      if (item.quantity > MAX_QUANTITY) {
        return NextResponse.json(
          { success: false, message: `商品「${item.name}」一次最多訂 ${MAX_QUANTITY} 份，數量較多請直接用 LINE 聯絡我們` },
          { status: 400 }
        )
      }
      const p = Number(item.price)
      if (item.price === undefined || item.price === null || !Number.isFinite(p) || p < 0) {
        return NextResponse.json(
          { success: false, message: `商品「${item.name}」價格格式錯誤` },
          { status: 400 }
        )
      }
    }

    // 靜態欄位格式過關後再計每分鐘限流，避免客人單純漏填表單也扣掉額度；任何合法請求進 DB 前一律受限。
    const rateCheck = await checkOrderCreateRateLimit(request)
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { success: false, message: '送出次數太頻繁，請稍候一分鐘再試。' },
        { status: 429, headers: { 'Retry-After': String(rateCheck.retryAfterSec ?? 60) } }
      )
    }

    // 取得登入用戶（允許未登入）
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()

    const { orderId, finalPrice, memberLinked } = await createOrder(body, user?.id ?? null)
    orderCreated = true

    // 行銷 opt-in：結帳勾選「接收優惠資訊」→ 寫入同意（綁真實訂單 email，非阻斷）
    if (body.marketing_consent === true && typeof body.email === 'string' && body.email) {
      try {
        await setConsent(body.email, true, 'checkout')
      } catch (consentError) {
        console.error('寫入行銷同意失敗（不影響訂單）:', consentError)
      }
    }

    const response = NextResponse.json({
      success: true,
      order_id: orderId,
      member_linked: memberLinked,
      final_price: finalPrice,
      finalPrice,
      message: '訂單建立成功！我們已收到您的預訂。',
    })
    const paymentToken = generateOrderPaymentToken(orderId)
    if (paymentToken) {
      response.cookies.set(orderPaymentCookieName(orderId), paymentToken, {
        httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict',
        path: '/api/payment/linepay/request', maxAge: ORDER_PAYMENT_TOKEN_TTL_S,
      })
    }
    // 還沒綁定會員：發一張只有這個瀏覽器有的憑證，登入後可把訂單存進護照（/api/order/claim）。
    const claimToken = memberLinked ? null : generateOrderPaymentToken(orderId, 'claim')
    if (claimToken) {
      response.cookies.set(orderPaymentCookieName(orderId, 'claim'), claimToken, {
        httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict',
        path: '/api/order/claim', maxAge: ORDER_PAYMENT_TOKEN_TTL_S,
      })
    }
    return response
  } catch (error) {
    console.error('API 錯誤 - 建立訂單:', error)

    // 驗證類錯誤：訂單一定沒成立，回原始提示讓顧客修正
    if (!orderCreated && error instanceof OrderValidationError) {
      return NextResponse.json({ success: false, message: error.message }, { status: 400 })
    }

    // 寫入結果不明（insertOrder 已被呼叫）：訂單可能已成立，絕不能說「尚未成立」，避免顧客重複下單
    if (orderCreated || error instanceof OrderPersistenceUncertainError) {
      return NextResponse.json(
        {
          success: false,
          message: '尚未取得訂單確認，請先至會員中心或透過 LINE 確認是否成立，避免重複下單。',
        },
        { status: 500 }
      )
    }

    // 其餘錯誤都發生在寫入之前（解析、驗證、價格／日期／產能／商品可用性檢查）：訂單一定沒成立
    return NextResponse.json(
      { success: false, message: '目前無法完成下單，訂單尚未成立，請稍後再試。' },
      { status: 500 }
    )
  }
}
