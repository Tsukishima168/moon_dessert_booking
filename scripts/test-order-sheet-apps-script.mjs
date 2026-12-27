import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../integrations/order-sheet/Code.gs',import.meta.url),'utf8')
const header = ['金流','付款狀態','來源','取貨日期','姓名','電話','品項','規格','數量','蠟燭','折扣','方式／時段','價格','聯絡窗口','附註','收件人姓名','收件人電話','宅配地址','uuid']
const row = ['匯款','已付款','LINE@','2027/1/5','CUSTOMER-NAME','0900000000','cake','六吋','1','','','自取-13:00','1300','STAFF-NAME','NOTE-PRIVATE ORD-ABCDEF0123456789','RECIPIENT','0900000001','PRIVATE-ADDRESS','uuid-1']
const oldRow = [...row]; oldRow[3]='2026/12/26'
const requests = [], log = [], triggers=[]
let marker, locked=false, responseCode='OK', fail=false, releaseCount=0
const logSheet = {
  getRange(position){return position==='A1'?{setValue:v=>marker=v,getValue:()=>marker}:{clearContent:()=>{},setValues:v=>log.push(v)}},
  setFrozenRows(){},getLastRow(){return 1},
}
const spreadsheet = {getSheetByName:name=>name==='訂單資料庫'?{getLastRow:()=>3,getRange:()=>({getDisplayValues:()=>[header,[...oldRow],[...row]]})}:marker?logSheet:null,insertSheet:()=>logSheet}
const createTrigger = handler=>{const x={handler};const b={forSpreadsheet:()=>b,onEdit:()=>b,timeBased:()=>b,everyMinutes:n=>{x.interval=n;return b},create:()=>triggers.push(x)};return b}
const ctx = vm.createContext({
  SpreadsheetApp:{openById:()=>spreadsheet},LockService:{getScriptLock:()=>({tryLock:()=>!locked,releaseLock:()=>releaseCount++})},
  ScriptApp:{getIdentityToken:()=> 'fake-id-token',getProjectTriggers:()=>triggers.map(t=>({...t,getHandlerFunction:()=>t.handler})),deleteTrigger:t=>{const i=triggers.findIndex(x=>x.handler===t.handler);triggers.splice(i,1)},newTrigger:createTrigger},
  UrlFetchApp:{fetch:(url,options)=>{requests.push({url,options});return {getResponseCode:()=>fail?503:200,getContentText:()=>JSON.stringify(fail?{success:false,code:responseCode}:{success:true,report:{mode:'preview',matched:1,linkedRows:0,changed:[],capacity:[],issues:[]}})}}},
  console:{log(){}},
})
vm.runInContext(source,ctx)
const call=name=>vm.runInContext(`${name}()`,ctx)
call('moonmoonSyncPreview')
const sent=JSON.parse(requests[0].options.payload)
assert.equal(sent.dryRun,true)
assert.equal(requests[0].options.headers.Authorization,'Bearer fake-id-token')
assert.ok(sent.rows[1].every(x=>!x));assert.equal(sent.rows[2][14],'ORD-ABCDEF0123456789');assert.equal(sent.rows[2][5],row[5]);assert.equal(sent.rows[2][18],row[18])
for(const v of ['CUSTOMER-NAME','STAFF-NAME','RECIPIENT','PRIVATE-ADDRESS','NOTE-PRIVATE']) assert.ok(!requests[0].options.payload.includes(v))
assert.equal(log[0][0][2],'預覽');assert.equal(releaseCount,1)
vm.runInContext("moonmoonSyncOnEdit({range:{getSheet:()=>({getName:()=> '其他分頁'})}})",ctx);assert.equal(requests.length,1)
vm.runInContext("moonmoonSyncOnEdit({range:{getSheet:()=>({getName:()=> '訂單資料庫'}),getLastRow:()=> 2,getColumn:()=>2}})",ctx);assert.equal(JSON.parse(requests[1].options.payload).dryRun,false)
locked=true;call('moonmoonSyncNow');assert.equal(requests.length,2);locked=false
call('moonmoonSyncInstall');call('moonmoonSyncInstall');assert.equal(triggers.length,2);assert.equal(triggers.find(t=>t.handler==='moonmoonSyncNow').interval,5)
fail=true;responseCode='SNAPSHOT_BUSY_OR_STALE';assert.throws(()=>call('moonmoonSyncNow'),/SNAPSHOT_BUSY_OR_STALE/);assert.ok(JSON.stringify(log.at(-1)).includes(responseCode));assert.equal(releaseCount,3)
console.log('Apps Script: correct sheet, preview, edit and timer, idempotent trigger install, privacy filtering, locks and failure log passed')
