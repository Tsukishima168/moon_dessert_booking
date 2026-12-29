import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, stubs = {}, globals = {}) {
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, { module, exports: module.exports, URL, Date, AbortSignal, Response,
    require: name => { assert.ok(name in stubs, name); return stubs[name]; }, ...globals });
  return module.exports;
}
const model = load('src/lib/tv-display.ts');
const settings = model.defaultTvSettings();
assert.equal(model.validateTvSettings(settings), null);
assert.ok(model.validateTvSettings({ ...settings, slides: [] }));
assert.ok(model.validateTvSettings({ ...settings, slides: settings.slides.map(s => ({ ...s, enabled: false })) }));
assert.ok(model.validateTvSettings({ ...settings, notice: { title: '公告', body: '', target: 'https://evil.invalid' } }));
assert.equal(model.normalizeTvSettings({ notice: { target: 'javascript:alert(1)' } }).notice.target, 'line');
assert.equal(model.rewardGateAllows(true, Date.parse('2027-02-28T15:59:59Z')), false);
assert.equal(model.rewardGateAllows(false, Date.parse('2027-02-28T16:00:00Z')), false);
assert.equal(model.rewardGateAllows(true, Date.parse('2027-02-28T16:00:00Z')), true);
assert.equal(model.taipeiWeekStart(new Date('2027-01-03T16:00:00Z')), '2027-01-04');
for (const target of model.TV_QR_TARGETS) {
  assert.equal(new URL(model.publicQrUrl(target)).protocol, 'https:');
  assert.ok(readFileSync('public/tv/qr/' + target + '.svg', 'utf8').includes('<svg'));
}
let row = null, available = true, catalogReads = 0;
const db = {
  rpc: async () => ({ data: available }),
  from(table) {
    if (table === 'business_settings') return { insert: async value => { row = value; return {}; } };
    if (table === 'reward_items') { catalogReads++; return { select: () => ({ eq: () => ({ order: async () => ({ data: [{ name: '測試', points_cost: 10 }] }) }) }) }; }
    throw Error(table);
  },
};
const service = load('src/services/tv-display.service.ts', {
  '@/lib/supabase-admin': { createAdminClient: () => db },
  '@/lib/supabase': { getMenuItems: async () => { throw Error('offline'); } },
  '@/src/repositories/settings.repository': { fetchSettingVersion: async () => row,
    replaceSettingVersion: async (key, config, version) => {
      if (row.updated_at !== version) return false;
      row = { setting_value: config, updated_at: 'updated' }; return true;
    } },
  '@/src/lib/tv-display': model,
}, { fetch: async () => { throw Error('offline'); } });
assert.equal((await service.readTvRewards(new Date('2027-02-28T15:59:59Z'))).length, 0);
assert.equal(catalogReads, 0);
available = false;
assert.equal((await service.readTvRewards(new Date('2027-03-01T00:00:00Z'))).length, 0);
available = true;
assert.equal((await service.readTvRewards(new Date('2027-03-01T00:00:00Z'))).length, 1);
assert.equal(await service.saveTvConfig(settings, null), true);
assert.equal(await service.saveTvConfig(settings, null), false);
assert.equal(await service.saveTvConfig(settings, row.updated_at), true);
const snapshot = await service.readTvSnapshot();
assert.equal(snapshot.menuAvailable, false);
assert.equal(snapshot.gacha.status, 'unavailable');
let authorized = false;
const route = load('app/api/admin/tv/route.ts', {
  'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  '@/app/api/admin/_utils/ensureAdmin': { ensureAdmin: async () => authorized },
  '@/src/services/tv-display.service': service, '@/src/lib/tv-display': model,
});
assert.equal((await route.GET()).status, 401);
assert.equal((await route.PUT(new Request('https://shop.kiwimu.com/api/admin/tv', { method: 'PUT' }))).status, 401);
authorized = true;
assert.equal((await route.PUT(new Request('https://shop.kiwimu.com/api/admin/tv', { method: 'PUT', body: JSON.stringify({ config: settings, version: null }) }))).status, 409);
assert.equal((await route.PUT(new Request('https://shop.kiwimu.com/api/admin/tv', { method: 'PUT', body: JSON.stringify({ config: settings, version: row.updated_at }) }))).status, 200);
console.log('TV settings, March reward gate, offline data, optimistic writes and admin routes passed');
