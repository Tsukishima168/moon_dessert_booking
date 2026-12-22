import { NextRequest, NextResponse } from 'next/server'
import { ensureAdmin } from '../../_utils/ensureAdmin'
import { createAdminClient } from '@/lib/supabase-admin'

interface ReorderItem {
  id: string
  sort_order: number
}

// PATCH /api/admin/menu/reorder
// body: { items: [{ id: string, sort_order: number }] }
export async function PATCH(req: NextRequest) {
  if (!(await ensureAdmin(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await req.json()
    const items: ReorderItem[] = body.items

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'items array is required' }, { status: 400 })
    }

    const adminClient = createAdminClient()

    const results = await Promise.all(
      items.map(({ id, sort_order }) =>
        adminClient
          .from('menu_items')
          .update({ sort_order })
          .eq('id', id)
          .select('id')
      )
    )

    // Supabase 更新失敗不會丟例外；沒更新到任何一列（商品已刪除）也算失敗。
    const failed = items.filter((_, index) => results[index].error || !results[index].data?.length)
    if (failed.length > 0) {
      console.error('PATCH /api/admin/menu/reorder 部分失敗:', failed.map((item) => item.id), results.find((r) => r.error)?.error)
      return NextResponse.json(
        { error: `有 ${failed.length} 項排序沒有存成功，請重新整理後再試`, failed_ids: failed.map((item) => item.id) },
        { status: 500 }
      )
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('PATCH /api/admin/menu/reorder error:', error)
    return NextResponse.json({ error: 'Failed to reorder menu items' }, { status: 500 })
  }
}
