import { NextRequest, NextResponse } from 'next/server';
import { ensureAdmin } from '@/app/api/admin/_utils/ensureAdmin';
import { readTvSnapshot, readTvConfig, saveTvConfig } from '@/src/services/tv-display.service';
import { normalizeTvSettings, validateTvSettings } from '@/src/lib/tv-display';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
export async function GET() {
  if (!(await ensureAdmin())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  try { return NextResponse.json(await readTvSnapshot(), { headers }); }
  catch { return NextResponse.json({ error: '無法讀取看板設定' }, { status: 503, headers }); }
}
export async function PUT(request: NextRequest) {
  if (!(await ensureAdmin(request))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
  try {
    const text = await request.text();
    if (text.length > 20000) return NextResponse.json({ error: '設定內容過大' }, { status: 400, headers });
    let body;
    try { body = JSON.parse(text); } catch { return NextResponse.json({ error: 'JSON 格式不正確' }, { status: 400, headers }); }
    if (!body || (body.version !== null && typeof body.version !== 'string')) return NextResponse.json({ error: '缺少設定版本' }, { status: 400, headers });
    const invalid = validateTvSettings(body.config);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400, headers });
    const saved = await saveTvConfig(normalizeTvSettings(body.config), body.version);
    if (!saved) return NextResponse.json({ error: '設定已被其他店員更新，請重新整理後再儲存。' }, { status: 409, headers });
    const updated = await readTvConfig();
    return NextResponse.json({ ok: true, config: updated.config, version: updated.version }, { headers });
  } catch {
    return NextResponse.json({ error: '儲存失敗，請稍後再試' }, { status: 500, headers });
  }
}
