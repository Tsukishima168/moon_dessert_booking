// Standalone document so the TV never loads the shopping cart, checkout or admin shell.
export const dynamic = 'force-static';
const document = `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#142c21">
<title>月島・門市即時看板</title>
<link rel="stylesheet" href="/tv/player.css">
<script defer src="/tv/player.js"></script>
</head>
<body>
<main id="board" class="board" aria-label="月島門市即時看板">
  <div class="picture"><img id="visual" src="/tv/assets/seasonal.jpg" alt=""><span id="photo-caption" class="photo-caption"></span></div>
  <section class="information">
    <header class="masthead"><span class="brand">月 島 <span>MOON MOON</span></span><time id="clock"></time></header>
    <div class="content">
      <p id="eyebrow" class="eyebrow">月島甜點</p>
      <h1 id="title">今天想吃什麼？</h1>
      <p id="subtitle" class="subtitle">掃碼看看本季甜點</p>
      <div id="details" class="details"></div>
    </div>
    <div class="qr-area">
      <img id="qr" src="/tv/qr/menu.svg" alt="甜點菜單 QR Code">
      <div class="qr-copy"><span id="qr-label">掃碼看菜單</span><small id="qr-host">map.kiwimu.com</small></div>
    </div>
    <footer><span id="connection" class="connection">正在連線</span><span id="position"></span></footer>
  </section>
  <div class="progress"><span id="progress"></span></div>
  <div class="controls" aria-label="電視控制">
    <button id="previous" type="button" aria-label="上一張">‹</button>
    <button id="pause" type="button" aria-label="暫停播放">暫停</button>
    <button id="next" type="button" aria-label="下一張">›</button>
    <button id="fullscreen" type="button">全螢幕</button>
  </div>
</main>
</body></html>`;
export function GET() {
  return new Response(document, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https://res.cloudinary.com; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
