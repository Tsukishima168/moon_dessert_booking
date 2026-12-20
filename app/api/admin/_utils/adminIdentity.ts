import { createClient } from '@/lib/supabase-server';

/** off＝沒設定 ADMIN_EMAILS，只用密碼（不把店主鎖在外面）。 */
export type AdminIdentity = 'off' | 'signed_out' | 'not_allowed' | 'allowed';

/**
 * 後台第一道門：先用 ADMIN_EMAILS 名單內的 Google 帳號登入，才會核對密碼。
 * getUser 由 Supabase 伺服器驗證登入，不採信瀏覽器傳來的內容。
 */
export async function getAdminIdentity(): Promise<AdminIdentity> {
    const raw = (process.env.ADMIN_EMAILS ?? '').trim().toLowerCase();
    if (!raw) return 'off';
    const allowed = new Set(raw.split(/[\s,;]+/).filter(Boolean));

    try {
        const supabase = await createClient();
        const { data: { user }, error } = await supabase.auth.getUser();
        if (error || !user) return 'signed_out';
        // 只認 Google 回傳且驗證過的信箱；會員自己改得動的欄位不算。
        const matches = (user.identities ?? []).some(identity =>
            identity.provider === 'google' &&
            identity.identity_data?.email_verified === true &&
            allowed.has(String(identity.identity_data?.email ?? '').toLowerCase())
        );
        return matches ? 'allowed' : 'not_allowed';
    } catch {
        return 'signed_out';
    }
}
