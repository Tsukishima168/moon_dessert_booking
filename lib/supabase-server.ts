import { createServerClient } from '@supabase/ssr';
import { headers } from 'next/headers';
import { readAuthCookies } from '@/src/lib/shared-auth-cookies';

// Server-side Supabase client
// 用於 API Routes 和 Server Components
export async function createClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Missing Supabase environment variables');
  }

  const cookieHeader = (await headers()).get('cookie');

  return createServerClient(supabaseUrl, supabaseAnonKey, {
    cookieEncoding: 'raw',
    cookies: {
      getAll: () => readAuthCookies(cookieHeader),
      // 更新登入由 proxy.ts 在請求進來時處理；cookies().set 會把共用格式編碼壞，這裡不寫。
      setAll() {},
    },
  });
}
