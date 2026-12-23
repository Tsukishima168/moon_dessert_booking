import { NextRequest, NextResponse } from 'next/server'
import { ensureAdmin } from '@/app/api/admin/_utils/ensureAdmin'
import { DAY_BLOCK_LABEL, getDayBlock, parseBusinessDayRules } from '@/src/lib/business-days'
import { setOfflineOrders } from '@/src/lib/offline-capacity'
import {
  fetchBusinessSettings,
  fetchSettingVersion,
  replaceSettingVersion,
} from '@/src/repositories/settings.repository'

export const dynamic = 'force-dynamic'

const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(new Date())

// PUT /api/admin/capacity/offline { date, count } - 記錄站外已接幾張；count=0 復原
export async function PUT(request: NextRequest) {
  if (!(await ensureAdmin(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json().catch(() => null)
    const date = body?.date
    const count = body?.count
    const current = await fetchSettingVersion('daily_capacity')
    if (!current) return NextResponse.json({ error: '尚未設定每日接單上限，請先儲存產能設定' }, { status: 409 })

    const result = setOfflineOrders(current.setting_value, date, count)
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: 400 })
    if (count > 0) {
      if (date < taipeiToday()) return NextResponse.json({ error: '不能設定過去的日期' }, { status: 400 })
      const block = getDayBlock(date, 'pickup', parseBusinessDayRules((await fetchBusinessSettings()).business_hours))
      if (block) return NextResponse.json({ error: `${date} 是${DAY_BLOCK_LABEL[block]}日，沒有名額可扣` }, { status: 400 })
    }

    if (!(await replaceSettingVersion('daily_capacity', result.value, current.updated_at))) {
      return NextResponse.json({ error: '設定剛被更新，請重新整理後再試' }, { status: 409 })
    }
    return NextResponse.json({ success: true, data: result.value })
  } catch (error) {
    console.error('API 錯誤 - 更新站外佔用名額:', error)
    return NextResponse.json({ error: '儲存失敗，請稍後再試' }, { status: 500 })
  }
}
