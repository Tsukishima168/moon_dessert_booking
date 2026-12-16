import { createHmac } from 'crypto';

export const SESSION_MAX_AGE_S = 60 * 60 * 12; // 12 小時

/**
 * 資料庫只存這個值，不存原始憑證。
 * 用目前的後台密碼當金鑰：換密碼後，舊的登入全部對不上，等於一起登出。
 */
export function hashSessionToken(token: string, adminPassword: string): string {
    return createHmac('sha256', adminPassword).update(token).digest('hex');
}
