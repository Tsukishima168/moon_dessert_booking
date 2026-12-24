import { NextRequest, NextResponse } from 'next/server'
import { ensureAdmin } from '../../_utils/ensureAdmin'
import { findUnpaidHolds } from '@/src/repositories/order.repository'

export const dynamic = 'force-dynamic'

const LIMIT = 200

// GET /api/admin/orders/unpaid - 今天起取貨、仍待付款而佔用名額的訂單
export async function GET(request: NextRequest) {
  if (!(await ensureAdmin(request))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 })
  }
  try {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date())
    const data = await findUnpaidHolds(today, LIMIT + 1)
    return NextResponse.json({ success: true, data: data.slice(0, LIMIT), hasMore: data.length > LIMIT })
  } catch (error) {
    console.error('取得未付款佔用名額錯誤:', error)
    return NextResponse.json({ success: false, message: '取得未付款訂單失敗' }, { status: 500 })
  }
}
