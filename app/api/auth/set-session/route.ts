import { createServerClient } from '@supabase/ssr';
import { NextRequest, NextResponse } from 'next/server';
import { isSameOriginMutation } from '@/src/lib/request-origin';
import { appendSharedCookies, expireSupabaseCookies, readAuthCookies, toSharedCookies } from '@/src/lib/shared-auth-cookies';

/**
 * POST /api/auth/set-session
 *
 * Client-side callback 完成 exchangeCodeForSession 後呼叫此 API，
 * 讓 Server 端也能透過 SSR Cookie 讀取到 session。
 *
 * Client 端的 supabase-js 已經把 session 存到 localStorage，
 * 這個 API 純粹是為了讓 Server Components (admin layout 等) 也能看到 session。
 */
export async function POST(request: NextRequest) {
    if (!isSameOriginMutation(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    try {
        const { access_token, refresh_token } = await request.json();

        if (typeof access_token !== 'string' || !access_token || typeof refresh_token !== 'string' || !refresh_token) {
            return NextResponse.json({ error: 'Missing tokens' }, { status: 400 });
        }

        const response = NextResponse.json({ success: true });
        const cookieHeader = request.headers.get('cookie');

        const supabase = createServerClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
            {
                cookieEncoding: 'raw',
                cookies: {
                    getAll: () => readAuthCookies(cookieHeader),
                    setAll: cookiesToSet =>
                        appendSharedCookies(response.headers, toSharedCookies(cookiesToSet, cookieHeader), request.nextUrl),
                },
            }
        );

        // 設定 session → supabase SSR 會自動將 token 寫入 response cookies
        const { data, error } = await supabase.auth.setSession({ access_token, refresh_token });
        if (error || !data.user || !data.session) {
            // Discard provisional cookies if verification failed.
            return NextResponse.json({ error: 'Unable to verify session' }, { status: 401 });
        }

        return response;
    } catch (error) {
        console.error('POST /api/auth/set-session error:', error);
        return NextResponse.json({ error: 'Failed to set session' }, { status: 500 });
    }
}

export async function DELETE(request: NextRequest) {
    if (!isSameOriginMutation(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const response = NextResponse.json({ success: true });
    // 讀原始 Cookie 標頭：框架逐筆解碼會丟掉切在 %XX 中間的分段，那些 cookie 就清不掉
    appendSharedCookies(
        response.headers,
        expireSupabaseCookies(request.headers.get('cookie')),
        request.nextUrl
    );
    return response;
}
