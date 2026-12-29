'use client';

import { useEffect, useState } from 'react';
import { TV_SLIDES, TV_QR_TARGETS, type TvSettings, type TvSnapshot, type TvSlideId, type TvQrTarget } from '@/src/lib/tv-display';

const names = Object.fromEntries(TV_SLIDES.map(slide => [slide.id, slide.name]));
const qrNames: Record<TvQrTarget, string> = {
  shop: '甜點商城', gacha: '每日扭蛋', mbti: '靈魂甜點測驗', passport: '月島護照',
  exhibit: '店內展覽', menu: '菜單', line: 'LINE 官方帳號', rewards: '會員兌換',
};
const panel = 'border border-moon-border bg-moon-black p-5 space-y-4';
const field = 'border border-moon-border bg-moon-black p-2 text-moon-text';
const button = 'border border-moon-border px-3 py-2 hover:border-moon-accent disabled:opacity-40';

export default function TvAdminPage() {
  const [snapshot, setSnapshot] = useState<TvSnapshot | null>(null);
  const [config, setConfig] = useState<TvSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function load() {
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await fetch('/api/admin/tv', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '讀取失敗');
      setSnapshot(data); setConfig(data.config);
    } catch (e) { setError(e instanceof Error ? e.message : '讀取失敗'); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);

  async function save() {
    if (!config || !snapshot) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await fetch('/api/admin/tv', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config, version: snapshot.version }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '儲存失敗');
      setConfig(data.config);
      setSnapshot(old => old && ({ ...old, config: data.config, version: data.version }));
      setMessage('已儲存，電視約 15 秒內自動更新。');
    } catch (e) { setError(e instanceof Error ? e.message : '儲存失敗'); }
    finally { setBusy(false); }
  }

  function updateSlide(id: TvSlideId, changes: Partial<TvSettings['slides'][number]>) {
    setConfig(old => old && ({ ...old, slides: old.slides.map(slide => slide.id === id ? { ...slide, ...changes } : slide) }));
  }
  function move(index: number, step: number) {
    setConfig(old => {
      if (!old || index + step < 0 || index + step >= old.slides.length) return old;
      const slides = [...old.slides];
      [slides[index], slides[index + step]] = [slides[index + step], slides[index]];
      return { ...old, slides };
    });
  }
  function toggleProduct(key: 'featuredIds' | 'soldOutIds', id: string) {
    setConfig(old => {
      if (!old) return old;
      const values = old[key];
      return { ...old, [key]: values.includes(id) ? values.filter(value => value !== id) : [...values, id] };
    });
  }
  return (
    <main className="mx-auto max-w-5xl p-4 md:p-8 space-y-6 text-moon-text">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div><h1 className="text-2xl font-bold">門市電視看板</h1><p className="text-moon-muted mt-1">控制 50 吋電視的內容、播放順序與門市售完標記。</p></div>
        <a href="/tv" target="_blank" rel="noopener noreferrer" className="bg-moon-accent text-moon-black px-4 py-3 font-bold">開啟電視播放頁 ↗</a>
      </header>
      {error && <p role="alert" className="border border-red-500 p-3 text-red-400">{error}</p>}
      {message && <p role="status" className="border border-moon-accent p-3 text-moon-accent">{message}</p>}
      {!config || !snapshot ? <button className={button} disabled={busy} onClick={load}>{busy ? '載入中…' : '重新讀取'}</button> : <>
        <section className={panel}>
          <h2 className="text-lg font-bold">播放控制</h2>
          <div className="flex flex-wrap gap-3 items-center">
            <label className="flex items-center gap-2"><input type="radio" name="mode" checked={config.mode === 'loop'} onChange={() => setConfig({ ...config, mode: 'loop' })} />自動循環</label>
            <label className="flex items-center gap-2"><input type="radio" name="mode" checked={config.mode === 'hold'} onChange={() => setConfig({ ...config, mode: 'hold' })} />固定畫面</label>
            <select aria-label="固定畫面" className={field} value={config.holdSlide} onChange={e => setConfig({ ...config, holdSlide: e.target.value as TvSlideId })}>
              {config.slides.map(slide => <option key={slide.id} value={slide.id}>{names[slide.id]}</option>)}
            </select>
          </div>
          <p className="text-sm text-moon-muted">固定畫面需已啟用且活動可用。若活動結束或尚未開放，電視會播放可用畫面。</p>
          <div className="space-y-2">
            {config.slides.map((slide, index) => <div key={slide.id} className="flex flex-wrap items-center gap-3 border-t border-moon-border pt-3">
              <label className="flex gap-2 items-center flex-1 min-w-44"><input type="checkbox" checked={slide.enabled} onChange={e => updateSlide(slide.id, { enabled: e.target.checked })} />{names[slide.id]}{slide.id === 'rewards' && !snapshot.rewards.length && <span className="text-xs text-moon-muted">三月開放前鎖定</span>}</label>
              <label className="text-sm">秒數 <input aria-label={names[slide.id] + '播放秒數'} className={field + ' w-20'} type="number" min={8} max={60} value={slide.duration} onChange={e => updateSlide(slide.id, { duration: Number(e.target.value) })} /></label>
              <button className={button} aria-label={names[slide.id] + '上移'} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
              <button className={button} aria-label={names[slide.id] + '下移'} disabled={index === config.slides.length - 1} onClick={() => move(index, 1)}>↓</button>
            </div>)}
          </div>
        </section>
        <section className={panel}>
          <h2 className="text-lg font-bold">甜點看板與現場售完</h2>
          <p className="text-sm text-moon-muted">最多選四款主打，未選時自動選取可預訂甜點。現場售完標記只影響電視，商城可預訂狀態仍依菜單管理。</p>
          {!snapshot.menuAvailable ? <p>暫時無法取得菜單，請重新讀取。</p> : snapshot.products.map(product => <div key={product.id} className="flex flex-wrap gap-4 items-center border-t border-moon-border py-3">
            <div className="flex-1 min-w-40"><div>{product.name}</div><div className="text-xs text-moon-muted">{product.available ? '商城可用' : '商城暫停供應'}{product.price ? ' · NT$' + product.price : ''}</div></div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={config.featuredIds.includes(product.id)} disabled={config.featuredIds.length >= 4 && !config.featuredIds.includes(product.id)} onChange={() => toggleProduct('featuredIds', product.id)} />主打</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={config.soldOutIds.includes(product.id)} onChange={() => toggleProduct('soldOutIds', product.id)} />現場售完</label>
          </div>)}
        </section>
        <section className={panel}>
          <h2 className="text-lg font-bold">門市公告</h2>
          <label className="block space-y-1"><span>標題</span><input className={field + ' w-full'} maxLength={48} value={config.notice.title} onChange={e => setConfig({ ...config, notice: { ...config.notice, title: e.target.value } })} /></label>
          <label className="block space-y-1"><span>內文</span><textarea className={field + ' w-full'} rows={3} maxLength={160} value={config.notice.body} onChange={e => setConfig({ ...config, notice: { ...config.notice, body: e.target.value } })} /></label>
          <label className="block space-y-1"><span>QR Code 連結</span><select className={field + ' w-full'} value={config.notice.target} onChange={e => setConfig({ ...config, notice: { ...config.notice, target: e.target.value as TvQrTarget } })}>{TV_QR_TARGETS.map(target => <option key={target} value={target} disabled={target === 'rewards' && !snapshot.rewards.length}>{qrNames[target]}</option>)}</select></label>
          <p className="text-sm text-moon-muted">公告須在播放清單啟用才會顯示。</p>
        </section>
        <section className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-moon-border bg-moon-black p-4">
          <button disabled={busy} onClick={save} className="bg-moon-accent text-moon-black px-5 py-3 font-bold disabled:opacity-50">{busy ? '處理中…' : '儲存並套用'}</button>
          <button disabled={busy} onClick={load} className={button}>重新讀取</button>
          <span className="text-sm text-moon-muted">{JSON.stringify(config) !== JSON.stringify(snapshot.config) ? '有尚未儲存的變更' : '目前為已儲存設定'}</span>
        </section>
      </>}
    </main>
  );
}
