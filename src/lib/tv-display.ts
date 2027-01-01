export const TV_SETTING_KEY = 'store_tv_display';
export const REWARDS_EARLIEST = Date.parse('2027-03-01T00:00:00+08:00');
export const TV_SLIDES = [
  { id: 'seasonal', name: '本季甜點', duration: 15 },
  { id: 'gacha', name: '月島每日一抽', duration: 20 },
  { id: 'mbti', name: '靈魂甜點測驗', duration: 15 },
  { id: 'passport', name: '月島護照・會員累點', duration: 15 },
  { id: 'exhibit', name: '島嶼之上展覽', duration: 20 },
  { id: 'menu', name: '甜點菜單・預訂', duration: 15 },
  { id: 'rewards', name: '會員點數兌換', duration: 20 },
  { id: 'notice', name: '門市公告', duration: 15 },
] as const;
export type TvSlideId = typeof TV_SLIDES[number]['id'];
export const TV_QR_TARGETS = ['shop', 'gacha', 'mbti', 'passport', 'exhibit', 'menu', 'line', 'rewards'] as const;
export type TvQrTarget = typeof TV_QR_TARGETS[number];
export type TvSlideSetting = { id: TvSlideId; enabled: boolean; duration: number };
export interface TvSettings {
  slides: TvSlideSetting[];
  mode: 'loop' | 'hold';
  holdSlide: TvSlideId;
  featuredIds: string[];
  soldOutIds: string[];
  notice: { title: string; body: string; target: TvQrTarget };
}
export interface TvProduct {
  id: string;
  name: string;
  category: string;
  image: string;
  price: number | null;
  available: boolean;
}
export interface TvGacha {
  status: 'upcoming' | 'open' | 'closed' | 'ended' | 'unavailable';
  endsOn: string | null;
  remaining: { crepe: number | null; basque: number | null; mystery: number | null };
}
export interface TvReward { name: string; points: number; }
export interface TvSnapshot {
  config: TvSettings;
  version: string | null;
  fetchedAt: string;
  products: TvProduct[];
  menuAvailable: boolean;
  gacha: TvGacha;
  rewards: TvReward[];
}
const known = new Set<string>(TV_SLIDES.map(s => s.id));
const targets = new Set<string>(TV_QR_TARGETS);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const trim = (x: unknown, max: number) => typeof x === 'string' ? x.trim().slice(0, max) : '';
function ids(value: unknown, max: number) {
  return Array.isArray(value) ? [...new Set(value.filter((x): x is string => typeof x === 'string' && UUID.test(x)))].slice(0, max) : [];
}
export function defaultTvSettings(): TvSettings {
  return {
    slides: TV_SLIDES.map(s => ({ id: s.id, enabled: s.id !== 'notice', duration: s.duration })),
    mode: 'loop', holdSlide: 'seasonal', featuredIds: [], soldOutIds: [],
    notice: { title: '', body: '', target: 'line' },
  };
}
/** The public player consumes only validated, public display fields. */
export function normalizeTvSettings(raw: unknown): TvSettings {
  const defaults = defaultTvSettings();
  if (!record(raw)) return defaults;
  const saved = Array.isArray(raw.slides) ? raw.slides.filter(record) : [];
  const result: TvSlideSetting[] = [];
  for (const slide of saved) {
    if (typeof slide.id !== 'string' || !known.has(slide.id) || result.some(s => s.id === slide.id)) continue;
    const fallback = defaults.slides.find(s => s.id === slide.id)!;
    result.push({ id: fallback.id, enabled: typeof slide.enabled === 'boolean' ? slide.enabled : fallback.enabled,
      duration: typeof slide.duration === 'number' && Number.isInteger(slide.duration) && slide.duration >= 8 && slide.duration <= 60
        ? slide.duration : fallback.duration });
  }
  for (const slide of defaults.slides) if (!result.some(s => s.id === slide.id)) result.push(slide);
  const notice = record(raw.notice) ? raw.notice : {};
  return {
    slides: result, mode: raw.mode === 'hold' ? 'hold' : 'loop',
    holdSlide: typeof raw.holdSlide === 'string' && known.has(raw.holdSlide) ? raw.holdSlide as TvSlideId : defaults.holdSlide,
    featuredIds: ids(raw.featuredIds, 4), soldOutIds: ids(raw.soldOutIds, 100),
    notice: { title: trim(notice.title, 48), body: trim(notice.body, 160),
      target: typeof notice.target === 'string' && targets.has(notice.target) ? notice.target as TvQrTarget : 'line' },
  };
}
/** Reject malformed admin writes rather than silently replacing operator settings. */
export function validateTvSettings(raw: unknown): string | null {
  if (!record(raw) || !Array.isArray(raw.slides) || raw.slides.length !== TV_SLIDES.length) return '播放清單格式不正確';
  if (raw.slides.some(s => !record(s) || typeof s.id !== 'string' || !known.has(s.id) ||
    typeof s.enabled !== 'boolean' || !Number.isInteger(s.duration) || Number(s.duration) < 8 || Number(s.duration) > 60) ||
    new Set(raw.slides.map(s => s.id)).size !== TV_SLIDES.length) return '畫面不可重複，播放時間須為 8–60 秒整數';
  if (!raw.slides.some(s => s.enabled && s.id !== 'rewards' && s.id !== 'gacha' && s.id !== 'notice')) return '請至少保留一個常設畫面';
  if (!['loop','hold'].includes(String(raw.mode)) || typeof raw.holdSlide !== 'string' || !known.has(raw.holdSlide)) return '播放模式不正確';
  for (const [value, max] of [[raw.featuredIds, 4], [raw.soldOutIds, 100]] as const) {
    if (!Array.isArray(value) || value.length > max || value.some(v => typeof v !== 'string' || !UUID.test(v)) || new Set(value).size !== value.length) return '甜點選擇格式不正確';
  }
  if (!record(raw.notice) || typeof raw.notice.title !== 'string' || raw.notice.title.length > 48 ||
    typeof raw.notice.body !== 'string' || raw.notice.body.length > 160 ||
    typeof raw.notice.target !== 'string' || !targets.has(raw.notice.target)) return '公告標題最多 48 字，內文最多 160 字';
  if (raw.slides.some(s => s.id === 'notice' && s.enabled) && !raw.notice.title.trim()) return '啟用公告時請輸入標題';
  return null;
}
export function publicQrUrl(target: TvQrTarget): string {
  const urls: Record<TvQrTarget, string> = {
    shop: 'https://shop.kiwimu.com/', gacha: 'https://gacha.kiwimu.com/store', mbti: 'https://kiwimu.com/',
    passport: 'https://passport.kiwimu.com/?screen=passport', exhibit: 'https://canopy.kiwimu.com/',
    menu: 'https://map.kiwimu.com/menu', line: 'https://line.me/R/ti/p/@kiwimu',
    rewards: 'https://passport.kiwimu.com/?screen=passport',
  };
  if (target === 'line') return urls[target];
  return urls[target] + (urls[target].includes('?') ? '&' : '?') + 'utm_source=store&utm_medium=qr&utm_campaign=always_on&utm_content=tv_' + target;
}
export function taipeiDate(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
}
export function taipeiWeekStart(now = new Date()): string {
  const day = new Date(taipeiDate(now) + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}
export function rewardGateAllows(serverAvailable: unknown, now = Date.now()): boolean {
  return serverAvailable === true && now >= REWARDS_EARLIEST;
}
