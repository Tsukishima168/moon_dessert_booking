'use client';

import { useEffect, useState } from 'react';
import { Loader2, Lock } from 'lucide-react';
import type { AdminIdentity } from '@/app/api/admin/_utils/adminIdentity';
import { ensureServerSession, getServerSessionUser } from '@/lib/client-auth';
import { openPassportLogin } from '@/src/lib/auth-storage';

/**
 * 後台登入頁：先用名單內的 Google 帳號登入，再輸入後台密碼。
 */
export default function AdminLoginGate({ identity }: { identity: AdminIdentity }) {
    const needsGoogle = identity === 'signed_out' || identity === 'not_allowed';
    const [password, setPassword] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    // 瀏覽器已登入、伺服器卻讀不到時（例如整頁登入回來），補同步一次。
    // 伺服器確認讀得到才重新載入，避免一直重整。
    useEffect(() => {
        if (identity !== 'signed_out') return;
        let active = true;
        void (async () => {
            if (await ensureServerSession(4, 200) && await getServerSessionUser() && active) {
                window.location.reload();
            }
        })();
        return () => { active = false; };
    }, [identity]);

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        if (loading || !password.trim()) return;
        setLoading(true);
        setError('');

        try {
            const res = await fetch('/api/admin/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password }),
            });
            const data = await res.json();

            if (data.success) {
                // 重新載入頁面，讓 server layout 讀取新 cookie
                window.location.reload();
            } else if (data.identity) {
                // 登入已失效：重新載入，回到第 1 步，不要卡在密碼欄
                window.location.reload();
            } else {
                setError(data.message || '密碼錯誤');
            }
        } catch {
            setError('連線失敗，請稍後再試');
        } finally {
            setLoading(false);
        }
    };

    const handleGoogle = async () => {
        if (loading) return;
        setLoading(true);
        setError('');
        if (identity === 'not_allowed') {
            // 先登出目前帳號，登入視窗才不會直接沿用
            const { supabase } = await import('@/lib/supabase');
            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        }
        openPassportLogin({
            returnTo: window.location.href,
            intent: 'shop_admin_login',
            onComplete: async () => {
                // 先把登入同步給伺服器，再重新載入；否則後台會一直顯示未登入
                await ensureServerSession(8, 250);
                window.location.reload();
            },
            onError: () => {
                setLoading(false);
                setError('登入未完成，請再試一次；若視窗被阻擋，請允許彈出視窗。');
            },
        });
    };

    return (
        <div className="min-h-screen bg-moon-black flex items-center justify-center p-4">
            <div className="w-full max-w-sm space-y-6">
                <div className="text-center space-y-2">
                    <Lock className="mx-auto text-moon-accent/60" size={32} />
                    <h1 className="text-xl font-light text-moon-accent tracking-widest">
                        管理後台
                    </h1>
                    <p className="text-moon-muted text-xs tracking-wide">
                        {needsGoogle ? '第 1 步：用有後台權限的 Google 帳號登入' : '請輸入管理員密碼'}
                    </p>
                </div>

                {needsGoogle ? (
                    <div className="space-y-4">
                        {(error || identity === 'not_allowed') && (
                            <p role="alert" className="text-red-400 text-xs text-center">
                                {error || '目前登入的帳號沒有後台權限，請換一個帳號。'}
                            </p>
                        )}
                        <button
                            type="button"
                            onClick={() => void handleGoogle()}
                            disabled={loading}
                            className="w-full bg-moon-accent text-moon-black py-3 text-sm tracking-widest font-medium hover:opacity-90 transition-all disabled:opacity-50"
                        >
                            {loading ? (
                                <Loader2 className="animate-spin w-4 h-4 mx-auto" />
                            ) : identity === 'not_allowed' ? '換 Google 帳號' : '使用 Google 登入'}
                        </button>
                    </div>
                ) : (
                <form onSubmit={handleLogin} className="space-y-4">
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="密碼"
                        autoFocus
                        className="w-full bg-moon-dark border border-moon-border px-4 py-3 text-moon-text text-sm focus:border-moon-accent outline-hidden transition-colors"
                    />

                    {error && (
                        <p className="text-red-400 text-xs text-center">{error}</p>
                    )}

                    <button
                        type="submit"
                        disabled={loading || !password.trim()}
                        className="w-full bg-moon-accent text-moon-black py-3 text-sm tracking-widest font-medium hover:opacity-90 transition-all disabled:opacity-50"
                    >
                        {loading ? (
                            <Loader2 className="animate-spin w-4 h-4 mx-auto" />
                        ) : (
                            '登入'
                        )}
                    </button>
                </form>
                )}
            </div>
        </div>
    );
}
