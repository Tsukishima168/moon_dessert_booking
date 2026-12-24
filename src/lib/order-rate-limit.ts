import { createHmac } from 'crypto'

/** 單一來源每分鐘最多送出 5 次下單請求（正常客人含重試綽綽有餘，可擋連刷 8 張假單佔滿當日名額）。 */
export const ORDER_CREATE_RATE_LIMIT_PER_MIN = 5
export const ORDER_CREATE_RATE_WINDOW_SEC = 60

/**
 * 產生每分鐘輪換的 HMAC 限流鍵；不落地、不回傳原始 IP。
 * 只信任 Vercel 平台注入的 `x-vercel-forwarded-for`，忽略可偽造的 `x-forwarded-for`。
 */
export function orderCreateRateKey(request: Request, now = Date.now()): string | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) return null
  const identity = process.env.VERCEL === '1'
    ? (request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() || 'unknown')
    : 'local'
  return createHmac('sha256', secret)
    .update(`shop-order-create-v1:${Math.floor(now / 60000)}:`)
    .update(identity.slice(0, 256))
    .digest('hex')
}

export interface OrderRateLimitResult {
  allowed: boolean
  retryAfterSec?: number
}

interface OrderRateLimitRpcClient {
  rpc: (
    fn: string,
    args: { p_rate_key: string; p_max_requests: number }
  ) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>
}

function isMissingRateLimitRpc(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return error.code === 'PGRST202'
    || error.code === '42883'
    || /consume_shop_order_rate_limit/i.test(error.message ?? '')
}

/**
 * 檢查商城下單每分鐘限流（跨 serverless 實例原子計數）。
 * 若尚未套用 migration 或限流 RPC 短暫異常，記錄警告後放行，避免誤擋真實客人下單。
 */
export async function checkOrderCreateRateLimit(
  request: Request,
  options?: {
    now?: number
    maxRequests?: number
    getClient?: () => OrderRateLimitRpcClient
  }
): Promise<OrderRateLimitResult> {
  const rateKey = orderCreateRateKey(request, options?.now)
  if (!rateKey) return { allowed: true }

  if (!options?.getClient && !process.env.NEXT_PUBLIC_SUPABASE_URL) {
    return { allowed: true }
  }

  try {
    const client = options?.getClient
      ? options.getClient()
      : ((await import('@/lib/supabase-admin')).createAdminClient() as unknown as OrderRateLimitRpcClient)
    const { data, error } = await client.rpc('consume_shop_order_rate_limit', {
      p_rate_key: rateKey,
      p_max_requests: options?.maxRequests ?? ORDER_CREATE_RATE_LIMIT_PER_MIN,
    })
    if (error) {
      if (isMissingRateLimitRpc(error)) {
        console.warn('[order-rate-limit] consume_shop_order_rate_limit RPC 尚未套用，暫時放行')
      } else {
        console.warn('[order-rate-limit] 限流檢查失敗，暫時放行:', error.code || error.message)
      }
      return { allowed: true }
    }
    if (data === false) {
      return { allowed: false, retryAfterSec: ORDER_CREATE_RATE_WINDOW_SEC }
    }
    return { allowed: true }
  } catch (error) {
    console.warn('[order-rate-limit] 限流檢查發生例外，暫時放行:', error instanceof Error ? error.message : 'unknown')
    return { allowed: true }
  }
}
