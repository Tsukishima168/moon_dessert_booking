import { adminOrderSites } from '@/src/lib/order-scope'
import { NextRequest, NextResponse } from 'next/server'
import { ensureAdmin } from '../../_utils/ensureAdmin'
import { csvEscape } from '@/src/lib/csv-cell'
import { createAdminClient } from '@/lib/supabase-admin'

interface ExportOrderItem {
  name: string
  variant_name?: string
  quantity: number
  price: number
}

interface ExportOrder {
  checkout_site: string
  order_id: string
  created_at: string
  customer_name: string
  phone: string
  pickup_time: string
  status: string
  items: ExportOrderItem[]
  final_price: number
  total_price: number
  payment_method: string | null
  admin_notes: string | null
  delivery_method: string | null
  delivery_address: string | null
  delivery_notes: string | null
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function toTaipeiStartBound(value: string): string {
  return DATE_ONLY_PATTERN.test(value) ? `${value}T00:00:00+08:00` : value
}

function toTaipeiEndBound(value: string): string {
  return DATE_ONLY_PATTERN.test(value) ? `${value}T23:59:59.999+08:00` : value
}

/** 建立時間改成台灣時間（YYYY-MM-DD HH:mm:ss），資料庫存的是 UTC */
function toTaipeiDateTime(value: string | null | undefined): string {
  const date = new Date(value ?? '')
  if (Number.isNaN(date.getTime())) return value ?? ''
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

function buildItemsSummary(items: ExportOrderItem[]): string {
  return items
    .map(item => {
      const v = item.variant_name ? `(${item.variant_name})` : ''
      return `${item.name}${v}x${item.quantity}`
    })
    .join(', ')
}

// GET /api/admin/orders/export?status=paid&date_from=2024-01-01&date_to=2024-01-31
export async function GET(request: NextRequest) {
  const isAdmin = await ensureAdmin(request)
  if (!isAdmin) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 })
  }

  try {
    const { searchParams } = request.nextUrl
    const sites = adminOrderSites(searchParams.get('site'))
    if (!sites) return NextResponse.json({ success: false, message: '無效訂單來源' }, { status: 400 })
    const status = searchParams.get('status')
    const dateFrom = searchParams.get('date_from')
    const dateTo = searchParams.get('date_to')

    const adminClient = createAdminClient()
    const orders: ExportOrder[] = []
    const batch = 500
    for (let offset = 0; ; offset += batch) {
      let query = adminClient
        .from('orders')
        .select('checkout_site, order_id, created_at, customer_name, phone, pickup_time, status, items, final_price, total_price, payment_method, admin_notes, delivery_method, delivery_address, delivery_notes')
        .in('checkout_site', sites)
        .order('created_at', { ascending: false })
        .order('order_id', { ascending: false })

      if (status && status !== 'all') {
        query = query.eq('status', status)
      }
      if (dateFrom) {
        query = query.gte('created_at', toTaipeiStartBound(dateFrom))
      }
      if (dateTo) {
        query = query.lte('created_at', toTaipeiEndBound(dateTo))
      }

      const { data, error } = await query.range(offset, offset + batch - 1)
      if (error) throw error
      orders.push(...(data || []) as ExportOrder[])
      if (!data || data.length < batch) break
    }

    const csvHeaders = [
      'order_id',
      'created_at',
      'customer_name',
      'customer_phone',
      'pickup_time',
      'status',
      'items_summary',
      'total_amount',
      'payment_method',
      'admin_notes',
      'checkout_site',
      'delivery_method',
      'delivery_address',
      'customer_notes',
    ]

    const rows = orders.map(o => [
      csvEscape(o.order_id),
      csvEscape(toTaipeiDateTime(o.created_at)),
      csvEscape(o.customer_name),
      csvEscape(o.phone),
      csvEscape(o.pickup_time),
      csvEscape(o.status),
      csvEscape(buildItemsSummary(o.items || [])),
      csvEscape(o.final_price ?? o.total_price ?? 0),
      csvEscape(o.payment_method),
      csvEscape(o.admin_notes),
      csvEscape(o.checkout_site),
      csvEscape(o.delivery_method),
      csvEscape(o.delivery_method === 'delivery' ? o.delivery_address : null),
      csvEscape(o.delivery_notes),
    ])

    const csv = '\uFEFF' + [csvHeaders.join(','), ...rows.map(r => r.join(','))].join('\n')

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': 'attachment; filename="orders_export.csv"',
      },
    })
  } catch (error) {
    console.error('匯出訂單 CSV 錯誤:', error)
    return NextResponse.json({ success: false, message: '匯出失敗' }, { status: 500 })
  }
}
