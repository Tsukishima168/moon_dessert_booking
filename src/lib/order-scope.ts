export const SHOP_CHECKOUT_SITE = 'shop'
export const MAP_CHECKOUT_SITE = 'map'
export const USER_VISIBLE_CHECKOUT_SITES = [SHOP_CHECKOUT_SITE, MAP_CHECKOUT_SITE] as const

// 店務只處理這兩個結帳入口，與會員讀取、金流授權分開。
export const ADMIN_ORDER_SITES = [SHOP_CHECKOUT_SITE, MAP_CHECKOUT_SITE] as const
export type AdminSite = typeof ADMIN_ORDER_SITES[number]
export function adminOrderSites(site: string | null): readonly AdminSite[] | null {
  if (!site || site === 'all') return ADMIN_ORDER_SITES
  if (site === SHOP_CHECKOUT_SITE || site === MAP_CHECKOUT_SITE) return [site]
  return null
}

// 地圖下單只選日期，建單時一律補 13:00；真正的時間由門市在 LINE 約定。
// 未改過的 13:00 不能當成約定時間顯示或寄給客人。
export function isPickupTimeUnconfirmed(site: string | undefined, pickupTime: string | null | undefined): boolean {
  return site === MAP_CHECKOUT_SITE && /^\d{4}-\d{2}-\d{2}[ T]13:00$/.test(pickupTime ?? '')
}

export function pickupTimeLabel(site: string | undefined, pickupTime: string | null | undefined, note = '時間待確認'): string {
  const time = (pickupTime ?? '').replace('T', ' ')
  return isPickupTimeUnconfirmed(site, time) ? `${time.slice(0, 10)}（${note}）` : time
}
