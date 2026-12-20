import { randomUUID } from 'crypto';
import { createHash, timingSafeEqual } from 'crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { isSameOriginMutation } from '@/src/lib/request-origin';
import { createAdminClient } from '@/lib/supabase-admin';
import {
    clearAuthFailures,
    getClientIdentity,
    reportFailure,
    reserveAttempt,
} from '@/app/api/admin/_utils/adminAuthLimiter';
import { getAdminIdentity } from '@/app/api/admin/_utils/adminIdentity';
import { hashSessionToken, SESSION_MAX_AGE_S } from '@/app/api/admin/_utils/adminSession';

function secureCompare(input: string, expected: string): boolean {
    const inputHash = createHash('sha256').update(input).digest();
    const expectedHash = createHash('sha256').update(expected).digest();
    return timingSafeEqual(inputHash, expectedHash);
}

// POST /api/admin/auth - 驗證後台密碼
export async function POST(request: NextRequest) {
    if (!isSameOriginMutation(request)) return NextResponse.json({ success: false }, { status: 403 });
    try {
        const { password } = await request.json();

        const adminPassword = process.env.ADMIN_PASSWORD;
        if (!adminPassword) {
            console.error('[ADMIN_AUTH] ADMIN_PASSWORD is not configured');
            return NextResponse.json(
                { success: false, message: '伺服器尚未設定管理員密碼' },
                { status: 500 }
            );
        }

        if (typeof password !== 'string') {
            return NextResponse.json(
                { success: false, message: '密碼格式錯誤' },
                { status: 400 }
            );
        }

        // 帳號不符就不核對密碼，也不透露密碼對不對
        const identity = await getAdminIdentity();
        if (identity === 'signed_out' || identity === 'not_allowed') {
            return NextResponse.json(
                { success: false, identity, message: '請先用有後台權限的 Google 帳號登入' },
                { status: 403 }
            );
        }

        const clientId = getClientIdentity(request);
        const attempt = await reserveAttempt(clientId);
        if (!attempt.allowed) {
            return NextResponse.json(
                {
                    success: false,
                    message: `嘗試次數過多，請約 ${Math.ceil(attempt.retryAfterSeconds / 60)} 分鐘後再試`,
                    retry_after_seconds: attempt.retryAfterSeconds,
                },
                {
                    status: 429,
                    headers: { 'Retry-After': String(attempt.retryAfterSeconds) },
                }
            );
        }

        if (secureCompare(password, adminPassword)) {
            await clearAuthFailures(clientId);

            // 產生唯一 session token，存入 DB
            const token = randomUUID();
            const tokenHash = hashSessionToken(token, adminPassword);
            const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_S * 1000).toISOString();

            const supabase = createAdminClient();
            const { error: insertError } = await supabase
                .from('admin_sessions')
                .insert({ token: tokenHash, expires_at: expiresAt });

            if (insertError) {
                console.error('[ADMIN_AUTH] 無法建立 session:', insertError.message);
                return NextResponse.json(
                    { success: false, message: '登入失敗，請稍後再試' },
                    { status: 500 }
                );
            }

            // 清理過期 sessions（順手，不阻塞）
            supabase
                .from('admin_sessions')
                .delete()
                .lt('expires_at', new Date().toISOString())
                .then(() => {/* fire-and-forget */});

            const response = NextResponse.json({ success: true });
            response.cookies.set('admin_token', token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                sameSite: 'lax',
                path: '/',
                maxAge: SESSION_MAX_AGE_S,
            });
            return response;
        }

        // 回應後才做，回應時間不透露是否觸發通知
        after(() => reportFailure(clientId));

        return NextResponse.json(
            { success: false, message: '密碼錯誤' },
            { status: 401 }
        );
    } catch (error) {
        console.error('[ADMIN_AUTH] error:', error);
        return NextResponse.json(
            { success: false, message: '驗證失敗' },
            { status: 500 }
        );
    }
}

// DELETE /api/admin/auth - 登出，撤銷 session token
export async function DELETE(request: NextRequest) {
    if (!isSameOriginMutation(request)) return NextResponse.json({ success: false }, { status: 403 });
    const token = request.cookies.get('admin_token')?.value;

    const adminPassword = process.env.ADMIN_PASSWORD;
    if (token && adminPassword) {
        const supabase = createAdminClient();
        await supabase.from('admin_sessions').delete().eq('token', hashSessionToken(token, adminPassword));
    }

    const response = NextResponse.json({ success: true });
    response.cookies.set('admin_token', '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        path: '/',
        maxAge: 0,
    });
    return response;
}
