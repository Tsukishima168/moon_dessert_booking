import { createClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

interface ProfileUpdatePayload {
  full_name?: string;
  phone?: string;
}

interface ProfilePatchBody extends ProfileUpdatePayload {
  /** 結帳後順手存的聯絡資料：收件人不一定是會員本人，不能蓋掉已有的名字與電話。 */
  from_checkout?: boolean;
}

const hasText = (value: unknown) => typeof value === 'string' && value.trim() !== '';

/**
 * GET /api/user/profile
 * 取得已登入用戶的 profile
 */
export async function GET() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: '請先登入後再試。' }, { status: 401 });
    }

    const { data: profile, error } = await supabase
      .from('profiles')
      .select('id, email, full_name, phone, created_at')
      .eq('id', user.id)
      .maybeSingle();

    if (error) throw error;

    // 若 profiles 表沒有 full_name，fallback 到 Google user_metadata
    const metaName = user.user_metadata?.full_name ?? user.user_metadata?.name ?? null;
    const resolved = profile
      ? {
          ...profile,
          full_name: profile.full_name || metaName,
        }
      : { id: user.id, email: user.email, full_name: metaName };

    return NextResponse.json(resolved);
  } catch (error: unknown) {
    const message = '目前無法載入會員資料，請稍後重試。';
    console.error('[GET /api/user/profile] 錯誤:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * PATCH /api/user/profile
 * 更新已登入用戶的 profile（full_name, phone）
 */
export async function PATCH(request: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: '請先登入後再試。' }, { status: 401 });
    }

    const body = await request.json() as unknown;
    const { full_name, phone, from_checkout } = body as ProfilePatchBody;

    const updates: ProfileUpdatePayload = {};
    if (typeof full_name === 'string') updates.full_name = full_name.trim();
    if (typeof phone === 'string') updates.phone = phone.trim();

    if (from_checkout === true) {
      // 護照與地圖也讀同一列的 nickname／display_name，任何一個有值都算已經有名字。
      const { data: current, error: currentError } = await supabase
        .from('profiles')
        .select('full_name, nickname, display_name, phone')
        .eq('id', user.id)
        .maybeSingle();

      const alreadyNamed = [
        current?.full_name,
        current?.nickname,
        current?.display_name,
        user.user_metadata?.full_name,
        user.user_metadata?.name,
      ].some(hasText);

      // 查不到現況時寧可不存，也不要冒險蓋掉。
      if (currentError || alreadyNamed || !updates.full_name) delete updates.full_name;
      if (currentError || hasText(current?.phone) || !updates.phone) delete updates.phone;
      if (Object.keys(updates).length === 0) return NextResponse.json({ ok: true });
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: '沒有提供可更新的欄位' }, { status: 400 });
    }

    const { data, error } = await supabase
      .from('profiles')
      .upsert({ id: user.id, email: user.email, ...updates }, { onConflict: 'id' })
      .select('id, email, full_name, phone, created_at')
      .single();

    if (error) throw error;

    return NextResponse.json(data);
  } catch (error: unknown) {
    const message = '會員資料儲存失敗，請稍後重試。';
    console.error('[PATCH /api/user/profile] 錯誤:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
