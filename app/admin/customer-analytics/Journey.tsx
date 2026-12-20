import { useEffect, useState } from 'react'

const groups = [
  ['MBTI', { logins: '登入成功', restores: '恢復登入', quizzes: '完成測驗事件', attributed: '帶有類型的訂單' }],
  ['Map 會員', { mapLogins: '登入成功', mapRestores: '恢復登入', checkins: 'Map 打卡' }],
  ['店員工作台', { staffIn: '登入成功', staffFailed: '密碼錯誤', staffOut: '主動登出', lookup: '補發查詢' }],
  ['訂單來源', { shop: 'Shop 下單', map: 'Map 下單', cancelled: '系統內已取消' }],
  ['紀錄核對', { missing: '缺少下單事件', duplicates: '重複事件訂單' }],
  ['來店扭蛋', { draws: '抽獎次數', repeat: '回訪手機數', raffle: '發出摸彩券', redeemed: '核銷次數' }],
] as const

export function Journey({ range }: { range: string }) {
  const [counts, setCounts] = useState<Record<string, number> | null>()
  useEffect(() => {
    const controller = new AbortController()
    setCounts(undefined)
    fetch('/api/admin/journey?range=' + range, { signal: controller.signal, cache: 'no-store' })
      .then(async res => {
        if (!res.ok) throw new Error()
        const data = await res.json()
        if (!controller.signal.aborted) setCounts(data)
      }).catch(() => { if (!controller.signal.aborted) setCounts(null) })
    return () => controller.abort()
  }, [range])
  return <section className="mb-8 border border-moon-border p-5" aria-label="跨站活動概況">
    <h2 className="text-moon-accent mb-3">跨站活動概況</h2>
    {!counts ? <p role="status">{counts === null ? '跨站統計暫時無法讀取，其他報表仍可使用。' : '正在核對活動紀錄…'}</p> :
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {groups.map(([title, labels]) => <div key={title}><h3 className="mb-2">{title}</h3>
        <dl>{Object.entries(labels).map(([key, label]) =>
          <div key={key} className="flex justify-between text-sm py-1">
            <dt className="text-moon-muted">{label}</dt>
            <dd className="tabular-nums">{counts[key]?.toLocaleString('zh-TW') ?? '—'}</dd>
          </div>)}</dl></div>)}
    </div>}
    <p className="text-xs text-moon-muted mt-4">依台灣日曆日統計，各站分別計數。訂單含取消，以建立日計算。付款與完成狀態請看訂單試算表，這裡不統計。「缺少下單事件」只核對 2026/12/15 中午以後的訂單。回訪指期間內同一手機抽獎至少兩次，核銷按實際核銷日計。</p>
  </section>
}
