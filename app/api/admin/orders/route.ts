import { adminOrderSites } from '@/src/lib/order-scope'
import { NextRequest, NextResponse } from 'next/server'
import { ensureAdmin } from '../_utils/ensureAdmin'
import { findAdminOrders } from '@/src/repositories/order.repository'

// GET /api/admin/orders?status=pending&limit=100
export async function GET(request: NextRequest) {
  const isAdmin = await ensureAdmin(request)
  if (!isAdmin) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 })
  }
  try {
    const { searchParams } = request.nextUrl
    const sites = adminOrderSites(searchParams.get('site'))
    if (!sites) return NextResponse.json({ success: false, message: '無效訂單來源' }, { status: 400 })
    const status = searchParams.get('status') ?? undefined
    const limit = Math.max(1, Math.min(500, parseInt(searchParams.get('limit') ?? '100', 10) || 100))
    const offset = Number(searchParams.get('offset') || 0)
    if (!Number.isSafeInteger(offset) || offset < 0) return NextResponse.json({ success: false, message: '無效頁碼' }, { status: 400 })
    const data = await findAdminOrders(status, limit + 1, sites, offset)
    return NextResponse.json({ success: true, data: data.slice(0, limit), hasMore: data.length > limit })
  } catch (error) {
    console.error('取得訂單列表錯誤:', error)
    return NextResponse.json({ success: false, message: '取得訂單失敗' }, { status: 500 })
  }
}
