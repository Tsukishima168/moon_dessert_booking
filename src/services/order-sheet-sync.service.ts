import { randomUUID } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase-admin'
import { DAY_BLOCK_LABEL, getDayBlock, parseBusinessDayRules } from '@/src/lib/business-days'
import { parseDailyCapacity, setOfflineOrders } from '@/src/lib/offline-capacity'
import { ADMIN_ORDER_SITES } from '@/src/lib/order-scope'
import { planSheetSync, statusSteps, type SheetLink, type SheetSnapshot, type SyncIssue, type SyncOrder, type SyncPlan } from '@/src/lib/order-sheet-sync'
import { findAdminOrderById, type UpdateOrderPayload } from '@/src/repositories/order.repository'
import { fetchBusinessSettings, fetchSettingVersion } from '@/src/repositories/settings.repository'
import { getCapacityWarning } from './order-capacity-warning.service'
import { updateAdminOrderWithStatusEffects } from './order-status-transition.service'

export interface SyncReport {
  mode: 'preview' | 'live'
  capturedAt: number
  matched: number
  changed: Array<{ orderId: string; rows: number[]; from: string; to: string; pickupTime?: string; pointsGranted?: number }>
  capacity: Array<{ date: string; previous: number; desired: number }>
  issues: SyncIssue[]
  linkedRows: number
}

export class SnapshotBusyError extends Error {}

const taipeiDate = (offset = 0) => new Date(Date.now() + (8 + offset * 24) * 3600000).toISOString().slice(0, 10)

async function readOrders(from: string): Promise<SyncOrder[]> {
  const client = createAdminClient()
  const rows: SyncOrder[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client.from('orders')
      .select('order_id,checkout_site,customer_name,phone,pickup_time,status,final_price,total_price,items,delivery_method,payment_date,updated_at')
      .in('checkout_site', ADMIN_ORDER_SITES).gte('pickup_time', from).order('order_id').range(offset, offset + 999)
    if (error) throw error
    rows.push(...(data as SyncOrder[] ?? []))
    if (!data || data.length < 1000) return rows
  }
}

async function readLinks(): Promise<SheetLink[]> {
  const client = createAdminClient()
  const rows: SheetLink[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client.from('shop_order_sheet_links').select('sheet_row_uuid,order_id')
      .order('sheet_row_uuid').range(offset, offset + 999)
    if (error) throw error
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) return rows
  }
}

async function acquire(snapshot: SheetSnapshot): Promise<string> {
  const now = new Date()
  const token = randomUUID()
  const { data, error } = await createAdminClient().from('shop_order_sheet_sync_state').update({
    lease_token: token, lease_until: new Date(now.getTime() + 120_000).toISOString(),
    last_snapshot_ms: snapshot.capturedAt, updated_at: now.toISOString(),
  }).eq('id', 1).lt('last_snapshot_ms', snapshot.capturedAt)
    .or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`).select('id').maybeSingle()
  if (error) throw error
  if (!data) throw new SnapshotBusyError('SNAPSHOT_BUSY_OR_STALE')
  return token
}

async function release(token: string, report: SyncReport | null) {
  const { error } = await createAdminClient().from('shop_order_sheet_sync_state').update({
    lease_token: null, lease_until: null, last_report: report, updated_at: new Date().toISOString(),
  }).eq('id', 1).eq('lease_token', token)
  if (error) console.error('[order-sheet-sync] release_failed', { code: error.code })
}

async function storeLinks(orderId: string, uuids: string[], existing: Map<string, string>): Promise<number> {
  if (uuids.some(uuid => existing.has(uuid) && existing.get(uuid) !== orderId)) throw new Error('LINK_CONFLICT')
  const fresh = uuids.filter(uuid => !existing.has(uuid))
  if (!fresh.length) return 0
  const { error } = await createAdminClient().from('shop_order_sheet_links').insert(fresh.map(uuid => ({ sheet_row_uuid: uuid, order_id: orderId })))
  if (error) throw error
  fresh.forEach(uuid => existing.set(uuid, orderId))
  return fresh.length
}

async function syncCapacity(plan: SyncPlan, report: SyncReport, live: boolean, today: string): Promise<void> {
  const [setting, settings] = await Promise.all([fetchSettingVersion('daily_capacity'), fetchBusinessSettings()])
  if (!setting) { report.issues.push({ rows: [], code: 'CAPACITY_NOT_CONFIGURED' }); return }
  const previous = parseDailyCapacity(setting.setting_value)
  const dates = new Set([...Object.keys(previous.offline_orders), ...Object.keys(plan.offline)])
  let next = previous
  const changes: SyncReport['capacity'] = []
  const businessDays = parseBusinessDayRules(settings.business_hours)
  for (const date of [...dates].sort()) {
    if (date < today || plan.blockedDates.includes(date)) continue
    const before = previous.offline_orders[date] ?? 0
    const desired = plan.offline[date] ?? 0
    if (before === desired) continue
    const block = desired > 0 ? getDayBlock(date, 'pickup', businessDays) : null
    if (block) { report.issues.push({ rows: [], date, code: `CAPACITY_CLOSED_${DAY_BLOCK_LABEL[block]}` }); continue }
    const result = setOfflineOrders(next, date, desired)
    if ('error' in result) { report.issues.push({ rows: [], date, code: 'CAPACITY_MANUAL_OVERRIDE' }); continue }
    next = result.value
    changes.push({ date, previous: before, desired })
  }
  if (changes.length && live) {
    const { data, error } = await createAdminClient().rpc('apply_shop_sheet_offline_capacity', {
      p_value: next, p_expected_updated_at: setting.updated_at, p_dates: changes.map(change => change.date).sort(),
    })
    if (error || data !== true) {
      report.issues.push({ rows: [], code: 'CAPACITY_CONFLICT_RETRY' })
      return
    }
  }
  report.capacity = changes
}

/** Snapshot processing is monotonic, re-entrant on later snapshots and never records success for a stale order. */
export async function runOrderSheetSync(snapshot: SheetSnapshot, cutoff: string, live: boolean): Promise<SyncReport> {
  const token = live ? await acquire(snapshot) : null
  let report: SyncReport | null = null
  try {
    const today = taipeiDate()
    const from = [cutoff, taipeiDate(-30)].sort().at(-1)!
    const [backend, links] = await Promise.all([readOrders(taipeiDate(-60)), readLinks()])
    const plan = planSheetSync(backend, snapshot.rows, links, from, today)
    report = { mode: live ? 'live' : 'preview', capturedAt: snapshot.capturedAt, matched: plan.orders.length,
      changed: [], capacity: [], issues: [...plan.issues], linkedRows: 0 }
    const knownLinks = new Map(links.map(link => [link.sheet_row_uuid, link.order_id]))
    const backendById = new Map(backend.map(order => [order.order_id, order]))
    for (const action of plan.orders) {
      const initial = backendById.get(action.orderId)!
      const steps = statusSteps(initial.status, action.targetStatus)!
      const hasChanges = steps.length > 0 || Boolean(action.pickupTime)
      if (!live) {
        if (hasChanges) report.changed.push({ orderId: action.orderId, rows: action.rows, from: initial.status, to: steps.at(-1) ?? initial.status, pickupTime: action.pickupTime })
        continue
      }
      try {
        let order = await findAdminOrderById(action.orderId)
        if (!order || order.status !== action.expectedStatus || order.updated_at !== action.expectedVersion) throw new Error('ORDER_VERSION_CONFLICT')
        if (action.pickupTime && await getCapacityWarning(order, { pickup_time: action.pickupTime, status: action.targetStatus })) throw new Error('PICKUP_CAPACITY_CONFLICT')
        report.linkedRows += await storeLinks(action.orderId, action.uuids, knownLinks)
        // Write paid before completed even when both are confirmed by a single sheet edit.
        // Existing status service performs the CAS, notifications, and triggers the existing award ledger.
        const phases: Array<string | undefined> = steps.length ? steps : action.pickupTime ? [undefined] : []
        for (let i = 0; i < phases.length; i++) {
          const status = phases[i]
          const payload: UpdateOrderPayload = {}
          if (i === 0 && action.pickupTime) payload.pickup_time = action.pickupTime
          if (status) payload.status = status
          if (status === 'paid' && !order.payment_date) payload.payment_date = new Date().toISOString()
          const result = await updateAdminOrderWithStatusEffects(order, payload)
          order = result.updatedOrder
          if (Object.values(result.notificationResult.channels).some(channel => channel.state === 'failed')) {
            report.issues.push({ rows: action.rows, orderId: action.orderId, code: 'NOTIFICATION_REVIEW' })
          }
        }
        let pointsGranted: number | undefined
        if (order.status === 'completed' && order.delivery_method === 'pickup' && order.user_id) {
          const { data: grant, error } = await createAdminClient().from('shop_pickup_points')
            .select('granted_points,granted_at,needs_review').eq('order_id', order.id).maybeSingle()
          if (error || grant?.needs_review || (grant && !grant.granted_at) ||
              (!grant && initial.status !== 'completed' && Date.parse(order.created_at) >= Date.parse('2026-12-24T01:00:00Z'))) {
            report.issues.push({ rows: action.rows, orderId: action.orderId, code: 'POINTS_REVIEW' })
          } else if (grant?.granted_at && initial.status !== 'completed') pointsGranted = grant.granted_points
        }
        if (hasChanges) report.changed.push({ orderId: action.orderId, rows: action.rows, from: initial.status, to: order.status, pickupTime: action.pickupTime, ...(pointsGranted !== undefined && { pointsGranted }) })
      } catch (error) {
        const knownCodes = ['ORDER_VERSION_CONFLICT', 'PICKUP_CAPACITY_CONFLICT', 'LINK_CONFLICT']
        const code = error instanceof Error && knownCodes.includes(error.message) ? error.message : 'ORDER_UPDATE_RETRY'
        report.issues.push({ rows: action.rows, orderId: action.orderId, code })
        plan.blockedDates.push(initial.pickup_time.slice(0, 10))
        if (action.pickupTime) plan.blockedDates.push(action.pickupTime.slice(0, 10))
      }
    }
    await syncCapacity(plan, report, live, today)
    return report
  } finally {
    if (token) await release(token, report)
  }
}
