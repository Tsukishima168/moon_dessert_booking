import { createHash } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase-admin'
import type { AdminSite } from '@/src/lib/order-scope'

type Channel = 'email' | 'discord'
type Outcome = 'sent' | 'skipped' | 'failed' | 'pending'

// 使用 notification_logs 既有 UUID 主鍵做互斥。同一張訂單的兩個管道可各自重試。
function reminderId(site: AdminSite, order: string, day: string, channel: Channel) {
  const hash = createHash('sha256').update(JSON.stringify(['pickup', site, order, day, channel])).digest('hex')
  return [hash.slice(0, 8), hash.slice(8, 12), '8' + hash.slice(13, 16), 'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-')
}

export async function deliverReminder(
  client: ReturnType<typeof createAdminClient>,
  order: { checkout_site: AdminSite; order_id: string; status: string },
  day: string,
  channel: Channel,
  send: () => Promise<boolean>
): Promise<Outcome> {
  const id = reminderId(order.checkout_site, order.order_id, day, channel)
  const field = channel === 'email' ? 'email_state' : 'discord_state'
  const log = () => client.from('notification_logs')
  const { error } = await log().insert({
    id, order_id: order.order_id, event_type: 'order.pickup_reminder',
    trigger_mode: 'scheduled', requested_channel: channel, current_status: order.status,
    email_state: channel === 'email' ? 'pending' : 'skipped',
    discord_state: channel === 'discord' ? 'pending' : 'skipped',
    email_message: '', discord_message: '', n8n_state: 'skipped', n8n_message: '',
  })
  if (error) {
    if (error.code !== '23505') throw error
    const previous = await log().select('email_state,discord_state').eq('id', id).single()
    if (previous.error) throw previous.error
    if (previous.data[field] === 'sent') return 'skipped'
    // 已有人處理或上次中斷、結果不明，避免重複寄送。
    if (previous.data[field] !== 'failed') return 'pending'
    const retry = await log().update({ [field]: 'pending' })
      .eq('id', id).eq(field, 'failed').select('id').maybeSingle()
    if (retry.error) throw retry.error
    if (!retry.data) return 'pending'
  }

  const state = await send().catch(() => false) ? 'sent' : 'failed'
  const saved = await log().update({ [field]: state }).eq('id', id).eq(field, 'pending').select('id').single()
  if (saved.error) return 'pending'
  return state
}
