import { NextResponse } from 'next/server';
import { readTvSnapshot } from '@/src/services/tv-display.service';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
export async function GET() {
  try {
    const data = await readTvSnapshot();
    // Only public presentation fields are returned, no order, member or staff records.
    return NextResponse.json(data, { headers });
  } catch {
    return NextResponse.json({ error: '看板資料暫時無法更新' }, { status: 503, headers });
  }
}
