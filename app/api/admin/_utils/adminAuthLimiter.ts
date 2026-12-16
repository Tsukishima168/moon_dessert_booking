/**
 * 後台登入錯誤次數限制（Supabase 共享狀態，跨 serverless instance 有效）。
 * 先寫入一筆「失敗」再計數，同時大量送出也繞不過；登入成功才清掉。
 * 資料庫異常時一律不放行。
 */
import { NextRequest } from 'next/server';
import { createHash } from 'crypto';
import { createAdminClient } from '@/lib/supabase-admin';
import { sendDiscordNotify } from '@/lib/notifications';

const MAX_ATTEMPTS = Number(process.env.ADMIN_AUTH_MAX_ATTEMPTS) || 5;
const LOCKOUT_MS = Number(process.env.ADMIN_AUTH_LOCKOUT_MS) || 30 * 60 * 1000;
// 換很多 IP、每個都不到上限的分散猜測：總數到這裡也要通知。
const ALERT_TOTAL = 10;
// 通知節流用的標記列；真正的來源代號是 64 碼雜湊，不會撞名。
const ALERT_MARKER = 'alert-sent';

type Attempt = { allowed: boolean; retryAfterSeconds: number };

const lockoutStart = () => new Date(Date.now() - LOCKOUT_MS).toISOString();

/**
 * 只認 Vercel 填入的 x-real-ip。User-Agent、cf-connecting-ip 都由對方自己填，
 * 納入計算等於讓對方每次重新計次。日後若在前面加代理（例如 Cloudflare），這裡要一起改。
 */
export function getClientIdentity(request: NextRequest): string {
    const ip = request.headers.get('x-real-ip')?.trim() || 'unknown';
    return createHash('sha256').update(ip).digest('hex');
}

export async function reserveAttempt(clientId: string): Promise<Attempt> {
    try {
        const supabase = createAdminClient();
        const { data: recent, error } = await supabase
            .from('admin_auth_attempts')
            .select('attempted_at')
            .eq('client_id', clientId)
            .gte('attempted_at', lockoutStart())
            .order('attempted_at', { ascending: false })
            .limit(MAX_ATTEMPTS);
        if (error || !recent) throw error ?? new Error('no data');

        // 鎖定中不再寫入，鎖定時間才不會被一直延長。
        if (recent.length >= MAX_ATTEMPTS) {
            const ends = new Date(recent[MAX_ATTEMPTS - 1].attempted_at).getTime() + LOCKOUT_MS;
            return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((ends - Date.now()) / 1000)) };
        }

        const { error: insertError } = await supabase
            .from('admin_auth_attempts')
            .insert({ client_id: clientId });
        if (insertError) throw insertError;

        const { count, error: countError } = await supabase
            .from('admin_auth_attempts')
            .select('*', { count: 'exact', head: true })
            .eq('client_id', clientId)
            .gte('attempted_at', lockoutStart());
        if (countError || count === null) throw countError ?? new Error('no count');

        return { allowed: count <= MAX_ATTEMPTS, retryAfterSeconds: Math.ceil(LOCKOUT_MS / 1000) };
    } catch {
        console.warn('[adminAuthLimiter] DB error — failing closed');
        return { allowed: false, retryAfterSeconds: 60 };
    }
}

/** 密碼錯誤後呼叫：清掉過期紀錄，剛被鎖定或總數異常時通知店主（每個鎖定週期最多一次）。 */
export async function reportFailure(clientId: string): Promise<void> {
    try {
        const supabase = createAdminClient();
        const since = lockoutStart();
        await supabase.from('admin_auth_attempts').delete().lt('attempted_at', since);

        const failures = () => supabase
            .from('admin_auth_attempts')
            .select('*', { count: 'exact', head: true })
            .gte('attempted_at', since);
        const [mine, total, alerted] = await Promise.all([
            failures().eq('client_id', clientId),
            failures().neq('client_id', ALERT_MARKER),
            failures().eq('client_id', ALERT_MARKER),
        ]);
        if (mine.error || total.error || alerted.error || alerted.count) return;
        if ((mine.count ?? 0) < MAX_ATTEMPTS && (total.count ?? 0) < ALERT_TOTAL) return;

        const { error } = await supabase.from('admin_auth_attempts').insert({ client_id: ALERT_MARKER });
        if (error) return;
        const minutes = Math.round(LOCKOUT_MS / 60_000);
        await sendDiscordNotify(
            `🔐 後台登入異常：${minutes} 分鐘內輸錯密碼 ${total.count} 次，已擋下錯誤過多的來源。\n` +
            '如果不是你本人輸錯，請更換 ADMIN_PASSWORD 並重新部署，所有已登入的裝置會一起登出。'
        );
    } catch {
        console.warn('[adminAuthLimiter] reportFailure error');
    }
}

export async function clearAuthFailures(clientId: string): Promise<void> {
    try {
        const { error } = await createAdminClient()
            .from('admin_auth_attempts')
            .delete()
            .eq('client_id', clientId);
        if (error) throw error;
    } catch {
        console.warn('[adminAuthLimiter] clearAuthFailures DB error');
    }
}
