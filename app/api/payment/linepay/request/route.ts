/**
 * POST /api/payment/linepay/request
 *
 * 發起 LINE Pay 付款請求。
 * 前端呼叫後取得 paymentUrl，導向 LINE Pay 付款頁面。
 *
 * Request body:
 *   orderId      - 訂單 ID（已在 DB 建立的訂單）
 *   amount       - 付款金額（整數 NTD）
 *   items        - 商品列表 [{ name, quantity, price }]
 *
 * Response:
 *   { success: true, paymentUrl: string }
 *   { success: false, message: string }
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase-server';
import { isSameOriginMutation } from '@/src/lib/request-origin';
import { orderPaymentCookieName, verifyOrderPaymentToken } from '@/src/lib/order-payment-token';
import { getLinePayClient, type LinePayRequestBody } from '@/lib/linepay';
import { createAdminClient } from '@/lib/supabase-admin';
import { SHOP_CHECKOUT_SITE } from '@/src/lib/order-scope';
import { getPublicSiteUrl } from '@/src/lib/site-url';
import { buildOrderSuccessPath } from '@/src/lib/order-success-token';
import { ensureAdmin } from '@/app/api/admin/_utils/ensureAdmin';
import {
  canUseLinePay,
  getPaymentSettings,
} from '@/src/services/settings.service';

// 與 kiwimu.com（MBTI）共用同一個 LINE Pay 商店，靠分店名稱在商家後台分辨來源
const LINE_PAY_BRANCH_NAME = '月島甜點 Shop';
const LINE_PAY_BRANCH_ID = 'shop';

interface RequestItem {
  name: string;
  quantity: number;
  price: number;
}

function isValidRequestItem(item: unknown): item is RequestItem {
  if (!item || typeof item !== 'object') return false;

  const c = item as Record<string, unknown>;

  return (
    typeof c['name'] === 'string' &&
    c['name'].trim().length > 0 &&
    typeof c['quantity'] === 'number' &&
    Number.isInteger(c['quantity']) &&
    (c['quantity'] as number) > 0 &&
    typeof c['price'] === 'number' &&
    Number.isFinite(c['price']) &&
    (c['price'] as number) >= 0
  );
}

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ success: false, message: '請從本站重新操作。' }, { status: 403 });
  }
  if (!process.env.LINEPAY_CHANNEL_ID || !process.env.LINEPAY_CHANNEL_SECRET) {
    return NextResponse.json(
      { success: false, message: '目前未開放線上 LINE Pay，請使用結帳頁提供的銀行轉帳付款。' },
      { status: 503 }
    );
  }

  try {
    const [paymentSettings, isAdmin] = await Promise.all([
      getPaymentSettings(),
      ensureAdmin(request),
    ]);

    if (!canUseLinePay(paymentSettings, isAdmin)) {
      return NextResponse.json(
        { success: false, message: '目前未開放線上 LINE Pay，請使用結帳頁提供的銀行轉帳付款。' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { orderId, amount } = body as {
      orderId: string;
      amount?: number;
    };

    if (typeof orderId !== 'string' || !/^ORD[A-Za-z0-9-]{1,64}$/.test(orderId)) {
      return NextResponse.json(
        { success: false, message: '缺少必要欄位：orderId' },
        { status: 400 }
      );
    }

    if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) {
      return NextResponse.json(
        { success: false, message: '付款金額格式錯誤' },
        { status: 400 }
      );
    }

    // 驗證訂單存在且尚未付款
    const supabase = createAdminClient();
    const { data: order, error: orderErr } = await supabase
      .from('orders')
      .select('id, order_id, user_id, final_price, total_price, payment_method, status, items, linepay_transaction_id')
      .eq('order_id', orderId)
      .eq('checkout_site', SHOP_CHECKOUT_SITE)
      .single();

    if (orderErr || !order) {
      return NextResponse.json(
        { success: false, message: '找不到訂單' },
        { status: 404 }
      );
    }

    const guestAuthorized = verifyOrderPaymentToken(orderId, request.cookies.get(orderPaymentCookieName(orderId))?.value);
    let ownerAuthorized = false;
    if (!guestAuthorized && order.user_id) {
      const auth = await createClient();
      const { data: { user }, error } = await auth.auth.getUser();
      ownerAuthorized = !error && !!user && user.id === order.user_id;
    }
    if (!guestAuthorized && !ownerAuthorized) {
      return NextResponse.json({ success: false, message: '請從原下單瀏覽器或訂單所屬會員帳號開啟；若連結已過期，請聯繫我們確認。' }, { status: 403 });
    }

    if (['paid', 'ready', 'completed'].includes(order.status)) {
      // 附上簽章過的 /order/success 導頁路徑，讓前端 409 分支不必自己組出
      // 無 token 的 orderId 連結（那會在成功頁被 fail-closed 擋下）。
      return NextResponse.json(
        {
          success: false,
          message: '此訂單已付款，無法重複發起 LINE Pay',
          orderSuccessUrl: buildOrderSuccessPath(order.order_id),
        },
        { status: 409 }
      );
    }

    if (order.status !== 'pending') {
      return NextResponse.json({ success: false, message: '此訂單目前無法付款，請聯繫我們確認狀態。' }, { status: 422 });
    }

    const expectedAmount = Math.round(
      Number(order.final_price ?? order.total_price ?? 0)
    );

    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
      return NextResponse.json(
        { success: false, message: '訂單金額無效，請聯繫客服' },
        { status: 400 }
      );
    }

    if (amount !== undefined && Math.round(amount) !== expectedAmount) {
      return NextResponse.json(
        { success: false, message: '付款金額與訂單不一致，請重新整理後再試' },
        { status: 400 }
      );
    }

    const normalizedItems = Array.isArray(order.items)
      ? order.items.filter(isValidRequestItem)
      : [];

    if (normalizedItems.length === 0) {
      return NextResponse.json(
        { success: false, message: '訂單品項資料無效，無法發起付款' },
        { status: 400 }
      );
    }

    const siteUrl = getPublicSiteUrl(request);

    const payload: LinePayRequestBody = {
      amount: expectedAmount,
      currency: 'TWD',
      orderId,
      packages: [
        {
          id: orderId,
          amount: expectedAmount,
          name: 'Moon Moon Dessert 訂單',
          products: [
            {
              id: 'order_total',
              name: `月島甜點訂單 ${orderId}`,
              quantity: 1,
              price: expectedAmount,
            },
          ],
        },
      ],
      redirectUrls: {
        confirmUrl: `${siteUrl}/api/payment/linepay/confirm`,
        cancelUrl: `${siteUrl}/order/cancel?orderId=${orderId}`,
      },
      options: {
        payment: { capture: true },
        display: { locale: 'zh_TW' },
        extra: { branchName: LINE_PAY_BRANCH_NAME, branchId: LINE_PAY_BRANCH_ID },
      },
    };

    const client = getLinePayClient();
    const result = await client.requestPayment(payload);

    if (result.returnCode !== '0000' || !result.info) {
      console.error('[LINE Pay] 發起付款失敗:', result);
      return NextResponse.json(
        { success: false, message: '目前無法連接 LINE Pay，請先確認原訂單及付款狀態，再重試或聯繫我們。' },
        { status: 502 }
      );
    }

    // 必須先成功寫回 transactionId，confirm 才能驗證 LINE Pay 回調是否屬於這張訂單
    const { data: updatedOrder, error: persistErr } = await supabase
      .from('orders')
      .update({
        payment_method: 'line_pay',
        linepay_transaction_id: result.info.transactionId,
        updated_at: new Date().toISOString(),
      })
      .eq('order_id', orderId)
      .eq('checkout_site', SHOP_CHECKOUT_SITE)
      .eq('status', 'pending')
      .select('order_id')
      .maybeSingle();

    if (persistErr || !updatedOrder) {
      console.error('[LINE Pay] 無法寫回 transactionId:', persistErr);
      return NextResponse.json(
        { success: false, message: '無法建立付款流程，請稍後再試' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      paymentUrl: result.info.paymentUrl.web,
      transactionId: result.info.transactionId,
    });
  } catch (error) {
    console.error('[LINE Pay] request error:', error);
    const message = '目前無法連接 LINE Pay，請先確認原訂單及付款狀態，再重試或聯繫我們。';
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
