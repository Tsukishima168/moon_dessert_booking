import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contentHash, pickDates, taipeiToday } from './page-dates.mjs';

assert.equal(contentHash('<p className="a">甲</p>'), contentHash('<p  className="b">甲</p>'), '只改樣式不算更新');
assert.notEqual(contentHash('<p>甲</p>'), contentHash('<p>乙</p>'));

const committed = { '/a': { hash: '1', date: '2026-01-01' }, '/b': { hash: '1', date: '2026-01-01' } };
const pick = (hashes, live) => Object.values(pickDates(hashes, live, committed, '2026-03-03')).map(({ date }) => date);
assert.deepEqual(pick({ '/a': '1', '/b': '2' }, null), ['2026-01-01', '2026-03-03']);
assert.deepEqual(pick({ '/a': '1', '/b': '2' }, { '/a': { hash: '1', date: '2026-02-02' }, '/b': { hash: '2', date: '2026-02-02' } }), ['2026-02-02', '2026-02-02']);

assert.equal(taipeiToday(new Date('2026-12-24T16:30:00Z')), '2026-12-25', '台灣時間 00:30 應為隔日');
assert.equal(taipeiToday(new Date('2026-12-24T15:59:59Z')), '2026-12-24', '台灣時間 23:59 應為當日');

const pages = JSON.parse(readFileSync(new URL('../lib/page-dates.json', import.meta.url), 'utf8'));
const sitemap = readFileSync(new URL('../app/sitemap.ts', import.meta.url), 'utf8');
for (const page of Object.keys(pages)) assert.ok(sitemap.includes(`pageDates['${page}'].date`), `sitemap 沒用到 ${page} 的日期`);
console.log('page dates ok');
