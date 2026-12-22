/**
 * 客人看得到的金額一律用這個格式：NT$1,990。
 * 只用在畫面與訊息文字；送給 GA、像素、付款或寫進資料庫的數值不要經過這裡。
 */
export function formatPrice(amount: number): string {
  return `NT$${Number(amount).toLocaleString('zh-TW', { maximumFractionDigits: 0 })}`;
}
