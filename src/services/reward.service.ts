import { createAdminClient } from '@/lib/supabase-admin'

/**
 * 查詢用戶目前的點數餘額
 * @param userId - Supabase auth user ID
 * @returns 點數數字，查詢失敗時交由 API 顯示錯誤
 */
export async function getUserPoints(userId: string): Promise<number> {
  const client = createAdminClient();

  try {
    const { data, error } = await client
      .from('profiles')
      .select('points')
      .eq('id', userId)
      .single();

    if (error?.code === 'PGRST116') return 0; // No rows found
    if (error) throw error;

    return (data?.points as number) || 0;
  } catch (error) {
    console.error("Failed to read member points");
    throw error;
  }
}

/**
 * 扣除點數（兌換折抵時使用）
 * @param userId - Supabase auth user ID
 * @param points - 要扣除的點數
 * @param orderId - 關聯訂單 ID（audit log 用）
 *
 * @throws Error 若點數不足或 RPC 執行失敗
 */
export async function deductPoints(
  userId: string,
  points: number,
  orderId: string
): Promise<void> {
  const client = createAdminClient();
  const reason = `redemption_order_${orderId}`;
  const metadata = { orderId, redeemedAt: new Date().toISOString() };

  try {
    const { data, error } = await client.rpc('manage_user_points', {
      p_user_id: userId,
      p_amount: -points, // 負數表示扣除
      p_reason: reason,
      p_metadata: metadata,
    });

    if (error) throw error;

    const result = data as { success: boolean; error?: string };
    if (!result.success) {
      throw new Error(result.error || 'Failed to deduct points');
    }
  } catch (error) {
    console.error(`deductPoints error for user ${userId}:`, error);
    throw new Error(`Failed to deduct points: ${error instanceof Error ? error.message : String(error)}`);
  }
}
