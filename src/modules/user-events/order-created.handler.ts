/**
 * order-created.handler.ts
 * EventBus 'order.created' → 寫入 user_events
 * Phase 2：跨站行為追蹤
 */
import { createAdminClient } from '@/lib/supabase-admin'

interface OrderCreatedPayload {
  order: {
    order_id: string
    user_id: string | null
    total_price: number
    items: unknown[]
    mbti_type: string | null
    from_mbti_test: boolean
  }
}

export async function handleOrderCreatedUserEvent(
  payload: Record<string, unknown>
): Promise<void> {
  const order = (payload as unknown as OrderCreatedPayload).order
  if (!order?.order_id) return
  // 訪客訂單也要記（user_id 存 NULL），否則下單數會遠少於實際訂單；用 metadata.order_id 對回 orders。

  try {
    const admin = createAdminClient()
    const { error } = await admin.rpc('insert_user_event_for_user', {
      p_user_id: order.user_id ?? null,
      p_event_type: 'order_placed',
      p_site: 'shop',
      p_metadata: {
        order_id: order.order_id,
        total_price: order.total_price,
        item_count: Array.isArray(order.items) ? order.items.length : 0,
        mbti_type: order.mbti_type,
        from_mbti_test: order.from_mbti_test,
      },
    }).abortSignal(AbortSignal.timeout(3000)) // 資料庫卡住時放棄並留 log，不拖到平台上限

    if (error) throw error
  } catch (err) {
    // fire-and-forget：失敗只 log，不影響訂單流程
    console.error('[user-events] order_placed insert failed:', err)
  }
}
