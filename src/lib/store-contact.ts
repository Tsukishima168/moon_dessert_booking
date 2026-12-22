// 寄給客人的信共用的門市資訊；營業時間文字與 /location、/shipping 一致。
export const STORE_ADDRESS = '台南市安南區本原街一段97巷168號'
export const STORE_PHONE = '06-247-5468'
export const STORE_HOURS = '週一公休；週二至五 13:00–18:00；週六 11:00–19:00；週日 11:00–18:00'

/** 信件用的取貨地點區塊（固定文字，不含使用者輸入）。 */
export const pickupLocationHtml = `<div style="background:#fffdf8;border:1px solid #d8d7c4;border-radius:12px;padding:20px;margin:20px 0;color:#1f2f1f;">
      <h2 style="margin-top:0;font-size:16px;">取貨地點</h2>
      <p style="margin:0 0 4px;">月島甜點　<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(STORE_ADDRESS)}" style="color:#1f3527;">${STORE_ADDRESS}</a></p>
      <p style="margin:0 0 4px;">電話　<a href="tel:+88662475468" style="color:#1f3527;">${STORE_PHONE}</a></p>
      <p style="margin:0;font-size:14px;color:#5f6856;">${STORE_HOURS}</p>
    </div>`
