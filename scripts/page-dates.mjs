/**
 * 建置前算出固定說明頁（品牌、常見問題、運送…）真正的更新日期，給 app/sitemap.ts 用。
 *
 * 每頁的內容都寫在自己的 page.tsx，所以比對檔案內容（不含樣式 class、import 與註解）：
 *   和線上 /page-dates.json 記的一樣 → 沿用那個日期；不一樣 → 今天。
 *   讀不到線上 → 和 lib/page-dates.json 記的比；還是不一樣就用今天。
 * 首頁、商品頁的內容來自資料庫，不知道哪天改的，所以不寫日期。
 *
 * 只在 Vercel 建置時改檔案。要更新 repo 內的基準：node scripts/page-dates.mjs --force
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const contentHash = (source) => createHash('sha256').update(source
  .replace(/^import .*$/gm, '')
  .replace(/className=(?:"[^"]*"|\{`[^`]*`\})/g, '')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\s+/g, '')).digest('hex').slice(0, 16);

export const taipeiToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(now);

export function pickDates(hashes, live, committed, today) {
  return Object.fromEntries(Object.entries(hashes).map(([page, hash]) => {
    const known = [live?.[page], committed[page]].filter((entry) => entry?.hash === hash).map((entry) => entry.date).sort().at(-1);
    return [page, { hash, date: known ?? today }];
  }));
}

async function main() {
  if (!process.env.VERCEL && !process.argv.includes('--force')) return;
  const committed = JSON.parse(await readFile('lib/page-dates.json', 'utf8'));
  const hashes = Object.fromEntries(await Promise.all(Object.keys(committed).map(async (page) => [page, contentHash(await readFile(`app${page}/page.tsx`, 'utf8'))])));
  const readLive = () => fetch('https://shop.kiwimu.com/page-dates.json', { signal: AbortSignal.timeout(8000) })
    .then((response) => (response.ok ? response.json() : null)).catch(() => null);
  const live = await readLive() ?? await readLive();
  const dates = `${JSON.stringify(pickDates(hashes, live, committed, taipeiToday()), null, 2)}\n`;
  await Promise.all(['lib/page-dates.json', 'public/page-dates.json'].map((file) => writeFile(file, dates)));
  console.log(`page-dates：${Object.entries(JSON.parse(dates)).map(([page, { date }]) => `${page} ${date}`).join('、')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
