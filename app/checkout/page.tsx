'use client';

import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { useCartStore } from '@/store/cartStore';
import CheckoutViewTracker from '@/components/checkout/checkout-view-tracker';
import { CheckCircle, LogIn, MapPin, RefreshCw, Store, Tag, Truck, User } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { TAIWAN_CITIES } from '@/lib/taiwan-data';
import { isPickupOnlyItem } from '@/lib/delivery-type';
import { supabase } from '@/lib/supabase'; // Import Supabase
import { readShopAttribution, trackShopEvent, hasPurchaseBeenTracked, markPurchaseTracked } from '@/lib/shop-analytics';
import SaveOrderToPassport from '@/components/SaveOrderToPassport';
import { getResolvedUser, getServerSessionUser } from '@/lib/client-auth';
import { openPassportLogin, PASSPORT_AUTH_COMPLETE_EVENT } from '@/src/lib/auth-storage';
import {
  DAY_BLOCK_LABEL,
  DAY_BLOCK_MESSAGE,
  DELIVERY_TIME_SLOTS,
  getDayBlock,
  parseBusinessDayRules,
  pickupSlotsFor,
  weekdayOf,
  type BusinessDayRules,
} from '@/src/lib/business-days';
import { mergeLinePayStatus, parsePaymentConfig, type PaymentConfig } from '@/src/lib/payment-config';
import { formatPrice } from '@/lib/format-price';

interface CheckoutFormData {
  customer_name: string;
  phone: string;
  email: string;
  delivery_method: 'pickup' | 'delivery';
  pickup_date: string;
  pickup_time: string;
  delivery_city?: string;          // 縣市
  delivery_district?: string;      // 區域
  delivery_address_detail?: string; // 詳細地址
  delivery_address?: string;       // 完整地址 (組合後)
  delivery_notes?: string;
  payment_date: string;
  marketing_consent?: boolean;
}

interface PendingOrderSnapshot {
  orderId: string;
  customerName: string;
  amount: number;
  items: Array<{ name: string; quantity: number; price: number }>;
  linePayUrl: string;
  lineMessage?: string;
  /** false＝訪客下單，成功畫面會提供「存進護照」；舊快照沒有這個欄位就不顯示。 */
  memberLinked?: boolean;
  /** 自取才有取貨點數；舊快照沒有這個欄位就不提點數。 */
  isPickup?: boolean;
  createdAt: string;
}

const STORE_PICKUP_ADDRESS = '月島甜點店 台南市安南區本原街一段97巷168號';
const PENDING_ORDER_STORAGE_KEY = 'moonmoon_pending_order';
const PENDING_ORDER_TTL_MS = 24 * 60 * 60 * 1000;

const formatLocalDateKey = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getMenuItemIdFromCartItemId = (cartItemId: string) => {
  const match = cartItemId.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/i);
  return match?.[1] ?? cartItemId;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

interface DeliveryConfig {
  delivery_fee: number;
  free_delivery_threshold: number;
  delivery_available: boolean;
  pickup_available: boolean;
}

// 解析公開 /api/settings（raw key-value）；缺值時回退結帳頁既有寫死值（行為不變）
function parseDeliveryConfig(raw: unknown): DeliveryConfig {
  const o = isRecord(raw) ? raw : {};
  return {
    delivery_fee: typeof o.delivery_fee === 'number' ? o.delivery_fee : 150,
    free_delivery_threshold:
      typeof o.free_delivery_threshold === 'number' ? o.free_delivery_threshold : 2000,
    // 宅配採 fail closed：只有後台明確寫入 true 才開放（伺服器端另有把關）
    delivery_available: o.delivery_available === true,
    pickup_available: typeof o.pickup_available === 'boolean' ? o.pickup_available : true,
  };
}
function parseMinOrderAmount(raw: unknown): number {
  const o = isRecord(raw) ? raw : {};
  return typeof o.minimum_order_amount === 'number' ? o.minimum_order_amount : 0;
}
const WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六'];

/** 2027-01-02 → 1月2日（週六） */
const formatPickedDate = (dateKey: string) => {
  const [, month, day] = dateKey.split('-').map(Number);
  return `${month}月${day}日（週${WEEKDAY_ZH[weekdayOf(dateKey)]}）`;
};
// 後台把某天接單上限設為 0 ＝ 暫停預訂（滿單或特休）。
function parseLockedDates(raw: unknown): string[] {
  const special = isRecord(raw) && isRecord(raw.special_dates) ? raw.special_dates : {};
  return Object.keys(special).filter((date) => special[date] === 0);
}
function describeClosedDays(days: number[], suffix: string): string {
  const unique = Array.from(new Set(days)).sort((a, b) => a - b);
  if (unique.length === 0) return '';
  return `${unique.map((d) => `週${WEEKDAY_ZH[d]}`).join('、')}${suffix}`;
}

export default function CheckoutPage() {
  const {
    items,
    getTotalPrice,
    getFinalPrice,
    clearCart,
    promoCode,
    discountAmount,
    setPromoCode,
    clearPromoCode,
    normalizePrices,
  } = useCartStore();
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 同步鎖：表單驗證是非同步的，手機連點兩下時 isSubmitting 還沒更新，兩次都會進 onSubmit。
  const submitLockRef = useRef(false);
  const [checkoutMessage, setCheckoutMessage] = useState('');
  const [orderSuccess, setOrderSuccess] = useState(false);
  const [memberLinked, setMemberLinked] = useState<boolean | undefined>();
  const [isPickupOrder, setIsPickupOrder] = useState(false);
  const [orderId, setOrderId] = useState('');
  const [confirmedName, setConfirmedName] = useState('');
  const [confirmedAmount, setConfirmedAmount] = useState(0);
  const [linePayUrl, setLinePayUrl] = useState('');
  // 帶進 LINE@ 的訂單訊息（同時複製到剪貼簿，LINE 沒自動帶入時客人可直接貼上）
  const [lineMessage, setLineMessage] = useState('');
  const [lineCopyState, setLineCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [savedItems, setSavedItems] = useState<Array<{ name: string; quantity: number; price: number }>>([]);
  const [isLinePayLoading, setIsLinePayLoading] = useState(false);
  const [promoInput, setPromoInput] = useState('');
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoError, setPromoError] = useState('');
  const [promoMessage, setPromoMessage] = useState('');
  const [reservationRules, setReservationRules] = useState<any>(null);
  const [dayRules, setDayRules] = useState<BusinessDayRules>(() => parseBusinessDayRules(null));
  const [lockedDates, setLockedDates] = useState<string[]>([]);
  const [deliveryConfig, setDeliveryConfig] = useState<DeliveryConfig | null>(null);
  const [deliveryConfigFailed, setDeliveryConfigFailed] = useState(false);
  const [paymentConfig, setPaymentConfig] = useState<PaymentConfig | null>(null);
  const [minOrderAmount, setMinOrderAmount] = useState(0);
  const [dateValidation, setDateValidation] = useState<{ valid: boolean; reason: string } | null>(null);
  const [validatedDateKey, setValidatedDateKey] = useState<string | null>(null);
  const [isDateValidationPending, setIsDateValidationPending] = useState(false);
  // 換日期後被清掉的時段；客人重選之前，在時段區說明原因
  const [unavailableSlot, setUnavailableSlot] = useState('');
  const [calendarDates, setCalendarDates] = useState<Array<{ date: string; dayName: string; disabled: boolean; reason: string }>>([]);
  const validationRequestRef = useRef(0);
  const hasMountedPromoRef = useRef(false);

  // 地址選擇狀態
  const [selectedCity, setSelectedCity] = useState('');
  const districts = useMemo(() => {
    return TAIWAN_CITIES.find(c => c.name === selectedCity)?.districts || [];
  }, [selectedCity]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    getFieldState,
    resetField,
    formState: { errors },
  } = useForm<CheckoutFormData>({
    defaultValues: {
      delivery_method: 'pickup',
    },
  });

  // Auth State
  const [loggedInUser, setLoggedInUser] = useState<{ email: string; id: string } | null>(null);
  const [authStatus, setAuthStatus] = useState<'loading' | 'authenticated' | 'guest'>('loading');
  const [authMessage, setAuthMessage] = useState('');
  const [authLoginBusy, setAuthLoginBusy] = useState(false);

  // 購物車裡有新東西＝客人要下新單：留在結帳表單，上一筆改用提示列查看，不能蓋掉表單。
  const [previousOrderId, setPreviousOrderId] = useState('');

  const restorePendingOrder = useCallback((force = false) => {
    if (typeof window === 'undefined') return false;

    try {
      const raw = window.localStorage.getItem(PENDING_ORDER_STORAGE_KEY);
      if (!raw) return false;

      const pending = JSON.parse(raw) as PendingOrderSnapshot;
      const createdAt = new Date(pending?.createdAt || '').getTime();
      const isExpired = !Number.isFinite(createdAt) || Date.now() - createdAt > PENDING_ORDER_TTL_MS;
      if (!pending?.orderId || isExpired) {
        window.localStorage.removeItem(PENDING_ORDER_STORAGE_KEY);
        return false;
      }
      if (!force && useCartStore.getState().items.length > 0) {
        setPreviousOrderId(pending.orderId);
        return false;
      }

      setOrderId(pending.orderId);
      setConfirmedName(pending.customerName);
      setConfirmedAmount(Number(pending.amount) || 0);
      setSavedItems(Array.isArray(pending.items) ? pending.items : []);
      setLinePayUrl(pending.linePayUrl || '');
      setLineMessage(pending.lineMessage || '');
      setMemberLinked(pending.memberLinked);
      setIsPickupOrder(pending.isPickup === true);
      setOrderSuccess(true);
      return true;
    } catch (error) {
      console.error('恢復待付款訂單失敗:', error);
      return false;
    }
  }, []);

  const persistPendingOrder = useCallback((snapshot: PendingOrderSnapshot) => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(PENDING_ORDER_STORAGE_KEY, JSON.stringify(snapshot));
  }, []);

  const handleOrderSaved = () => {
    setMemberLinked(true);
    try {
      const pending = JSON.parse(window.localStorage.getItem(PENDING_ORDER_STORAGE_KEY) || 'null');
      if (pending) persistPendingOrder({ ...pending, memberLinked: true });
    } catch { /* 只影響重新整理後的提示。 */ }
  };

  const clearPendingOrder = useCallback(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(PENDING_ORDER_STORAGE_KEY);
    }
    setPreviousOrderId('');
    setCheckoutMessage('');
    setOrderSuccess(false);
    setOrderId('');
    setConfirmedName('');
    setConfirmedAmount(0);
    setSavedItems([]);
    setLinePayUrl('');
    setLineMessage('');
    setLineCopyState('idle');
  }, []);

  const authRevision = useRef(0);
  const currentMember = useRef<string | null>(null);
  const loginRequested = useRef(false);
  const clearMember = useCallback(() => {
    if (currentMember.current) {
      for (const field of ['customer_name', 'phone', 'email'] as const) {
        // resetField also drops the edited flag, so the next account can fill it in.
        resetField(field, { defaultValue: '' });
      }
    }
    currentMember.current = null;
    setLoggedInUser(null);
    setAuthStatus('guest');
    setAuthMessage('尚未登入也可以下單；若要自動帶入會員資料，請先登入。');
  }, [resetField]);

  const resolveCheckoutSession = useCallback(async () => {
    const revision = ++authRevision.current;
    const stale = () => revision !== authRevision.current;
    try {
      setAuthStatus('loading');
      const member = await getServerSessionUser() ?? await getResolvedUser();
      if (stale()) return;
      if (!member) return clearMember();
      if (currentMember.current && currentMember.current !== member.id) clearMember();
      if (currentMember.current !== member.id) {
        currentMember.current = member.id;
        try {
          trackShopEvent(loginRequested.current ? 'checkout_login_success' : 'checkout_session_restored');
        } catch { /* Analytics must not block checkout. */ }
      }
      loginRequested.current = false;
      setLoggedInUser({ id: member.id, email: member.email || '' });
      setAuthStatus('authenticated');
      setAuthMessage('已登入，請確認聯絡資料。');
      let profile: { id?: string; full_name?: string; phone?: string; email?: string } = {};
      try {
        const response = await fetch('/api/user/profile', { cache: 'no-store' });
        if (response.ok) profile = (await response.json()) ?? {};
      } catch { /* Keep manual entry available. */ }
      if (stale()) return;
      if (profile.id && profile.id !== member.id) {
        clearMember();
        setAuthMessage('登入身分已變更，請重新登入並確認聯絡資料。');
        return;
      }
      const fill = (field: 'customer_name' | 'phone' | 'email', value?: string | null) => {
        if (value && !getFieldState(field).isDirty) setValue(field, value);
      };
      fill('customer_name', profile.full_name);
      fill('phone', profile.phone);
      fill('email', profile.email || member.email);
    } catch {
      if (stale()) return;
      clearMember();
      setAuthMessage('目前無法確認會員登入狀態，你仍可先手動下單。');
    }
  }, [clearMember, getFieldState, setValue]);

  const handleCheckoutLogin = () => {
    if (authLoginBusy) return;

    loginRequested.current = true;
    setAuthLoginBusy(true);
    setAuthMessage('已開啟 Passport 登入視窗，完成後會留在結帳頁。');
    openPassportLogin({
      returnTo: window.location.href,
      intent: 'shop_checkout_login',
      onComplete: async () => {
        await resolveCheckoutSession();
        setAuthLoginBusy(false);
      },
      onError: () => {
        loginRequested.current = false;
        setAuthLoginBusy(false);
        if (currentMember.current) return;
        setAuthStatus('guest');
        setAuthMessage('登入未完成，請依登入頁指示操作；若視窗被阻擋，請允許彈出視窗後再試。');
      },
    });
  };

  useEffect(() => {
    restorePendingOrder();
    void resolveCheckoutSession();

    const handlePassportComplete = () => {
      void resolveCheckoutSession();
    };
    window.addEventListener(PASSPORT_AUTH_COMPLETE_EVENT, handlePassportComplete);

    // 2. 監聽 Auth 狀態變更
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        authRevision.current++;
        loginRequested.current = false;
        clearMember();
      } else if (session?.user && session.user.id !== currentMember.current) {
        // Run outside the auth lock. A later sign-out cancels this refresh.
        const revision = authRevision.current;
        setTimeout(() => {
          if (revision === authRevision.current) void resolveCheckoutSession();
        }, 0);
      }
    });

    // 3. Initialize LINE LIFF
    // 只在 LINE 內建瀏覽器或 LIFF 回跳時才動態載入 @line/liff，避免一般瀏覽器下載整包 SDK。
    let liffActive = true;
    const liffId = process.env.NEXT_PUBLIC_LIFF_ID;
    const searchParams = new URLSearchParams(window.location.search);
    const shouldInitLiff =
      Boolean(liffId) &&
      (/\bLine\//i.test(navigator.userAgent) ||
        searchParams.has('liff.state') ||
        searchParams.has('liffClientId'));
    if (shouldInitLiff && liffId) {
      import('@line/liff')
        .then(({ default: liff }) =>
          liff.init({ liffId }).then(() => {
            if (!liffActive || !liff.isLoggedIn()) return;
            return liff.getProfile().then((profile) => {
              if (liffActive && !currentMember.current && !getFieldState('customer_name').isDirty) {
                setValue('customer_name', profile.displayName);
              }
            });
          })
        )
        .catch((err) => console.error('LIFF init Error:', err));
    }

    return () => {
      liffActive = false;
      authRevision.current++;
      window.removeEventListener(PASSPORT_AUTH_COMPLETE_EVENT, handlePassportComplete);
      subscription.unsubscribe();
    };
  }, [restorePendingOrder, resolveCheckoutSession, clearMember, getFieldState, setValue]);

  // 載入預訂規則（與 LINE Pay 狀態並行請求，消除結帳頁啟動瀑布延遲）
  useEffect(() => {
    let active = true;
    const loadReservationRules = async () => {
      try {
        const [settingsResult, linePayResult] = await Promise.allSettled([
          fetch('/api/settings'),
          fetch('/api/payment/linepay/status'),
        ]);
        if (!active) return;

        if (settingsResult.status === 'fulfilled' && settingsResult.value.ok) {
          const settings = await settingsResult.value.json();
          if (!active) return;

          const parsedPaymentConfig = parsePaymentConfig(settings.payment_settings);
          setReservationRules(settings.reservation_rules);
          setDayRules(parseBusinessDayRules(settings.business_hours));
          setLockedDates(parseLockedDates(settings.daily_capacity));
          // /api/settings 讀資料庫失敗時會回 200 {}，沒有宅配設定就當作載入失敗，不顯示預設運費
          if (isRecord(settings.delivery_settings)) {
            setDeliveryConfig(parseDeliveryConfig(settings.delivery_settings));
          } else {
            setDeliveryConfigFailed(true);
          }
          setMinOrderAmount(parseMinOrderAmount(settings.order_rules));

          let resolvedPaymentConfig = parsedPaymentConfig;
          if (linePayResult.status === 'fulfilled' && linePayResult.value.ok) {
            try {
              const linePayStatus = await linePayResult.value.json();
              if (active) {
                resolvedPaymentConfig = mergeLinePayStatus(parsedPaymentConfig, linePayStatus);
              }
            } catch {
              /* 無法解析 LINE Pay 狀態時沿用設定檔值 */
            }
          }
          if (active) {
            setPaymentConfig(resolvedPaymentConfig);
          }
        } else if (active) {
          setDeliveryConfigFailed(true);
        }
      } catch (error) {
        if (active) setDeliveryConfigFailed(true);
        console.error('載入預訂規則錯誤:', error);
      }
    };
    void loadReservationRules();
    return () => {
      active = false;
    };
  }, []);

  // 商品配送方式（menu_items.delivery_type）：購物車含僅自取商品時不開放宅配，伺服器端也會擋
  const [pickupOnlyMenuIds, setPickupOnlyMenuIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    const loadDeliveryTypes = async () => {
      try {
        const response = await fetch('/api/menu');
        if (!response.ok) return;
        const result: { data?: { id: string; category?: string; delivery_type?: string }[] } = await response.json();
        const ids = (result.data ?? [])
          .filter((menuItem) => isPickupOnlyItem(menuItem.delivery_type, menuItem.category))
          .map((menuItem) => menuItem.id);
        setPickupOnlyMenuIds(new Set(ids));
      } catch (error) {
        console.error('載入商品配送方式錯誤:', error);
      }
    };
    loadDeliveryTypes();
  }, []);

  const watchedDeliveryMethod = watch('delivery_method') as 'pickup' | 'delivery';
  const deliveryMethod = watchedDeliveryMethod || 'pickup';
  // 自取與宅配的時段選項不同，切換取貨方式時清掉已選時段，避免帶著另一種方式的時段送單
  useEffect(() => {
    setValue('pickup_time', '');
    setUnavailableSlot('');
  }, [deliveryMethod, setValue]);
  const pickupAvailable = deliveryConfig?.pickup_available ?? true;
  const pickupOnlyCartItems = items.filter((item) => pickupOnlyMenuIds.has(getMenuItemIdFromCartItemId(item.id)));
  const deliveryBlockedByCart = pickupOnlyCartItems.length > 0;
  // 設定尚未載入或載入失敗時不開放宅配（fail closed）；自取不受影響
  const deliveryConfigLoading = !deliveryConfig && !deliveryConfigFailed;
  const deliveryAvailable = (deliveryConfig?.delivery_available ?? false) && !deliveryBlockedByCart;
  const hasAvailableDeliveryMethod = pickupAvailable || deliveryAvailable;
  const bankTransferAvailable = paymentConfig?.bank_transfer ?? true;
  const watchedPickupDate = watch('pickup_date');
  const watchedPickupTime = watch('pickup_time');
  const watchedPickupDateRef = useRef(watchedPickupDate);
  watchedPickupDateRef.current = watchedPickupDate;

  const deliveryCityField = register('delivery_city', {
    required: deliveryMethod === 'delivery' ? '請選擇縣市' : false,
  });
  const deliveryDistrictField = register('delivery_district', {
    required: deliveryMethod === 'delivery' ? '請選擇區域' : false,
  });

  useEffect(() => {
    if (deliveryMethod !== 'delivery') {
      setSelectedCity('');
      setValue('delivery_city', '');
      setValue('delivery_district', '');
    }
  }, [deliveryMethod, setValue]);

  useEffect(() => {
    if (!deliveryConfig) return;

    if (deliveryMethod === 'pickup' && !pickupAvailable && deliveryAvailable) {
      setValue('delivery_method', 'delivery', { shouldDirty: true, shouldValidate: true });
      return;
    }

    if (deliveryMethod === 'delivery' && !deliveryAvailable && pickupAvailable) {
      setValue('delivery_method', 'pickup', { shouldDirty: true, shouldValidate: true });
    }
  }, [deliveryConfig, deliveryMethod, deliveryAvailable, pickupAvailable, setValue]);

  // 產生格子日期列表（今天 + minDays 開始，到 maxDays 截止）
  useEffect(() => {
    const minDays = Math.max(0, Number(reservationRules?.min_advance_days ?? 3));
    const fallbackMaxDays = minDays + 29;
    const maxDays = Math.max(minDays, Number(reservationRules?.max_advance_days ?? fallbackMaxDays));
    const dates: typeof calendarDates = [];
    for (let i = minDays; i <= maxDays; i++) {
      const d = new Date();
      d.setDate(d.getDate() + i);
      const dateStr = formatLocalDateKey(d);
      const day = d.getDay();
      const block = getDayBlock(dateStr, deliveryMethod, dayRules);
      const reason = block ? DAY_BLOCK_LABEL[block] : lockedDates.includes(dateStr) ? '暫停預訂' : '';
      const disabled = reason !== '';
      dates.push({ date: dateStr, dayName: WEEKDAY_ZH[day], disabled, reason });
    }
    setCalendarDates(dates);
    const currentDate = watchedPickupDateRef.current;
    if (currentDate) {
      const found = dates.find(d => d.date === currentDate);
      if (!found || found.disabled) {
        setValue('pickup_date', '');
      }
    }
  }, [reservationRules, deliveryMethod, dayRules, lockedDates, setValue]);

  // 換到沒有該時段的日期（例：週六選 12:00–13:00 後改平日）→ 清掉時段，並在時段區說明原因
  useEffect(() => {
    if (deliveryMethod === 'pickup' && watchedPickupTime && !pickupSlotsFor(watchedPickupDate).includes(watchedPickupTime)) {
      // 剛從宅配切回自取時，這裡拿到的還是宅配時段（「上午」），清掉就好，不用說明
      setUnavailableSlot(/^\d/.test(watchedPickupTime) ? watchedPickupTime : '');
      setValue('pickup_time', '');
    }
  }, [deliveryMethod, watchedPickupDate, watchedPickupTime, setValue]);

  const totalPrice = getTotalPrice();

  const validateSelectedDate = useCallback(async (dateStr: string, method: 'pickup' | 'delivery') => {
    if (!dateStr) {
      setDateValidation(null);
      setValidatedDateKey(null);
      setIsDateValidationPending(false);
      return;
    }

    const validationKey = `${method}:${dateStr}`;
    const requestId = ++validationRequestRef.current;

    setIsDateValidationPending(true);
    setDateValidation(null);
    setValidatedDateKey(null);

    const settle = (result: { valid: boolean; reason: string } | null) => {
      if (requestId !== validationRequestRef.current) return;
      setDateValidation(result);
      setValidatedDateKey(validationKey);
      setIsDateValidationPending(false);
    };

    // 1. 營業日限制
    const block = getDayBlock(dateStr, method, dayRules);
    if (block) { settle({ valid: false, reason: DAY_BLOCK_MESSAGE[block] }); return; }

    // 2. 產能與 API 驗證
    try {
      const capacityResponse = await fetch(`/api/check-capacity?date=${dateStr}&delivery_method=${method}`);
      if (requestId !== validationRequestRef.current) return;

      if (capacityResponse.ok) {
        const capacity = await capacityResponse.json();
        if (requestId !== validationRequestRef.current) return;
        settle(!capacity.available
          ? { valid: false, reason: capacity.reason || '當日已達產能上限' }
          : { valid: true, reason: '' }
        );
      } else {
        settle({ valid: false, reason: '目前無法驗證日期容量，請稍後再試' });
      }
    } catch (error) {
      console.error('驗證日期錯誤:', error);
      settle({ valid: false, reason: '目前無法驗證日期容量，請稍後再試' });
    }
  }, [dayRules]);

  useEffect(() => {
    if (watchedPickupDate) {
      void validateSelectedDate(watchedPickupDate, deliveryMethod);
      return;
    }
    validationRequestRef.current += 1;
    setDateValidation(null);
    setValidatedDateKey(null);
    setIsDateValidationPending(false);
  }, [watchedPickupDate, deliveryMethod, validateSelectedDate]);

  const calculateDeliveryFee = (method: 'pickup' | 'delivery', subtotal: number): number => {
    if (method === 'pickup') return 0;
    const fee = deliveryConfig?.delivery_fee ?? 150;
    const threshold = deliveryConfig?.free_delivery_threshold ?? 2000;
    if (threshold > 0 && subtotal >= threshold) return 0;
    return fee;
  };

  const deliveryFee = calculateDeliveryFee(deliveryMethod, totalPrice);
  const finalPrice = getFinalPrice() + deliveryFee;
  const currentValidationKey = watchedPickupDate ? `${deliveryMethod}:${watchedPickupDate}` : null;
  const isSelectedDateInvalid = Boolean(
    watchedPickupDate &&
    currentValidationKey &&
    validatedDateKey === currentValidationKey &&
    dateValidation &&
    !dateValidation.valid
  );

  // 訂單寫入刻意維持 UPGRADE_SPEC R4 30 天首次觸點（kw_attr）；GA4／Meta 則由 captureShopSessionUtm() 追蹤當次工作階段。
  const getAttribution = () => {
    return readShopAttribution();
  };

  useEffect(() => {
    normalizePrices();
  }, [normalizePrices]);

  // 提交訂單
  const onSubmit = async (data: CheckoutFormData) => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    try {
      await submitOrder(data);
    } finally {
      submitLockRef.current = false;
    }
  };

  const submitOrder = async (data: CheckoutFormData) => {
    setCheckoutMessage('');
    if (!hasAvailableDeliveryMethod) {
      setCheckoutMessage('目前未開放自取或宅配，請稍後再試。');
      return;
    }
    if (data.delivery_method === 'pickup' && !pickupAvailable) {
      setCheckoutMessage('目前未開放門市自取，請改選宅配。');
      return;
    }
    if (data.delivery_method === 'delivery' && !deliveryAvailable) {
      setCheckoutMessage('目前未開放宅配，請改選門市自取。');
      return;
    }

    if (minOrderAmount > 0 && totalPrice < minOrderAmount) {
      setCheckoutMessage(`本店最低消費金額為 ${formatPrice(minOrderAmount)}（目前小計 ${formatPrice(totalPrice)}），請再加購後送出。`);
      return;
    }

    const currentValidationKey = data.pickup_date ? `${data.delivery_method}:${data.pickup_date}` : null;

    const isValidationStale = validatedDateKey !== currentValidationKey;
    const isDateInvalid = !dateValidation?.valid;
    if (isDateValidationPending || !currentValidationKey || isValidationStale || isDateInvalid) {
      setCheckoutMessage(dateValidation?.reason || '日期驗證尚未完成，請稍候再送出訂單');
      return;
    }

    setIsSubmitting(true);

    try {
      const uniqueMenuItems = Array.from(
        new Map(items.map((item) => [getMenuItemIdFromCartItemId(item.id), item.name])).entries()
      );
      const availabilityChecks = await Promise.all(
        uniqueMenuItems.map(async ([menuItemId, itemName]) => {
          const response = await fetch(
            `/api/check-menu-availability?date=${encodeURIComponent(data.pickup_date)}&menu_item_id=${encodeURIComponent(menuItemId)}`
          );
          const result = await response.json().catch(() => null);
          if (!response.ok || result?.available === false) {
            return {
              itemName,
              reason: result?.reason || '目前無法確認商品可訂購狀態',
            };
          }
          return null;
        })
      );
      const unavailableItem = availabilityChecks.find(Boolean);
      if (unavailableItem) {
        setCheckoutMessage(`商品「${unavailableItem.itemName}」目前無法預訂：${unavailableItem.reason}`);
        return;
      }

      // 組合地址
      let finalAddress = null;
      if (data.delivery_method === 'delivery') {
        finalAddress = `${data.delivery_city}${data.delivery_district}${data.delivery_address_detail}`;
      } else {
        finalAddress = STORE_PICKUP_ADDRESS;
      }

      const attribution = getAttribution() as {
        from?: string | null;
        mbti?: string | null;
        utm_source?: string | null;
        utm_medium?: string | null;
        utm_campaign?: string | null;
        utm_content?: string | null;
        utm_term?: string | null;
        landing_url?: string | null;
      };

      const mbtiType = attribution?.mbti ? String(attribution.mbti) : null;
      const sourceFrom = attribution?.from ? String(attribution.from) : null;

      const response = await fetch('/api/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_name: data.customer_name,
          phone: data.phone,
          email: data.email,
          pickup_time: `${data.pickup_date} ${data.pickup_time ?? ''}`.trim(),
          items: items.map((item) => ({
            id: item.id,
            name: item.name,
            variant_name: item.variant_name,
            price: item.price,
            quantity: item.quantity,
          })),
          total_price: finalPrice,
          promo_code: promoCode,
          discount_amount: discountAmount,
          original_price: totalPrice,
          final_price: finalPrice,
          delivery_method: data.delivery_method,
          delivery_address: finalAddress,
          delivery_fee: data.delivery_method === 'delivery' ? deliveryFee : 0,
          delivery_notes: data.delivery_notes,
          mbti_type: mbtiType,
          from_mbti_test: !!mbtiType,
          source_from: sourceFrom,
          utm_source: attribution?.utm_source || null,
          utm_medium: attribution?.utm_medium || null,
          utm_campaign: attribution?.utm_campaign || null,
          utm_content: attribution?.utm_content || null,
          utm_term: attribution?.utm_term || null,
          user_id: loggedInUser?.id || null,
          marketing_consent: data.marketing_consent ?? false,
        }),
      });

      const result = await response.json();

      if (result.success) {
        const newOrderId = result.order_id;
        const serverFinalPrice = Number(result.final_price ?? result.finalPrice ?? finalPrice);
        const confirmedFinalPrice = Number.isFinite(serverFinalPrice) ? serverFinalPrice : finalPrice;
        const nextSavedItems = items.map(item => ({
          name: item.name,
          quantity: item.quantity,
          price: item.price,
        }));

        let msg = `【月島甜點訂單確認】\n`;
        msg += `訂單編號：${newOrderId}\n`;
        msg += `訂購人：${data.customer_name} (${data.phone})\n`;
        msg += `總金額：${formatPrice(confirmedFinalPrice)}\n`;
        msg += `${data.delivery_method === 'delivery' ? '到貨日期' : '取貨日期'}：${data.pickup_date}\n`;
        if (data.delivery_method === 'delivery') {
          msg += `配送地址：${finalAddress}\n`;
          msg += `到貨時段：${data.pickup_time}\n`;
        } else {
          msg += `取貨時間：${data.pickup_time}\n`;
        }

        msg += `\n訂購內容：\n`;
        items.forEach(item => {
          msg += `● ${item.name} | ${item.variant_name || '單一規格'} x ${item.quantity}\n`;
        });

        if (data.delivery_notes) msg += `\n備註：${data.delivery_notes}`;

        if (bankTransferAvailable) {
          msg += `\n\n付款方式：\n`;
          msg += `LINE Bank (${paymentConfig?.bank_code ?? '824'}) ${paymentConfig?.bank_name ?? '連線商業銀行'}\n`;
          msg += `帳號：${paymentConfig?.bank_account ?? '111007479473'}\n`;
          msg += `備註欄請填寫：${newOrderId}\n`;
          msg += `\n付款完成後請回傳「後五碼」\n`;
          msg += `   （轉帳通知中的後五碼數字）`;
        }

        // 參照 map.kiwimu.com/menu：oaMessage 連結會把訊息直接帶進 LINE@ 對話框，客人按送出即可
        const lineUrl = `https://line.me/R/oaMessage/%40kiwimu/?${encodeURIComponent(msg)}`;

        setOrderId(newOrderId);
        setConfirmedName(data.customer_name);
        setConfirmedAmount(confirmedFinalPrice);
        setSavedItems(nextSavedItems);
        setLinePayUrl(lineUrl);
        setLineMessage(msg);
        setMemberLinked(result.member_linked);
        setIsPickupOrder(data.delivery_method === 'pickup');
        persistPendingOrder({
          orderId: newOrderId,
          customerName: data.customer_name,
          amount: confirmedFinalPrice,
          items: nextSavedItems,
          linePayUrl: lineUrl,
          lineMessage: msg,
          memberLinked: result.member_linked,
          isPickup: data.delivery_method === 'pickup',
          createdAt: new Date().toISOString(),
        });
        // 儲存聯絡資料到 profile（登入用戶）；會員已有的名字與電話不會被收件人資料蓋掉
        if (loggedInUser?.id) {
          fetch('/api/user/profile', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              full_name: data.customer_name,
              phone: data.phone,
              from_checkout: true,
            }),
          }).catch(() => { });
        }
        setOrderSuccess(true);
        clearCart();

        // 這筆訂單建立後，使用者在下一畫面還能改選 LINE Pay 付款並跳到
        // /order/success（那裡的 PurchaseTracker 也會送 purchase）。
        // 用共用的 sessionStorage key 擋掉同一個 orderId 被算兩次。
        if (!hasPurchaseBeenTracked(newOrderId)) {
          const tracked = trackShopEvent('purchase', {
            transaction_id: newOrderId,
            value: confirmedFinalPrice,
            currency: 'TWD',
            coupon: promoCode || undefined,
            discount: discountAmount || undefined,
            delivery_method: data.delivery_method,
            payment_method: 'bank_transfer',
            shipping: data.delivery_method === 'delivery' ? deliveryFee : 0,
            items: items.map(item => ({
              item_name: item.name,
              item_id: item.id,
              price: item.price,
              quantity: item.quantity,
              item_variant: item.variant_name || '單一規格',
            })),
          }, attribution);
          // 只有事件真的排進 dataLayer 才標記「追蹤過了」，避免沒送出卻被
          // 永久標記，導致使用者之後改走 LINE Pay 時 /order/success 的
          // PurchaseTracker 誤判「已經追蹤過」而整筆漏送。
          if (tracked) {
            markPurchaseTracked(newOrderId);
          }
        }

      } else {
        // HTTP 400＝驗證錯誤，訂單一定沒成立 → 維持「訂單失敗：」。
        // 其他狀態（500：寫入結果不明／寫入前失敗）直接顯示 API 訊息，不加「失敗」前綴，
        // 否則「尚未取得訂單確認…避免重複下單」會被讀成失敗而重複下單。
        // 訊息缺漏時無法判斷是否已寫入，保守顯示「尚未取得訂單確認」。
        setCheckoutMessage(
          response.status === 400 && result.message
            ? `訂單失敗：${result.message}`
            : result.message || '尚未取得訂單確認，請先至會員中心或透過 LINE 確認是否成立，避免重複下單。'
        );
      }
    } catch (error) {
      console.error('訂單錯誤:', error);
      setCheckoutMessage('尚未取得訂單確認，請先至會員中心或透過 LINE 確認是否成立，避免重複下單。');
    } finally {
      setIsSubmitting(false);
    }
  };

  // LINE Pay 付款跳轉
  const handleLinePayRedirect = async () => {
    setCheckoutMessage('');
    if (!paymentConfig?.can_use_line_pay) {
      setCheckoutMessage('LINE Pay 尚未開放，請先使用銀行轉帳付款');
      return;
    }

    setIsLinePayLoading(true);
    try {
      const res = await fetch('/api/payment/linepay/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, amount: confirmedAmount, items: savedItems }),
      });
      const data = await res.json();
      if (data.success && data.paymentUrl) {
        window.location.href = data.paymentUrl;
      } else if (res.status === 409) {
        setCheckoutMessage('此訂單已付款，將為您跳轉至訂單完成頁。');
        window.location.href = data.orderSuccessUrl || `/order/success?orderId=${orderId}`;
      } else {
        setCheckoutMessage(data.message || '目前無法連接 LINE Pay，請先確認原訂單及付款狀態，再重試或聯繫我們。');
      }
    } catch {
      setCheckoutMessage('目前無法連接 LINE Pay，請先確認原訂單及付款狀態，再重試或聯繫我們。');
    } finally {
      setIsLinePayLoading(false);
    }
  };

  // 驗證優惠碼邏輯 (略過 UI 顯示部分直接用)
  const handleValidatePromo = async () => {
    if (!promoInput.trim()) return;
    setPromoLoading(true);
    setPromoError('');
    setPromoMessage('');
    try {
      const response = await fetch('/api/promo-code/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoInput.toUpperCase().trim(), orderAmount: totalPrice }),
      });
      const result = await response.json();
      if (result.success && result.data.valid) {
        const normalizedCode = promoInput.toUpperCase().trim();
        setPromoCode(normalizedCode, result.data.discount_amount);
        setPromoInput('');
        setPromoError('');
        setPromoMessage(result.message || `已成功套用 ${normalizedCode}`);
      } else {
        clearPromoCode();
        setPromoError(result.message || result.data?.message || '優惠碼無效');
      }
    } catch (error) {
      clearPromoCode();
      setPromoError('驗證失敗，請稍後再試');
    }
    finally { setPromoLoading(false); }
  };

  const handleRemovePromo = () => {
    clearPromoCode();
    setPromoError('');
    setPromoMessage('已移除優惠碼。');
  };

  useEffect(() => {
    if (!promoCode) {
      return;
    }

    // Skip the first mount run — normalizePrices already synced the promo state
    if (!hasMountedPromoRef.current) {
      hasMountedPromoRef.current = true;
      return;
    }

    const revalidatePromo = async () => {
      try {
        const response = await fetch('/api/promo-code/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: promoCode, orderAmount: totalPrice }),
        });
        const result = await response.json();

        if (result.success && result.data.valid) {
          setPromoCode(promoCode, result.data.discount_amount);
          return;
        }

        clearPromoCode();
        setPromoError(result.message || '優惠碼已不符合目前訂單條件');
      } catch (error) {
        console.error('重新驗證優惠碼失敗:', error);
      }
    };

    void revalidatePromo();
  }, [promoCode, totalPrice, setPromoCode, clearPromoCode]);

  // 成功畫面：顯示訂單資訊 + 手動前往 LINE 按鈕
  // 一鍵：先把訂單資訊複製到剪貼簿，再跳到 LINE@（訊息會自動帶入；沒帶入時可直接貼上）
  const handleLineHandoff = async () => {
    if (!linePayUrl) return;
    if (lineMessage && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(lineMessage);
        setLineCopyState('copied');
      } catch {
        setLineCopyState('failed');
      }
    }
    window.location.href = linePayUrl;
  };

  if (orderSuccess) {
    return (
      <div className="min-h-screen bg-moon-black flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-6">
          {/* 標題 */}
          <div className="text-center space-y-2">
            <CheckCircle className="w-12 h-12 text-moon-accent mx-auto" />
            <h2 className="brand-title text-xl">訂單成立</h2>
            <p className="brand-eyebrow">ORDER CONFIRMED</p>
          </div>

          {/* 訂單摘要 */}
          <div className="border border-moon-border/30 p-5 space-y-3 bg-moon-dark/40">
            <div className="flex justify-between text-sm">
              <span className="text-moon-muted">訂單編號</span>
              <span className="text-moon-accent font-mono tracking-widest">{orderId}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-moon-muted">訂購人</span>
              <span className="text-moon-text">{confirmedName}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-moon-muted">應付金額</span>
              <span className="text-moon-accent font-light">{formatPrice(confirmedAmount)}</span>
            </div>
          </div>

          {/* LINE@ 一鍵傳送訂單資訊（店家客服以 LINE@ 對話為準） */}
          {linePayUrl && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={handleLineHandoff}
                className="flex items-center justify-center gap-2 w-full bg-[#06C755] hover:bg-[#05b04b] text-white py-4 tracking-widest text-sm transition-colors"
              >
                一鍵複製訂單，傳到 LINE@
              </button>
              <p className="text-xs leading-relaxed text-moon-muted text-center">
                {lineCopyState === 'copied'
                  ? '訂單資訊已複製。若 LINE 對話框沒有自動帶入，長按輸入框貼上後送出即可。'
                  : '會開啟月島甜點 LINE@，訂單資訊自動帶入對話框，請按送出，讓店員收到訊息。付款狀態請查看原訂單。'}
              </p>
            </div>
          )}

          <p className="text-sm leading-relaxed text-moon-muted">請先確認原訂單的付款狀態。尚未付款時，可在這裡繼續付款，無須重新下單。</p>
          {checkoutMessage && <p role="alert" className="border border-red-400/30 p-3 text-sm leading-relaxed text-moon-text">{checkoutMessage}</p>}

          {/* LINE Pay 按鈕（由後台付款設定與公開狀態控制）*/}
          {paymentConfig?.can_use_line_pay && (
            <button
              onClick={handleLinePayRedirect}
              disabled={isLinePayLoading}
              className="flex items-center justify-center gap-2 w-full bg-[#00B900] disabled:opacity-40 disabled:cursor-not-allowed text-white py-4 tracking-widest text-sm"
            >
              {isLinePayLoading ? '前往 LINE Pay 中...' : '使用 LINE Pay 付款'}
            </button>
          )}

          {bankTransferAvailable && (
            <div className="border border-moon-border/20 p-4 space-y-2 bg-moon-dark/20">
              <p className="text-xs text-moon-muted tracking-wider mb-2">{paymentConfig?.can_use_line_pay ? '— 或改用轉帳 —' : '— 轉帳付款資訊 —'}</p>
              <p className="text-sm text-moon-text">LINE Bank（{paymentConfig?.bank_code ?? '824'}）{paymentConfig?.bank_name ?? '連線商業銀行'}</p>
              <p className="text-sm text-moon-text">帳號：{paymentConfig?.bank_account ?? '111007479473'}</p>
              <p className="text-xs text-moon-muted mt-2">
                轉帳備註請填寫訂單編號：<span className="text-moon-accent font-mono">{orderId}</span>
              </p>
              <p className="text-xs text-moon-muted">完成後請在 LINE 回傳後五碼</p>
            </div>
          )}

          {memberLinked === false && <SaveOrderToPassport key={orderId} orderId={orderId} pickup={isPickupOrder} onSaved={handleOrderSaved} />}
          {memberLinked && <p role="status" className="text-center text-xs text-moon-muted">這筆訂單已存在你的護照。</p>}

          <p className="text-center text-xs text-moon-muted">
            訂單通知使用您填寫的 Email。若未收到，請查看垃圾郵件或至會員中心確認。
          </p>

          <Link href="/" className="flex min-h-11 items-center justify-center text-center text-xs text-moon-muted underline underline-offset-4">
            返回首頁
          </Link>

          <Link
            href="/account"
            className="flex min-h-11 items-center justify-center text-center text-xs text-moon-muted underline underline-offset-4 transition-colors hover:text-moon-accent"
          >
            前往會員中心
          </Link>

          <button
            type="button"
            onClick={clearPendingOrder}
            className="flex min-h-11 w-full items-center justify-center text-center text-xs text-moon-muted underline underline-offset-4 transition-colors hover:text-moon-accent"
          >
            建立新訂單
          </button>
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="min-h-screen bg-moon-black py-16 flex items-center justify-center">
        <div className="text-center">
          <h2 className="brand-title text-2xl mb-4">購物車是空的</h2>
          <p className="text-sm text-moon-muted mb-6">先選一些甜點再來結帳吧</p>
          <Link
            href="/"
            className="inline-flex border border-moon-border px-8 py-3 text-moon-text transition-colors hover:bg-moon-border"
          >
            返回選購
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="shop-checkout min-h-screen bg-moon-black py-8 sm:py-12 lg:py-16">
      <CheckoutViewTracker items={items} value={getFinalPrice()} coupon={promoCode} discount={discountAmount} />
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        {/* 步驟引導 */}
        <div className="flex justify-center gap-2 sm:gap-8 mb-6 sm:mb-8">
          <div className="flex items-center gap-2">
            <span className="w-6 h-6 rounded-full bg-moon-accent text-moon-black text-xs flex items-center justify-center">1</span>
            <span className="text-xs text-moon-muted">選商品</span>
          </div>
          <div className="w-3 sm:w-8 h-px bg-moon-border self-center" />
          <div className="flex items-center gap-2">
            <span className="w-6 h-6 rounded-full border border-moon-accent text-moon-accent text-xs flex items-center justify-center">2</span>
            <span className="text-xs text-moon-accent">填資料</span>
          </div>
          <div className="w-3 sm:w-8 h-px bg-moon-border self-center" />
          <div className="flex items-center gap-2">
            <span className="w-6 h-6 rounded-full border border-moon-border text-moon-muted text-xs flex items-center justify-center">3</span>
            <span className="text-xs text-moon-muted">確認訂單</span>
          </div>
        </div>

        <h1 className="brand-display text-2xl sm:text-3xl lg:text-4xl text-center mb-8 sm:mb-12 lg:mb-16">
          填寫訂單
        </h1>

        {previousOrderId && (
          <p className="mb-8 border border-moon-border bg-moon-dark/40 p-4 text-center text-sm text-moon-text">
            你有一筆剛送出的訂單 {previousOrderId}，這裡填的是另一張新訂單。
            <button
              type="button"
              onClick={() => restorePendingOrder(true)}
              className="ml-2 min-h-11 underline underline-offset-4 text-moon-accent"
            >
              查看上一筆訂單
            </button>
          </p>
        )}

        <div className="grid lg:grid-cols-2 gap-8 lg:gap-12">
          {/* 左側：訂單總覽 */}
          <div className="min-w-0">
            <div className="shop-order-summary border border-moon-border bg-moon-dark p-4 sm:p-6 lg:p-8 sticky top-24">
              <h2 className="brand-title text-lg sm:text-xl mb-6 sm:mb-8">訂單摘要</h2>
              {/* Product List */}
              <div className="space-y-4 mb-6">
                {items.map((item) => (
                  <div key={item.id} className="flex gap-4 border-b border-moon-border pb-4 last:border-0">
                    <div className="relative w-16 h-16 bg-moon-gray shrink-0">
                      {item.image_url && <Image src={item.image_url} alt={item.name} fill sizes="64px" className="object-cover" />}
                    </div>
                    <div className="flex-1">
                      <h3 className="text-sm text-moon-accent">{item.name}</h3>
                      <p className="text-xs text-moon-muted">{item.variant_name}</p>
                      <p className="text-xs text-moon-muted">{formatPrice(item.price)} x {item.quantity}</p>
                    </div>
                    <div className="text-sm text-moon-accent">{formatPrice(item.price * item.quantity)}</div>
                  </div>
                ))}
              </div>

              {/* Totals */}
              <div className="space-y-2 pt-4 border-t border-moon-border">
                <div className="flex justify-between text-moon-muted text-sm"><span>小計</span><span>{formatPrice(totalPrice)}</span></div>
                {totalPrice < minOrderAmount && (
                  <p role="status" className="text-sm text-moon-accent">
                    最低消費 {formatPrice(minOrderAmount)}，還差 {formatPrice(minOrderAmount - totalPrice)}。<Link className="underline" href="/">繼續選購</Link>
                  </p>
                )}
                {discountAmount > 0 && (
                  <div className="flex justify-between text-moon-accent text-sm"><span>折扣</span><span>-{formatPrice(discountAmount)}</span></div>
                )}
                {watchedDeliveryMethod === 'delivery' && (
                  <div className="flex justify-between text-moon-muted text-sm"><span>運費</span><span>{formatPrice(deliveryFee)}</span></div>
                )}
                <div className="flex justify-between text-moon-accent text-xl pt-2 border-t border-moon-border mt-2">
                  <span>總計</span><span>{formatPrice(finalPrice)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* 右側：表單 */}
          <div className="min-w-0">
            <form onSubmit={handleSubmit(onSubmit)} className="shop-checkout-form border border-moon-border bg-moon-dark p-4 sm:p-6 lg:p-8 space-y-6">

              {/* Promo Code */}
              <div className="space-y-2">
                <label className="text-xs tracking-widest text-moon-muted flex items-center gap-2"><Tag size={12} /> 優惠碼</label>
                <div className="flex gap-2">
                  <input
                    value={promoInput}
                    onChange={e => setPromoInput(e.target.value)}
                    className="min-w-0 flex-1 bg-moon-black border border-moon-border px-3 py-2 text-moon-text text-sm focus:border-moon-accent outline-hidden placeholder:text-moon-muted"
                    placeholder="若有優惠碼請輸入"
                  />
                  <button
                    type="button"
                    onClick={handleValidatePromo}
                    disabled={promoLoading}
                    className="px-4 bg-moon-accent text-moon-black text-xs hover:opacity-90 transition-colors disabled:opacity-50"
                  >
                    {promoLoading ? '驗證中...' : '套用'}
                  </button>
                </div>
                {promoCode ? (
                  <div className="flex items-center justify-between rounded border border-moon-accent/30 bg-moon-accent/10 px-3 py-2 text-xs">
                    <div className="space-y-1">
                      <p className="text-moon-accent">已套用優惠碼：{promoCode}</p>
                      <p className="text-moon-muted">本次折扣：{formatPrice(discountAmount)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRemovePromo}
                      className="text-moon-muted transition-colors hover:text-moon-accent"
                    >
                      移除
                    </button>
                  </div>
                ) : null}
                {promoMessage && <p className="text-xs shop-status-success">{promoMessage}</p>}
                {promoError && <p role="alert" className="text-xs shop-status-error">{promoError}</p>}
              </div>

              {/* Personal Info */}
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-moon-border pb-2">
                  <h3 className="text-sm font-light text-moon-accent">聯絡資訊</h3>
                  {authStatus === 'loading' ? (
                    <span className="text-xs text-moon-muted">正在確認會員登入狀態...</span>
                  ) : loggedInUser ? (
                    <span className="text-xs text-moon-accent bg-moon-accent/10 px-2 py-1 rounded flex items-center gap-1">
                      <User size={12} /> 會員：{loggedInUser.email}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCheckoutLogin}
                      disabled={authLoginBusy}
                      className="flex items-center gap-1 text-xs text-moon-muted underline decoration-dotted transition-colors hover:text-moon-accent disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <LogIn size={12} /> {authLoginBusy ? '登入中...' : '已是會員？登入'}
                    </button>
                  )}
                </div>
                <div className="rounded border border-moon-border/60 bg-moon-black/40 px-3 py-3 text-xs text-moon-muted">
                  <div className="flex items-center justify-between gap-3">
                    <p>{authMessage || '登入後可自動帶入會員姓名、電話與 Email。'}</p>
                    {authStatus !== 'authenticated' ? (
                      <button
                        type="button"
                        aria-label="重新確認會員登入狀態"
                        onClick={() => void resolveCheckoutSession()}
                        className="shrink-0 text-moon-accent transition-colors hover:text-moon-text"
                      >
                        <RefreshCw className="size-4" />
                      </button>
                    ) : null}
                  </div>
                </div>
                <div>
                  <label htmlFor="checkout-customer_name" className="text-xs text-moon-muted block mb-1">姓名 <span className="text-moon-accent">*</span></label>
                  <input
                    id="checkout-customer_name"
                    autoComplete="name"
                    aria-invalid={!!errors.customer_name}
                    aria-describedby={errors.customer_name ? 'error-customer_name' : undefined}
                    {...register('customer_name', { required: '請填寫姓名' })}
                    placeholder="例：王小明"
                    className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden placeholder:text-moon-muted"
                  />
                  {errors.customer_name && <p id="error-customer_name" className="text-xs shop-status-error mt-1">{errors.customer_name.message}</p>}
                </div>
                <div>
                  <label htmlFor="checkout-phone" className="text-xs text-moon-muted block mb-1">電話 <span className="text-moon-accent">*</span></label>
                  <input
                    type="tel"
                    id="checkout-phone"
                    autoComplete="tel"
                    aria-invalid={!!errors.phone}
                    aria-describedby={errors.phone ? 'error-phone' : undefined}
                    {...register('phone', { required: '請填寫聯絡電話' })}
                    placeholder="例：0912-345-678"
                    className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden placeholder:text-moon-muted"
                  />
                  {errors.phone && <p id="error-phone" className="text-xs shop-status-error mt-1">{errors.phone.message}</p>}
                </div>
                <div>
                  <label htmlFor="checkout-email" className="text-xs text-moon-muted block mb-1">電子信箱 <span className="text-moon-accent">*</span></label>
                  <input
                    type="email"
                    id="checkout-email"
                    autoComplete="email"
                    aria-invalid={!!errors.email}
                    aria-describedby={errors.email ? 'error-email' : undefined}
                    {...register('email', { required: '請填寫 Email' })}
                    placeholder="例：example@gmail.com"
                    className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden placeholder:text-moon-muted"
                  />
                  <p className="text-xs text-moon-muted mt-1">
                    訂單確認與匯款資訊將寄至此信箱
                  </p>
                  {errors.email && <p id="error-email" className="text-xs shop-status-error mt-1">{errors.email.message}</p>}
                </div>
              </div>

              {/* Delivery Method */}
              <div className="space-y-4">
                <h3 className="text-sm font-light text-moon-accent border-b border-moon-border pb-2">取貨方式</h3>
                <div className="grid grid-cols-2 gap-4">
                  <label className={`border p-4 text-center transition-all ${!pickupAvailable ? 'cursor-not-allowed border-dashed border-moon-border text-moon-muted opacity-90' : watchedDeliveryMethod === 'pickup' ? 'cursor-pointer border-moon-accent bg-moon-accent/10' : 'cursor-pointer border-moon-border'}`}>
                    <input type="radio" value="pickup" {...register('delivery_method')} disabled={!pickupAvailable} className="sr-only" />
                    <Store className="mx-auto mb-2 h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
                    <div className="text-xs">門市自取</div>
                    {!pickupAvailable && <div className="mt-1 text-xs text-moon-muted">暫停開放</div>}
                  </label>
                  <label className={`border p-4 text-center transition-all ${!deliveryAvailable ? 'cursor-not-allowed border-dashed border-moon-border text-moon-muted opacity-90' : watchedDeliveryMethod === 'delivery' ? 'cursor-pointer border-moon-accent bg-moon-accent/10' : 'cursor-pointer border-moon-border'}`}>
                    <input type="radio" value="delivery" {...register('delivery_method')} disabled={!deliveryAvailable} className="sr-only" />
                    <Truck className="mx-auto mb-2 h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
                    <div className="text-xs">{deliveryConfig ? `宅配 (+${formatPrice(deliveryConfig.delivery_fee)})` : '宅配'}</div>
                    {!deliveryAvailable && <div className="mt-1 text-xs text-moon-muted">{deliveryBlockedByCart ? '含僅自取商品' : deliveryConfigLoading ? '確認中' : deliveryConfigFailed ? '暫時無法選擇' : '暫停開放'}</div>}
                  </label>
                </div>
                {deliveryBlockedByCart && deliveryConfig?.delivery_available && (
                  <p className="text-xs text-moon-muted">
                    {`「${pickupOnlyCartItems.map((item) => item.name).join('」、「')}」僅限門市自取，購物車有這些商品時無法宅配。`}
                  </p>
                )}
                {!hasAvailableDeliveryMethod && (
                  <p className="text-xs shop-status-error">目前未開放自取或宅配，請稍後再試。</p>
                )}
              </div>

              {/* Date Selection — 格子選單 */}
              <div className="space-y-3">
                <label className="text-xs text-moon-muted block">
                  {deliveryMethod === 'pickup' ? '取貨日期' : '期望到貨日期'} <span className="text-moon-accent">*</span>
                </label>
                <p className="text-xs text-moon-muted">
                  {deliveryMethod === 'pickup'
                    ? describeClosedDays(dayRules.closed_days, '公休')
                    : describeClosedDays(Array.from(new Set([...dayRules.closed_days, 0])), '不配送')} • 需提前 {Math.max(0, Number(reservationRules?.min_advance_days ?? 3))} 天預訂
                </p>

                {/* 隱藏 input 用於 react-hook-form 驗證 */}
                <input type="hidden" {...register('pickup_date', { required: '請選擇日期' })} />

                {/* 週日到週六固定七欄；第一天依星期對齊，同一個星期幾永遠在同一欄。
                    全站按鈕最小寬 44px 在小手機會讓七欄重疊，所以格子寬度跟著欄走、高度維持 56px。 */}
                <div className="grid grid-cols-7 gap-1 text-center text-xs text-moon-muted" aria-hidden="true">
                  {WEEKDAY_ZH.map((name) => <span key={name}>{name}</span>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {calendarDates.map(({ date, dayName, disabled, reason }, index) => {
                    const [, month, day] = date.split('-').map(Number);
                    return (
                    <button
                      key={date}
                      type="button"
                      disabled={disabled}
                      title={disabled ? reason : date}
                      aria-label={`${month}月${day}日 週${dayName} ${reason}`.trim()}
                      aria-pressed={watchedPickupDate === date}
                      style={index === 0 ? { gridColumnStart: weekdayOf(date) + 1 } : undefined}
                      onClick={() => {
                        if (watchedPickupDate === date) {
                          void validateSelectedDate(date, deliveryMethod);
                          return;
                        }
                        setDateValidation(null);
                        setValidatedDateKey(null);
                        setIsDateValidationPending(true);
                        setValue('pickup_date', date, { shouldDirty: true, shouldValidate: true });
                      }}
                      className={`flex min-h-14! min-w-0! flex-col items-center justify-center py-1 border text-center transition-all text-xs
                        ${watchedPickupDate === date
                          ? 'border-moon-accent bg-moon-accent/20 text-moon-accent'
                          : disabled
                            ? 'border-dashed border-moon-border text-moon-muted cursor-not-allowed bg-moon-gray/40'
                            : 'border-moon-border text-moon-text hover:border-moon-accent hover:text-moon-accent'
                        }`}
                    >
                      {(index === 0 || day === 1) && <span className="text-xs">{`${month}月`}</span>}
                      <span className={disabled ? 'text-sm font-light line-through' : 'text-base font-medium'}>{day}</span>
                      {disabled && <span className="text-xs">{reason}</span>}
                    </button>
                    );
                  })}
                </div>

                {watchedPickupDate && <p className="text-xs text-moon-accent">已選：{formatPickedDate(watchedPickupDate)}</p>}
                {errors.pickup_date && <p className="text-xs shop-status-error">{errors.pickup_date.message}</p>}
                {dateValidation && !dateValidation.valid && <p className="text-xs shop-status-error">{dateValidation.reason}</p>}

                <div>
                    <label className="text-xs text-moon-muted block mb-1">{deliveryMethod === 'pickup' ? '取貨時段' : '到貨時段'} <span className="text-moon-accent">*</span></label>
                    {/* 每天開放的自取時段不同，所以先選日期；宅配的上午／下午跟日期無關 */}
                    {unavailableSlot && watchedPickupDate && !pickupSlotsFor(watchedPickupDate).includes(unavailableSlot) && (
                      <p role="status" className="text-xs shop-status-error mb-2">這天沒有 {unavailableSlot}，請重新選一個時段。</p>
                    )}
                    {deliveryMethod === 'pickup' && !watchedPickupDate ? (
                      <p className="text-xs text-moon-muted">先選上面的日期，再選時段。</p>
                    ) : (
                    <div className={`grid gap-2 ${deliveryMethod === 'pickup' ? 'grid-cols-3' : 'grid-cols-2'}`}>
                      {(deliveryMethod === 'pickup' ? pickupSlotsFor(watchedPickupDate) : DELIVERY_TIME_SLOTS).map(slot => (
                        <button
                          key={slot}
                          type="button"
                          aria-pressed={watchedPickupTime === slot}
                          onClick={() => {
                            setUnavailableSlot('');
                            setValue('pickup_time', slot, { shouldDirty: true, shouldValidate: true });
                          }}
                          className={`min-h-11 border py-2 text-xs transition-all ${watchedPickupTime === slot
                            ? 'border-moon-accent bg-moon-accent/20 text-moon-accent'
                            : 'border-moon-border text-moon-muted hover:border-moon-accent'
                            }`}
                        >
                          {slot}
                        </button>
                      ))}
                    </div>
                    )}
                    {deliveryMethod === 'delivery' && (
                      <p className="text-xs text-moon-muted mt-2">※ 無法指定確切到貨時間，實際以貨運司機配送為主。</p>
                    )}
                    <input type="hidden" {...register('pickup_time', { required: '請選擇時段' })} />
                    {errors.pickup_time && <p className="text-xs shop-status-error mt-1">{errors.pickup_time.message}</p>}
                  </div>
              </div>

              {/* Address Section */}
              <div className="space-y-4">
                <h3 className="text-sm font-light text-moon-accent border-b border-moon-border pb-2">
                  {deliveryMethod === 'pickup' ? '自取地址' : '宅配地址'}
                </h3>

                {deliveryMethod === 'pickup' ? (
                  <div className="bg-moon-black/50 p-4 border border-moon-border flex items-start gap-3">
                    <MapPin className="text-moon-accent mt-1" size={16} />
                    <div>
                      <p className="text-moon-text text-sm">月島甜點店</p>
                      <p className="text-moon-muted text-xs">台南市安南區本原街一段97巷168號</p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <select
                          {...deliveryCityField}
                          onChange={(e) => {
                            deliveryCityField.onChange(e);
                            setSelectedCity(e.target.value);
                            setValue('delivery_district', '', { shouldDirty: true, shouldValidate: true });
                          }}
                          className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden"
                        >
                          <option value="">請選擇縣市</option>
                          {TAIWAN_CITIES.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                        </select>
                        {errors.delivery_city && <p className="text-xs shop-status-error mt-1">{errors.delivery_city.message}</p>}
                      </div>
                      <div>
                        <select
                          {...deliveryDistrictField}
                          className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden"
                        >
                          <option value="">請選擇區域</option>
                          {districts.map(d => <option key={d} value={d}>{d}</option>)}
                        </select>
                        {errors.delivery_district && <p className="text-xs shop-status-error mt-1">{errors.delivery_district.message}</p>}
                      </div>
                    </div>
                    <div>
                      <input
                        {...register('delivery_address_detail', { required: deliveryMethod === 'delivery' ? '請輸入詳細地址' : false })}
                        placeholder="例：中正路 123 號"
                        className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden placeholder:text-moon-muted"
                      />
                      {errors.delivery_address_detail && <p className="text-xs shop-status-error mt-1">{errors.delivery_address_detail.message}</p>}
                    </div>
                  </div>
                )}
                <label className="block space-y-2">
                  <span className="text-xs text-moon-muted">訂單備註（選填）</span>
                  <textarea
                    {...register('delivery_notes', { maxLength: { value: 300, message: '備註請控制在 300 字以內' } })}
                    placeholder="例：由家人代領"
                    rows={2}
                    maxLength={300}
                    className="w-full bg-moon-black border border-moon-border px-3 py-2 text-moon-text focus:border-moon-accent outline-hidden placeholder:text-moon-muted"
                  />
                  <span className="block text-xs text-moon-muted">過敏或客製需求，請先用 LINE 或電話跟店員確認。</span>
                </label>
              </div>

              {/* 行銷 opt-in（可隨時退訂）*/}
              <label className="flex items-start gap-2 cursor-pointer text-xs text-moon-muted">
                <input type="checkbox" {...register('marketing_consent')} className="mt-0.5 w-4 h-4 shrink-0" />
                <span>我願意接收月島甜點的優惠與新品資訊（可隨時退訂）</span>
              </label>

              {checkoutMessage && <p role="alert" className="border border-red-400/30 p-3 text-sm leading-relaxed text-moon-text">{checkoutMessage}</p>}

              <button
                type="submit"
                aria-busy={isSubmitting || isDateValidationPending}
                disabled={isSubmitting || isDateValidationPending || isSelectedDateInvalid || !hasAvailableDeliveryMethod}
                className="w-full shop-cta py-4 text-sm tracking-widest transition-colors disabled:opacity-50"
              >
                {isSubmitting
                  ? '處理中，請稍候...'
                  : !hasAvailableDeliveryMethod
                    ? '目前未開放下單'
                  : isDateValidationPending
                    ? '驗證日期中，請稍候...'
                    : isSelectedDateInvalid
                      ? '日期不可用，請重新選擇'
                      : `送出訂單 · 總計 ${formatPrice(finalPrice)}`}
              </button>

            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
