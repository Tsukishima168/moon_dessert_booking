import { NextRequest, NextResponse } from 'next/server'
import { ensureAdmin } from '../_utils/ensureAdmin'
import { createAdminClient } from '@/lib/supabase-admin'

export const dynamic = 'force-dynamic'
export async function GET(req: NextRequest) {
  const reply = (data: unknown, status: number) =>
    NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } })
  if (!await ensureAdmin(req)) return reply({ error: 'unauthorized' }, 401)
  const range = req.nextUrl.searchParams.get('range') ?? '30d'
  const days = new Map([['7d', 7], ['30d', 30], ['90d', 90], ['all', 0]]).get(range)
  if (days === undefined) return reply({ error: 'invalid_range' }, 400)
  try {
    const { data, error } = await createAdminClient().rpc('admin_journey_counts', { p_days: days })
    if (!error && data) return reply(data, 200)
  } catch { /* Never return DB details. */ }
  return reply({ error: 'unavailable' }, 503)
}
