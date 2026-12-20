import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase-admin';
import { isOrderMailbox, sendPickupReminderEmail, sendPickupReminderDiscord } from '@/lib/notifications';
import { fetchBusinessSettings } from '@/src/repositories/settings.repository';
import { getNotificationSettings } from '@/src/services/settings.service';
import { deliverReminder } from '@/src/services/pickup-reminder.service';
import { ADMIN_ORDER_SITES } from '@/src/lib/order-scope';

// Vercel Cron 配置
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// 取得明天的日期（台灣時區）
function getTomorrowDate(): string {
    // 台灣固定 UTC+8，不經過主機的當地時區或夏令時間。
    return new Date(Date.now() + 32 * 3600000).toISOString().slice(0, 10);
}

// GET: 執行取貨提醒
export async function GET(request: Request) {
    try {
        // 驗證 Cron Secret（Vercel 自動帶 Authorization header）
        const authHeader = request.headers.get('authorization');
        const cronSecret = process.env.CRON_SECRET;

        // CRON_SECRET 為必填，未設定時直接拒絕所有請求
        if (!cronSecret) {
            console.error('[cron] CRON_SECRET 未設定，拒絕所有請求');
            return NextResponse.json(
                { success: false, message: '服務未設定' },
                { status: 503 }
            );
        }
        if (authHeader !== `Bearer ${cronSecret}`) {
            console.warn('[cron] 未授權的請求');
            return NextResponse.json(
                { success: false, message: '未授權' },
                { status: 401 }
            );
        }

        const tomorrowDate = getTomorrowDate();
        console.log(`正在查詢 ${tomorrowDate} 的取貨訂單...`);

        const adminClient = createAdminClient();

        // 查詢明天取貨的訂單
        // pickup_time 欄位可能是 "2026-01-29" 或 "2026-01-29 14:00" 格式
        const { data: orders, error } = await adminClient
            .from('orders')
            .select('checkout_site,order_id,status,customer_name,phone,email,pickup_time,items,delivery_method')
            .in('checkout_site', ADMIN_ORDER_SITES)
            .like('pickup_time', `${tomorrowDate}%`)
            .in('status', ['pending', 'confirmed', 'paid', 'preparing', 'ready']);

        if (error) {
            console.error('查詢訂單錯誤:', error);
            return NextResponse.json(
                { success: false, message: '查詢訂單失敗' },
                { status: 500 }
            );
        }

        if (!orders || orders.length === 0) {
            console.log('沒有明天取貨的訂單');
            return NextResponse.json({
                success: true,
                message: '沒有需要提醒的訂單',
                date: tomorrowDate,
                count: 0,
            });
        }

        console.log(`找到 ${orders.length} 筆明天取貨的訂單`);

        // 設定查詢失敗時停止，避免在未確認開關的情況下使用預設值發送。
        const { pickup_reminder: enabled } = await getNotificationSettings(await fetchBusinessSettings());
        const results = {
            total: orders.length, emailSent: 0, emailSkipped: 0, emailFailed: 0,
            discordSent: 0, discordSkipped: 0, discordFailed: 0, pending: 0,
        };

        // 顧客信與店務通知分開處理，任一渠道失敗仍繼續另一個。
        for (const order of orders) {
            const to = typeof order.email === 'string' ? order.email.trim() : '';
            const common = {
                checkoutSite: order.checkout_site,
                orderId: order.order_id,
                pickupTime: order.pickup_time,
            };
            if (!enabled.email || order.delivery_method !== 'pickup' ||
                !isOrderMailbox(to)) {
                results.emailSkipped++;
            } else {
                const sent = await deliverReminder(adminClient, order, tomorrowDate, 'email',
                    () => sendPickupReminderEmail({ ...common, to })).catch(() => 'failed');
                if (sent === 'skipped') results.emailSkipped++;
                else if (sent === 'pending') results.pending++;
                else if (sent === 'sent') results.emailSent++;
                else results.emailFailed++;
            }
            if (!enabled.discord) {
                results.discordSkipped++;
            } else {
                const sent = await deliverReminder(adminClient, order, tomorrowDate, 'discord', () => sendPickupReminderDiscord({
                    ...common,
                    customerName: order.customer_name,
                    phone: order.phone,
                    items: Array.isArray(order.items) ? order.items : [],
                    deliveryMethod: order.delivery_method,
                })).catch(() => 'failed');
                if (sent === 'skipped') results.discordSkipped++;
                else if (sent === 'pending') results.pending++;
                else if (sent === 'sent') results.discordSent++;
                else results.discordFailed++;
            }
        }

        const success = results.emailFailed + results.discordFailed + results.pending === 0;
        if (!success) console.error('取貨提醒有失敗或待確認的通知', results);
        return NextResponse.json({
            success,
            message: success ? '取貨提醒處理完成' : '部分通知發送失敗',
            date: tomorrowDate,
            results,
        }, { status: success ? 200 : 503 });
    } catch {
        console.error('取貨提醒執行失敗');
        return NextResponse.json({ success: false, message: '執行失敗' }, { status: 500 });
    }
}
