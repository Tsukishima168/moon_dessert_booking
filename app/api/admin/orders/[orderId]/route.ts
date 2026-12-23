import { NextRequest, NextResponse } from 'next/server';
import { ensureAdmin } from '../../_utils/ensureAdmin';
import { findAdminOrderById, type UpdateOrderPayload } from '@/src/repositories/order.repository';
import { parseDeliveryTime } from '@/src/lib/business-days';
import { getCapacityWarning } from '@/src/services/order-capacity-warning.service';
import { OrderConflictError, updateAdminOrderWithStatusEffects } from '@/src/services/order-status-transition.service';

const ALLOWED_STATUS = ['pending', 'paid', 'ready', 'completed', 'cancelled'];
const ALLOWED_PAYMENT_METHOD = ['cash', 'transfer', 'line_pay'];

function parseNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

// GET /api/admin/orders/[orderId]
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  if (!(await ensureAdmin(request))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { orderId } = await params;
    const order = await findAdminOrderById(orderId);
    if (!order) {
      return NextResponse.json({ success: false, message: '訂單不存在' }, { status: 404 });
    }
    return NextResponse.json({ success: true, data: order });
  } catch (error) {
    console.error('取得訂單錯誤:', error);
    return NextResponse.json({ success: false, message: '取得訂單失敗' }, { status: 500 });
  }
}

// PATCH /api/admin/orders/[orderId]
// 支援欄位：pickup_time, items, discount_amount, status, admin_notes, payment_method
// 換取貨日或恢復已取消的單若遇滿單／公休，回 409 code=CAPACITY_WARNING；確認後帶 override_capacity: true 放行
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  if (!(await ensureAdmin(request))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, message: '無效的訂單資料' }, { status: 400 });
    }
    const { orderId } = await params;
    const existingOrder = await findAdminOrderById(orderId);

    if (!existingOrder) {
      return NextResponse.json({ success: false, message: '訂單不存在' }, { status: 404 });
    }

    if ('expected_updated_at' in body && body.expected_updated_at !== (existingOrder.updated_at ?? null)) {
      throw new OrderConflictError();
    }
    const isDeliverySlot = existingOrder.delivery_method === 'delivery' && !!parseDeliveryTime(body.pickup_time)?.slot;
    if ('pickup_time' in body && !isDeliverySlot) {
      const time = body.pickup_time;
      const date = typeof time === 'string' && /^\d{4}-\d{2}-\d{2}(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?:-(?:[01]\d|2[0-3]):[0-5]\d)?)?$/.test(time)
        ? new Date(time.slice(0, 10)) : null;
      if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== time.slice(0, 10)
        || (time.length === 22 && time.slice(17) <= time.slice(11, 16))) {
        return NextResponse.json({ success: false, message: '請確認取貨日期和時間。' }, { status: 400 });
      }
    }
    if ('items' in body && (!Array.isArray(body.items) || !body.items.length || body.items.some(
      (item: Record<string, unknown>) => !item || typeof item.name !== 'string' || !item.name.trim()
        || typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity) || item.quantity < 1
        || typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price < 0
    ))) {
      return NextResponse.json({ success: false, message: '請確認品項、數量和單價。' }, { status: 400 });
    }
    if ('discount_amount' in body && (!Number.isFinite(body.discount_amount) || body.discount_amount < 0)) {
      return NextResponse.json({ success: false, message: '折扣金額無效。' }, { status: 400 });
    }

    // 驗證 status（若傳入）
    if (body.status !== undefined && !ALLOWED_STATUS.includes(body.status)) {
      return NextResponse.json({ success: false, message: '無效狀態' }, { status: 400 });
    }

    // 驗證 payment_method（若傳入）
    if (
      body.payment_method !== undefined &&
      body.payment_method !== null &&
      !ALLOWED_PAYMENT_METHOD.includes(body.payment_method)
    ) {
      return NextResponse.json({ success: false, message: '無效付款方式' }, { status: 400 });
    }

    // 只取允許更新的欄位
    const payload: Record<string, unknown> = {};
    const allowed = [
      'pickup_time', 'items', 'discount_amount',
      'payment_method', 'status', 'admin_notes',
    ];
    for (const key of allowed) {
      if (key in body) payload[key] = body[key];
    }

    if (body.promo_code !== undefined && body.promo_code !== existingOrder.promo_code) {
      return NextResponse.json(
        { success: false, message: '優惠碼請由顧客結帳流程套用，後台不可直接修改' },
        { status: 400 }
      );
    }

    // 只改狀態或備註，不要重算舊訂單的金額。
    if ('items' in payload || 'discount_amount' in payload) {
      const nextItems = Array.isArray(payload.items)
        ? payload.items
        : Array.isArray(existingOrder.items)
          ? existingOrder.items
          : [];
      const nextDiscountAmount = parseNumber(
        payload.discount_amount,
        existingOrder.discount_amount ?? 0
      );
      const nextOriginalPrice = nextItems.reduce((sum, item) => {
        const price = parseNumber((item as { price?: unknown }).price, 0);
        const quantity = parseNumber((item as { quantity?: unknown }).quantity, 0);
        return sum + price * quantity;
      }, 0);
      const nextFinalPrice = Math.max(
        0,
        nextOriginalPrice - nextDiscountAmount + (existingOrder.delivery_fee ?? 0)
      );

      payload.original_price = nextOriginalPrice;
      payload.final_price = nextFinalPrice;
      payload.total_price = nextFinalPrice;
    }

    if (Object.keys(payload).length === 0) {
      return NextResponse.json({ success: false, message: '沒有要更新的欄位' }, { status: 400 });
    }

    // 記下收款時間：訪客在「可取貨」後才存進護照，點數規則要靠它確認已收款。
    if (payload.status === 'paid' && !existingOrder.payment_date) {
      payload.payment_date = new Date().toISOString();
    } else if (payload.status === 'pending' && existingOrder.payment_method !== 'line_pay' && existingOrder.payment_date) {
      payload.payment_date = null;
    }

    if (body.override_capacity !== true) {
      const warning = await getCapacityWarning(existingOrder, payload);
      if (warning) {
        return NextResponse.json({ success: false, code: 'CAPACITY_WARNING', message: warning }, { status: 409 });
      }
    }

    const { updatedOrder, notificationResult } = await updateAdminOrderWithStatusEffects(
      existingOrder,
      payload as UpdateOrderPayload
    );

    return NextResponse.json({ success: true, data: updatedOrder, notification: notificationResult });
  } catch (error) {
    if (error instanceof OrderConflictError) {
      return NextResponse.json({ success: false, code: 'ORDER_CONFLICT', message: error.message }, { status: 409 });
    }
    console.error('更新訂單錯誤:', error);
    return NextResponse.json({ success: false, message: '更新失敗' }, { status: 500 });
  }
}
