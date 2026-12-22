import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase-server'
import { claimGuestOrder } from '@/src/repositories/order.repository'
import { orderPaymentCookieName, verifyOrderPaymentToken } from '@/src/lib/order-payment-token'
import { isSameOriginMutation } from '@/src/lib/request-origin'

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })

// POST /api/order/claim - 訪客登入後，把剛下的訂單存進自己的帳號
export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request)) return fail('請從本站重新操作。', 403)
  try {
    const { orderId } = await request.json().catch(() => ({}))
    if (typeof orderId !== 'string' || !orderId || orderId.length > 64) return fail('訂單編號不正確。', 400)

    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return fail('請先登入。', 401)

    const token = request.cookies.get(orderPaymentCookieName(orderId, 'claim'))?.value
    if (!verifyOrderPaymentToken(orderId, token, 'claim')) {
      return fail('這筆訂單無法從這裡存入，請用下單時的瀏覽器，在 24 小時內操作。', 403)
    }
    if (!await claimGuestOrder(orderId, user.id)) return fail('這筆訂單已在其他帳號。', 409)
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('存入護照失敗:', error)
    return fail('暫時無法存入，請稍後再試。', 500)
  }
}
