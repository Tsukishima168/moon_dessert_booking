import { createAdminClient } from '@/lib/supabase-admin';
import { getMenuItems } from '@/lib/supabase';
import { fetchSettingVersion, replaceSettingVersion } from '@/src/repositories/settings.repository';
import {
  TV_SETTING_KEY, normalizeTvSettings, rewardGateAllows, taipeiDate, taipeiWeekStart,
  type TvSettings, type TvProduct, type TvGacha, type TvReward, type TvSnapshot,
} from '@/src/lib/tv-display';

const CLOSED_GACHA: TvGacha = { status: 'unavailable', endsOn: null, remaining: { crepe: null, basque: null, mystery: null } };
const GACHA_EVENT = 'tsuki-daily-2027';
export async function readTvConfig() {
  const row = await fetchSettingVersion(TV_SETTING_KEY);
  return { config: normalizeTvSettings(row?.setting_value), version: row?.updated_at ?? null, exists: !!row };
}
export async function saveTvConfig(config: TvSettings, version: string | null): Promise<boolean> {
  const current = await fetchSettingVersion(TV_SETTING_KEY);
  if (current) {
    if (current.updated_at !== version) return false;
    return replaceSettingVersion(TV_SETTING_KEY, config, version);
  }
  if (version !== null) return false;
  const { error } = await createAdminClient().from('business_settings').insert({
    setting_key: TV_SETTING_KEY, setting_value: config, updated_at: new Date().toISOString(),
  });
  if (error?.code === '23505') return false;
  if (error) throw error;
  return true;
}
function publicImage(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'res.cloudinary.com' ? url.toString() : '';
  } catch { return ''; }
}
export async function readTvProducts(now = new Date()): Promise<TvProduct[]> {
  const items = await getMenuItems();
  const { data, error } = await createAdminClient().from('menu_item_availability').select('menu_item_id,is_available');
  if (error) throw error;
  const unavailable = new Set((data || []).filter(row => row.is_available === false).map(row => row.menu_item_id));
  return items.filter(item => item.name).map(item => ({
    id: item.id, name: item.name.slice(0, 90), category: item.category,
    image: publicImage(item.image_url),
    price: Number.isFinite(item.price) && item.price > 0 ? item.price : null,
    available: item.is_available !== false && !unavailable.has(item.id) &&
      (!item.available_from || Date.parse(item.available_from) <= now.getTime()) &&
      (!item.available_until || Date.parse(item.available_until) >= now.getTime()),
  }));
}
export async function readTvGacha(now = new Date()): Promise<TvGacha> {
  // The public campaign endpoint determines opening hours and closures. Never call the staff code RPC.
  const res = await fetch('https://gacha.kiwimu.com/api/store/event', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!res.ok) return CLOSED_GACHA;
  const publicEvent = await res.json();
  const status = publicEvent.status as TvGacha['status'];
  if (publicEvent.ok !== true || !['upcoming','open','closed','ended','unavailable'].includes(status)) return CLOSED_GACHA;
  const endsOn = typeof publicEvent.ends_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(publicEvent.ends_on) ? publicEvent.ends_on : null;
  const result = { ...CLOSED_GACHA, status, endsOn };
  if (status !== 'open') return result;
  const db = createAdminClient();
  const { data: event, error } = await db.from('store_events').select('id,caps,starts_on,ends_on,is_active').eq('slug', GACHA_EVENT).maybeSingle();
  const today = taipeiDate(now);
  if (error || !event?.is_active || today < event.starts_on || today > event.ends_on || event.ends_on !== endsOn) return result;
  async function remaining(prize: 'crepe' | 'basque' | 'mystery', expected: 'day' | 'week') {
    const limit = event?.caps?.limits?.[prize];
    if (!limit || limit.per !== expected || !Number.isInteger(limit.max) || limit.max < 0 || limit.max > 1000) return null;
    const from = expected === 'week' ? taipeiWeekStart(now) : today;
    const { count, error: countError } = await db.from('store_plays').select('id', { count: 'exact', head: true })
      .eq('event_id', event!.id).eq('kind', 'draw').eq('prize_id', prize).gte('played_on', from).lte('played_on', today);
    return countError || count === null ? null : Math.max(0, limit.max - count);
  }
  const [crepe, basque, mystery] = await Promise.all([remaining('crepe', 'day'), remaining('basque', 'week'), remaining('mystery', 'week')]);
  return { ...result, remaining: { crepe, basque, mystery } };
}
export async function readTvRewards(now = new Date()): Promise<TvReward[]> {
  // The shared Passport gate, plus the explicit earliest launch date, both must permit public redemption.
  const db = createAdminClient();
  const { data: available, error } = await db.rpc('passport_rewards_available');
  if (error || !rewardGateAllows(available, now.getTime())) return [];
  const { data, error: itemsError } = await db.from('reward_items').select('name,points_cost').eq('is_active', true).order('sort_order');
  if (itemsError || !data) return [];
  return data.filter(r => typeof r.name === 'string' && Number.isInteger(r.points_cost) && r.points_cost > 0)
    .map(r => ({ name: r.name.slice(0, 80), points: r.points_cost }));
}
export async function readTvSnapshot(): Promise<TvSnapshot> {
  const now = new Date();
  const [config, products, gacha, rewards] = await Promise.allSettled([
    readTvConfig(), readTvProducts(now), readTvGacha(now), readTvRewards(now),
  ]);
  if (config.status === 'rejected') throw new Error('TV configuration unavailable');
  return {
    config: config.value.config, version: config.value.version, fetchedAt: now.toISOString(),
    products: products.status === 'fulfilled' ? products.value : [],
    menuAvailable: products.status === 'fulfilled',
    gacha: gacha.status === 'fulfilled' ? gacha.value : CLOSED_GACHA,
    rewards: rewards.status === 'fulfilled' ? rewards.value : [],
  };
}
