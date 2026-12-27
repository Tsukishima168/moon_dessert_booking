import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// 訂單對帳規則。全部是假資料：不連資料庫、不連 Google。
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
export function load(file, stubs = {}, env = {}) {
  const path = resolve(root, file);
  const module = { exports: {} };
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  vm.runInNewContext(outputText, {
    module, exports: module.exports, process: { env }, console: stubs.console ?? { error() {} }, Response, Request,
    require: name => {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      const target = name.startsWith('@/') ? name.slice(2) : resolve(dirname(path), name).slice(root.length + 1);
      return load(`${target}.ts`, stubs, env);
    },
  }, { filename: file });
  return module.exports;
}
const { reconcileOrders, parseSheetDate, SHEET_HEADERS } = load('src/lib/order-reconcile.ts');

const header = [...SHEET_HEADERS, '收件人姓名', '收件人電話', '宅配地址', 'uuid'];
const row = (o = {}) => { const r = { pay: '匯款', status: '已付款', source: 'LINE@', date: '2027/1/5', name: '王小姐', phone: '0911000111', item: 'D鹹蛋黃巴斯克', spec: '八吋', qty: '1', time: '自取-17:00', price: 'NT$1,300', note: '', ...o };
  return [r.pay, r.status, r.source, r.date, r.name, r.phone, r.item, r.spec, r.qty, '金色', '1', r.time, r.price, 'Kaite', r.note]; };
const web = (o = {}) => ({ order_id: 'ORD12172326218602', checkout_site: 'map', customer_name: '王小美', phone: '0911000111', pickup_time: '2027-01-05 17:00-18:00', status: 'paid', final_price: '1300', items: [{ name: '鹹蛋黃｜巴斯克乳酪', variant_name: '八吋', quantity: 1 }], ...o });
const run = (orders, rows) => reconcileOrders(orders, [header, ...rows], '2026-12-01', '2026-12-23');
const sizes = r => Object.fromEntries(['status', 'data', 'review', 'backendOnly', 'sheetOnly', 'matched'].filter(k => r[k].length).map(k => [k, r[k].length]));
const is = (r, expected, message) => assert.deepEqual(sizes(r), expected, message);

is(run([web()], [row()]), { matched: 1 }, '一致');
is(run([web({ status: 'pending' })], [row()]), { status: 1 }, '後台落後');
is(run([web({ status: 'ready' })], [row()]), { matched: 1 }, '可取貨算已付款之後');
is(run([web({ status: 'paid' })], [row({ status: '取貨並付款' })]), { status: 1 });
is(run([web({ status: 'cancelled' })], [row()]), { status: 1 }, '後台取消但訂單資料庫還在');
is(run([web({ status: 'cancelled' })], [row({ status: '取消' })]), { matched: 1 });

let r = run([web({ final_price: '999' })], [row()]);
is(r, { data: 1 }); assert.equal(r.data[0].notes.join(), '金額不同');
r = run([web()], [row({ item: 'D原味巴斯克' })]);
is(r, { data: 1 }, '同價不同口味也要抓到'); assert.equal(r.data[0].notes.join(), '品項不同');
is(run([web()], [row({ qty: '2' })]), { data: 1 });
is(run([web()], [row({ time: '自取-16:00' })]), { data: 1 });
is(run([web({ pickup_time: '2027-01-05 13:00' })], [row()]), { matched: 1 }, '地圖單獨 13:00 是系統預填');
is(run([web()], [row({ pay: '現金', price: 'NT$0' })]), { matched: 1 }, '現金 0 元＝已入 POS');
is(run([web()], [row({ price: '-' })]), { data: 1 });
is(run([web({ items: [{ name: '沒看過的蛋糕', variant_name: '八吋', quantity: 1 }] })], [row()]), { data: 1 });

// 多品項合成一張
const two = web({ final_price: '1420', items: [...web().items, { name: '經典烤布丁｜乾濕分離', variant_name: '單個', quantity: 1 }] });
const pudding = o => row({ item: '焦糖烤布丁', spec: '個', price: 'NT$120', ...o });
is(run([two], [row(), pudding()]), { matched: 1 });
is(run([two], [row(), pudding({ status: '未付款' })]), { review: 1 }, '同單狀態不一致交給人');

// 改過日期：電話＋金額對得上仍算同一張，並標出日期不同
r = run([web({ pickup_time: '2027-01-06 17:00-18:00' })], [row()]);
is(r, { data: 1 }); assert.equal(r.data[0].notes.join(), '取貨日不同');
// 不拿舊的取消單去對新單
is(run([web({ pickup_time: '2027-01-06 17:00-18:00', status: 'cancelled' })], [row()]), { sheetOnly: 1 });
// 同電話同日兩張：不猜
is(run([web(), web({ order_id: 'ORD12172326218603' })], [row()]), { review: 2 });
// 同電話同日兩張，但只有一張品項金額完全相符：採用那張，另一張列為只有後台有
is(run([web(), web({ order_id: 'ORD12172326218603', final_price: '999', status: 'pending' })], [row()]), { matched: 1, backendOnly: 1 });
// 重複送單、一張已取消：對還有效的那張
is(run([web(), web({ order_id: 'ORD12172326218603', status: 'cancelled' })], [row()]), { matched: 1 });

// 訂單編號優先於電話；編號不存在要提醒
is(run([web(), web({ order_id: 'ORD12172326218603' })], [row({ note: '原訂單編號：ORD12172326218603' })]), { matched: 1, backendOnly: 1 });
is(run([web({ order_id: 'ORD-DDE608D658352675' })], [row({ phone: '', note: 'ord-dde608d658352675' })]), { matched: 1 });
is(run([], [row({ note: 'ORD12131810535673' })]), { review: 1 });

// 只有一邊有
is(run([web()], []), { backendOnly: 1 });
is(run([web({ status: 'cancelled' })], []), {}, '已取消的不用列');
r = run([], [row(), row({ phone: ' ', name: '鄭小姐' }), row({ date: '2026/12/20', phone: '0922000222' })]);
is(r, { sheetOnly: 2 }, '過去的直接訂單不用列');
assert.ok(r.sheetOnly.some(e => e.notes[0].startsWith('電話不完整')));

// B 端不參與對單，另外計數；佔位電話 09 不能互相對到
r = run([web()], [row(), row({ source: 'PEN', phone: '09', name: '甲店', status: '取貨月結' }), row({ source: 'PEN', phone: '09', name: '乙店', status: '取貨月結' }), row({ phone: '0933000333' })]);
is(r, { matched: 1, sheetOnly: 1 });
assert.deepEqual({ ...r.days[0] }, { date: '2027-01-05', web: 1, direct: 1, b2b: 2 });

r = run([], [row({ date: '2027/2/30' })]);
assert.deepEqual([...r.badRows], [2]);
assert.equal(parseSheetDate('2026/12/5'), '2026-12-05');
assert.throws(() => reconcileOrders([], [['付款狀態', '金流']], '2026-12-01', '2026-12-23'), /SHEET_HEADER_CHANGED/);
assert.throws(() => reconcileOrders([], [], '2026-12-01', '2026-12-23'), /SHEET_HEADER_CHANGED/);

console.log('order reconcile: ok');
