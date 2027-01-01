(function () {
  'use strict';
  var POLL = 15000;
  var fallback = {
    config: { slides: [
      { id: 'seasonal', enabled: true, duration: 15 }, { id: 'gacha', enabled: true, duration: 20 },
      { id: 'mbti', enabled: true, duration: 15 }, { id: 'passport', enabled: true, duration: 15 },
      { id: 'exhibit', enabled: true, duration: 20 }, { id: 'menu', enabled: true, duration: 15 },
      { id: 'rewards', enabled: true, duration: 20 }, { id: 'notice', enabled: false, duration: 15 }
    ], mode: 'loop', holdSlide: 'seasonal', featuredIds: [], soldOutIds: [], notice: { title: '', body: '', target: 'line' } },
    version: null, products: [], gacha: { status: 'unavailable', remaining: {} }, rewards: []
  };
  var targets = {
    shop: ['掃碼預訂甜點','shop.kiwimu.com'], gacha: ['掃碼參加扭蛋','gacha.kiwimu.com/store'],
    mbti: ['掃碼開始免費測驗','kiwimu.com'], passport: ['掃碼開啟月島護照','passport.kiwimu.com'],
    exhibit: ['掃碼欣賞完整展覽','canopy.kiwimu.com'], menu: ['掃碼看菜單、預訂','map.kiwimu.com/menu'],
    line: ['掃碼加入月島 LINE@','@kiwimu'], rewards: ['掃碼打開會員兌換券','passport.kiwimu.com']
  };
  var assets = '/tv/assets/';
  var data = fallback, deck = [], index = 0, version = null, localPause = false, online = false;
  var currentKey = '', lastRendered = '', timerStart = Date.now(), lastPoll = 0, fetching = false;
  var board = document.getElementById('board');
  var visual = document.getElementById('visual');
  var qr = document.getElementById('qr');
  var details = document.getElementById('details');
  var progress = document.getElementById('progress');
  var connection = document.getElementById('connection');
  var controls = document.querySelector('.controls');
  var pauseButton = document.getElementById('pause');
  var imageFallback = assets + 'seasonal.jpg';
  var controlsTimer = null;
  function text(id, value) { document.getElementById(id).textContent = value || ''; }
  function frame(id, title, subtitle, image, target, rows, caption) {
    return { key:id, base:id, title:title, subtitle:subtitle, image:assets+image+'.jpg', target:target, rows:rows||[], caption:caption||'' };
  }
  function labelStatus(value, unit) {
    return typeof value === 'number' ? (value === 0 ? '已達上限' : '剩 ' + value + unit) : '請洽店員';
  }
  function parsePrice(value) {
    return typeof value === 'number' && value > 0 ? 'NT$' + String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' 起' : '';
  }
  function buildDeck(snapshot) {
    var config = snapshot.config || fallback.config;
    var products = Array.isArray(snapshot.products) ? snapshot.products : [];
    var selected = (config.featuredIds || []).map(function(id) {
      return products.find(function(p){return p.id===id&&p.available;});
    }).filter(Boolean);
    if (!selected.length) selected = products.filter(function(p) {
      return p.available && p.image && p.category !== 'drinks';
    }).sort(function(a,b){return Number(b.name.indexOf('草莓')>=0)-Number(a.name.indexOf('草莓')>=0);}).slice(0,2);
    var soldOut = config.soldOutIds || [];
    var output = [];
    (config.slides || fallback.config.slides).forEach(function(slide){
      if (!slide.enabled) return;
      var frames = [], f, gacha = snapshot.gacha || fallback.gacha;
      switch(slide.id) {
        case 'seasonal':
          selected.forEach(function(p) {
            var sold = soldOut.indexOf(p.id)>=0;
            var price = parsePrice(p.price);
            f=frame('seasonal',''+p.name,sold?'今日現場已售完':'預訂自取・本季甜點','seasonal','shop',
              [{label:'預訂資訊',value:sold?'請看其他甜點':price||'依商城顯示'},{note:'實際規格、可預訂日期及門市供應以商城為準。'}]);
            f.key='seasonal:'+p.id; f.image=p.image||assets+'seasonal.jpg';frames.push(f);
          });
          if(!frames.length) frames.push(frame('seasonal','今天想吃什麼？','慢慢挑選喜歡的甜點','seasonal','shop',[{note:'掃碼查看最新品項及門市預訂時段。'}]));
          break;
        case 'gacha':
          if (gacha.status==='open'||gacha.status==='closed'||gacha.status==='upcoming') {
            var open=gacha.status==='open', left=gacha.remaining||{};
            var rows=open?[{label:'今日低糖千層',value:labelStatus(left.crepe,' 片')},{label:'本週巴斯克',value:labelStatus(left.basque,' 個')},{label:'本週神秘隱藏獎',value:labelStatus(left.mystery,' 個')},{note:'LINE@ 好友驗證後，下一營業日回訪可加碼一次；獎品與名額依活動頁。'}]:[{note:'每日基本一抽。LINE@ 好友驗證後，下一營業日回訪可加碼一次。'}];
            frames.push(frame('gacha','月島每日一抽',open?'今天有消費或自取？跟店員說「我要扭蛋」':gacha.status==='upcoming'?'活動即將開始':'目前非抽獎時間','gacha','gacha',rows));
          }
          break;
        case 'mbti': frames.push(frame('mbti','你的靈魂甜點是什麼？','40 題人格測驗・找到屬於你的甜點','mbti','mbti',[{label:'首次登入保存 V1',value:'得 5 點會員點數'}]));break;
        case 'passport':
          frames.push(frame('passport','讓每次來訪累積點數',snapshot.rewards&&snapshot.rewards.length?'會員點數與兌換券都在月島護照':'先累點，三月正式開放兌換','passport','passport',
            [{label:'首次保存 MBTI V1',value:'5 點'},{label:'連續簽到第 3／7 天',value:'1 點／2 點'},{label:'已付款自取完成',value:'實付每滿 NT$100 得 1 點'}]));break;
        case 'exhibit':frames.push(frame('exhibit','島嶼之上','等甜點的時間，一起看見台灣森林','exhibit','exhibit',[]));break;
        case 'menu':frames.push(frame('menu','想把甜點帶回家？','整顆蛋糕、千層與本季甜點','menu','menu',[{note:'掃碼查看菜單，選擇口味與日期，再依畫面完成預訂。'}]));break;
        case 'rewards':
          // Never render a reward frame without a fresh affirmative server payload.
          if(Array.isArray(snapshot.rewards)&&snapshot.rewards.length) {
            frames.push(frame('rewards','用會員點數換甜點','結帳時從我的兌換券出示 QR Code','passport','rewards',
              snapshot.rewards.slice(0,5).map(function(r){return {label:r.name,value:r.points+' 點'};}).concat([{note:'每月最多 2 次；30 天券；當次消費一張，不併用優惠。'}])));
          }
          break;
        case 'notice':
          var n=config.notice||{};
          if(n.title&&targets[n.target]&&(n.target!=='rewards'||(snapshot.rewards&&snapshot.rewards.length))) frames.push(frame('notice',n.title,n.body||'','notice',n.target,[]));
          break;
      }
      frames.forEach(function(item){item.duration=Math.max(8,Math.min(60,Number(slide.duration)||15));output.push(item);});
    });
    if(!output.length) output.push(Object.assign(frame('menu','來月島吃甜點','掃碼看看最新菜單','menu','menu',[]),{duration:15}));
    return output;
  }
  function displayFrame(resetTime) {
    var f=deck[index];if(!f)return;
    if(resetTime||currentKey!==f.key){timerStart=Date.now();progress.style.width='0%';}
    currentKey=f.key;
    imageFallback=assets+(f.base==='seasonal'?'seasonal':f.base==='rewards'?'passport':f.base)+'.jpg';
    var signature=JSON.stringify(f);
    if(signature!==lastRendered){
      lastRendered=signature;
      text('eyebrow',({seasonal:'月島甜點・本季選品',gacha:'來店扭蛋',mbti:'KIWIMU MBTI',passport:'PASSPORT 月島護照',exhibit:'月島店內展覽',menu:'甜點預訂',rewards:'PASSPORT 會員福利',notice:'月島公告'})[f.base]);
      text('title',f.title);text('subtitle',f.subtitle);text('photo-caption',f.caption);
      if(visual.getAttribute('src')!==f.image) visual.src=f.image;
      details.textContent='';
      f.rows.forEach(function(row) {
        var el=document.createElement('div');el.className='detail'+(row.note?' notice':'');
        if(row.note){el.textContent=row.note;}else{
          var left=document.createElement('span');left.textContent=row.label;
          var right=document.createElement('strong');right.textContent=row.value;
          el.appendChild(left);el.appendChild(right);
        }
        details.appendChild(el);
      });
      var target=targets[f.target]||targets.menu;
      qr.src='/tv/qr/'+(targets[f.target]?f.target:'menu')+'.svg';qr.alt=target[0]+' QR Code';
      text('qr-label',target[0]);text('qr-host',target[1]);
      board.className='board'+(f.title.length>27?' very-compact':f.title.length>15?' compact':'')+(f.base==='notice'?' announcement':'');
    }
    text('position',(index+1)+' / '+deck.length);
    updateStatus();
  }
  visual.addEventListener('error',function(){if(visual.getAttribute('src')!==imageFallback)visual.src=imageFallback;});
  function isHeld(){return data.config.mode==='hold'&&deck.some(function(f){return f.base===data.config.holdSlide;});}
  function updateStatus(){
    connection.className='connection'+(online?'':' offline');
    connection.textContent=online?'看板即時更新'+(isHeld()?'・後台固定畫面':''): '連線中・顯示基本資訊';
    pauseButton.textContent=localPause?'繼續':'暫停';
    pauseButton.setAttribute('aria-label',localPause?'繼續播放':'暫停播放');
  }
  function refreshDeck(snapshot,revisionChanged){
    var oldKey=currentKey;data=snapshot;deck=buildDeck(data);
    var hold= isHeld()?deck.findIndex(function(f){return f.base===data.config.holdSlide;}):-1;
    var keep=deck.findIndex(function(f){return f.key===oldKey;});
    index=hold>=0?hold:(revisionChanged||keep<0?0:keep);
    if(revisionChanged)localPause=false;
    displayFrame(revisionChanged||currentKey!==deck[index].key);
  }
  function offline(){
    online=false;
    // Drop all live availability and reward states immediately on a failed refresh.
    refreshDeck({config:data.config||fallback.config,version:data.version,products:[],gacha:fallback.gacha,rewards:[]},false);
  }
  function poll(){
    if(fetching)return;fetching=true;lastPoll=Date.now();
    var xhr=new XMLHttpRequest();xhr.open('GET','/api/tv',true);xhr.timeout=10000;
    xhr.onload=function(){
      fetching=false;
      try{
        if(xhr.status!==200)throw Error('unavailable');
        var result=JSON.parse(xhr.responseText);
        if(!result.config||!Array.isArray(result.config.slides))throw Error('invalid');
        var changed=result.version!==version;version=result.version;online=true;
        refreshDeck(result,changed);
      }catch(e){offline();}
    };
    xhr.onerror=xhr.ontimeout=function(){fetching=false;offline();};
    xhr.send();
  }
  function advance(direction){if(!deck.length)return;if(isHeld())return;index=(index+direction+deck.length)%deck.length;displayFrame(true);}
  function togglePause(){if(isHeld())return;localPause=!localPause;timerStart=Date.now();updateStatus();}
  function showControls(){controls.classList.add('visible');clearTimeout(controlsTimer);controlsTimer=setTimeout(function(){controls.classList.remove('visible');},4500);}
  function fullscreen(){
    var button=document.getElementById('fullscreen'), root=document.documentElement;
    if(document.fullscreenElement&&document.exitFullscreen){document.exitFullscreen();return;}
    var request=root.requestFullscreen||root.webkitRequestFullscreen||root.mozRequestFullScreen;
    if(request)try{var result=request.call(root);if(result&&result.catch)result.catch(function(){button.textContent='請用電視全螢幕設定';});}catch(e){button.textContent='請用電視全螢幕設定';}
    else button.textContent='請用電視全螢幕設定';
  }
  document.getElementById('previous').addEventListener('click',function(){advance(-1);showControls();});
  document.getElementById('next').addEventListener('click',function(){advance(1);showControls();});
  pauseButton.addEventListener('click',function(){togglePause();showControls();});
  document.getElementById('fullscreen').addEventListener('click',fullscreen);
  document.addEventListener('mousemove',showControls);
  document.addEventListener('keydown',function(e){
    showControls();
    if(e.key==='ArrowRight'){e.preventDefault();advance(1);}
    if(e.key==='ArrowLeft'){e.preventDefault();advance(-1);}
    if(e.key===' '&&e.target.tagName!=='BUTTON'){e.preventDefault();togglePause();}
    if(e.key==='f'||e.key==='F')fullscreen();
  });
  function updateClock(){
    var d=new Date(Date.now()+8*3600000);
    text('clock',String(d.getUTCMonth()+1)+'/'+d.getUTCDate()+'  '+('0'+d.getUTCHours()).slice(-2)+':'+('0'+d.getUTCMinutes()).slice(-2));
  }
  refreshDeck(fallback,true);updateClock();poll();showControls();
  setInterval(function(){
    var duration=(deck[index]&&deck[index].duration||15)*1000;
    if(!localPause&&!isHeld()){
      var elapsed=Date.now()-timerStart;progress.style.width=Math.min(100,elapsed/duration*100)+'%';
      if(elapsed>=duration)advance(1);
    }else progress.style.width='0%';
    if(Date.now()-lastPoll>=POLL)poll();
  },250);
  setInterval(updateClock,1000);
}());
