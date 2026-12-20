// 付款設定解析：結帳頁與會員訂單頁共用，避免兩邊顯示不同的匯款資訊。
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

type LinePayStatus = 'hidden' | 'internal_test' | 'public';
export interface PaymentConfig {
  bank_name: string;
  bank_code: string;
  bank_account: string;
  line_pay: boolean;
  line_pay_status: LinePayStatus;
  can_use_line_pay: boolean;
  bank_transfer: boolean;
}

function parseLinePayStatus(value: unknown): LinePayStatus {
  return value === 'internal_test' || value === 'public' ? value : 'hidden';
}
export function parsePaymentConfig(raw: unknown): PaymentConfig {
  const o = isRecord(raw) ? raw : {};
  const m = isRecord(o.methods) ? o.methods : {};
  const linePayEnabled = typeof m.line_pay === 'boolean' ? m.line_pay : false;
  const linePayStatus = parseLinePayStatus(o.line_pay_status);
  return {
    bank_name: typeof o.bank_name === 'string' && o.bank_name ? o.bank_name : '連線商業銀行',
    bank_code: typeof o.bank_code === 'string' && o.bank_code ? o.bank_code : '824',
    bank_account: typeof o.bank_account === 'string' && o.bank_account ? o.bank_account : '111007479473',
    line_pay: linePayEnabled,
    line_pay_status: linePayStatus,
    can_use_line_pay: linePayEnabled && linePayStatus === 'public',
    bank_transfer: typeof m.bank_transfer === 'boolean' ? m.bank_transfer : true,
  };
}
export function mergeLinePayStatus(base: PaymentConfig, raw: unknown): PaymentConfig {
  const o = isRecord(raw) ? raw : {};
  const linePayEnabled = typeof o.enabled === 'boolean' ? o.enabled : base.line_pay;
  const linePayStatus = parseLinePayStatus(o.status);
  return {
    ...base,
    line_pay: linePayEnabled,
    line_pay_status: linePayStatus,
    can_use_line_pay: typeof o.can_use_line_pay === 'boolean'
      ? o.can_use_line_pay
      : linePayEnabled && linePayStatus === 'public',
  };
}
