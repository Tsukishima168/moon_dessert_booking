import { cookies } from 'next/headers';
import { createAdminClient } from '@/lib/supabase-admin';
import { isSameOriginMutation } from '@/src/lib/request-origin';
import { hashSessionToken } from './adminSession';

export async function ensureAdmin(request?: Request): Promise<boolean> {
    if (request && !isSameOriginMutation(request)) return false;
    const cookieStore = await cookies();
    const token = cookieStore.get('admin_token')?.value;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (!token || !adminPassword) return false;

    try {
        const supabase = createAdminClient();
        const { data, error } = await supabase
            .from('admin_sessions')
            .select('token')
            .eq('token', hashSessionToken(token, adminPassword))
            .gt('expires_at', new Date().toISOString())
            .single();

        return !error && !!data;
    } catch {
        return false;
    }
}
