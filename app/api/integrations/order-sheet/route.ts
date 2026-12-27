import { NextRequest, NextResponse } from 'next/server'
import { google } from 'googleapis'
import { isDateKey } from '@/src/lib/business-days'
import { parseSnapshot } from '@/src/lib/order-sheet-sync'
import { runOrderSheetSync, SnapshotBusyError } from '@/src/services/order-sheet-sync.service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60
const headers = { 'Cache-Control': 'no-store' }
const reply = (code: string, status: number) => NextResponse.json({ success: false, code }, { status, headers })
const MAX_BYTES = 1_500_000

/** Only the explicitly bound Apps Script OAuth project and its installer's Google subject may call this API. */
export async function POST(request: NextRequest) {
  const audience = process.env.ORDER_SHEET_SYNC_GOOGLE_AUDIENCE
  const subject = process.env.ORDER_SHEET_SYNC_GOOGLE_SUB
  const sheetId = process.env.ORDER_SHEET_SYNC_ID
  const cutoff = process.env.ORDER_SHEET_SYNC_FROM
  if (!audience || !subject || !sheetId || !cutoff || !isDateKey(cutoff)) return reply('SYNC_NOT_CONFIGURED', 503)
  const token = /^Bearer ([\w.-]+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token || token.length > 8192) return reply('UNAUTHORIZED', 401)
  try {
    const ticket = await new google.auth.OAuth2().verifyIdToken({ idToken: token, audience })
    if (ticket.getPayload()?.sub !== subject) return reply('UNAUTHORIZED', 401)
  } catch { return reply('UNAUTHORIZED', 401) }

  if (Number(request.headers.get('content-length')) > MAX_BYTES) return reply('SNAPSHOT_TOO_LARGE', 413)
  let snapshot
  try {
    const raw = await request.text()
    if (Buffer.byteLength(raw) > MAX_BYTES) return reply('SNAPSHOT_TOO_LARGE', 413)
    snapshot = parseSnapshot(JSON.parse(raw), sheetId)
  } catch { return reply('INVALID_SNAPSHOT_OR_HEADER', 400) }

  try {
    const live = process.env.ORDER_SHEET_SYNC_MODE === 'live' && !snapshot.dryRun
    const report = await runOrderSheetSync(snapshot, cutoff, live)
    return NextResponse.json({ success: true, report }, { headers })
  } catch (error) {
    if (error instanceof SnapshotBusyError) return reply('SNAPSHOT_BUSY_OR_STALE', 409)
    console.error('[order-sheet-sync] processing_failed')
    return reply('SYNC_RETRY', 503)
  }
}
