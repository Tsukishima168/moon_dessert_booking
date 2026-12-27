import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'

const root = resolve(dirname(new URL(import.meta.url).pathname), '..')
function load(file, stubs = {}, env = {}) {
  const path = resolve(root, file)
  const module = { exports: {} }
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  vm.runInNewContext(outputText, {
    module, exports: module.exports, process: { env }, console: { error() {} }, Response, Request, Buffer,
    require: name => {
      if (Object.hasOwn(stubs, name)) return stubs[name]
      const target = name.startsWith('@/') ? name.slice(2) : resolve(dirname(path), name).slice(root.length + 1)
      return load(`${target}.ts`, stubs, env)
    },
  }, { filename: file })
  return module.exports
}
const { planSheetSync, parseSnapshot, statusSteps, SYNC_HEADER } = load('src/lib/order-sheet-sync.ts')
const plain = value => JSON.parse(JSON.stringify(value))
const today = '2026-12-27'
const date = '2027/1/5'
const orderId = 'ORD-ABCDEF0123456789'
const web = (override = {}) => ({ order_id: orderId, checkout_site: 'shop', customer_name: 'test', phone: '0900000123', pickup_time: '2027-01-05 13:00-14:00', status: 'pending', final_price: 1300, total_price: 1300, items: [{name:'北海道經典巴斯克乳酪',variant_name:'六吋',quantity:1}], delivery_method: 'pickup', payment_date: null, updated_at: 'v1', ...override })
const row = (override = {}) => {
  const x = { payment: '匯款', status: '已付款', source: 'LINE@', date, phone: '0900000123', item: 'D原味巴斯克', spec: '六吋', quantity: '1', time: '自取-13:00', price: '1300', note: '', uuid: 'uuid-1', ...override }
  return [x.payment,x.status,x.source,x.date,'',x.phone,x.item,x.spec,x.quantity,'','',x.time,x.price,'',x.note,'','','',x.uuid]
}
const run = (orders, rows, links = []) => plain(planSheetSync(orders, [SYNC_HEADER, ...rows], links, today, today))

let plan = run([web()], [row()]); assert.equal(plan.orders.length, 1); assert.equal(plan.orders[0].targetStatus, 'paid'); assert.deepEqual(plan.orders[0].uuids, ['uuid-1']); assert.deepEqual(plan.offline, {})
plan = run([web()], [row({status:'取貨並付款'})]); assert.deepEqual(plain(statusSteps('pending', plan.orders[0].targetStatus)), ['paid','completed'])
assert.deepEqual(plain(statusSteps('paid','completed')), ['completed']); assert.deepEqual(plain(statusSteps('completed','completed')), [])
for (const [current, target] of [['completed','pending'],['cancelled','paid'],['completed','cancelled']]) assert.equal(statusSteps(current,target), null)
assert.deepEqual(plain(statusSteps('pending','cancelled')), ['cancelled']); assert.deepEqual(plain(statusSteps('ready','paid')), [])
plan = run([web()], [row({status:'取消'})]); assert.equal(plan.orders[0].targetStatus,'cancelled')
plan = run([web({status:'paid'})], [row({status:'取消'})]); assert.equal(plan.orders.length,0); assert.equal(plan.issues[0].code,'REVIEW_STATUS_CHANGE')
plan = run([web({status:'paid'})], [row({status:'取消',note:orderId})]); assert.equal(plan.orders[0].targetStatus,'cancelled')
plan = run([web({status:'ready'})], [row({status:'取貨並付款'})]); assert.equal(plan.issues[0].code,'PAYMENT_HISTORY_MISSING')
plan = run([web()], [row({price:'999'})]); assert.equal(plan.orders.length,0); assert.equal(plan.issues[0].code,'ORDER_DATA_MISMATCH')
plan = run([web()], [row({item:'D檸檬巴斯克'})]); assert.equal(plan.orders.length,0)
plan = run([web(),web({order_id:'ORD-1234567890ABCDEF'})],[row()]); assert.equal(plan.orders.length,0); assert.ok(plan.blockedDates.includes('2027-01-05'))
plan = run([web(),web({order_id:'ORD-1234567890ABCDEF'})],[row({note:orderId})]); assert.equal(plan.orders[0].orderId,orderId)
plan = run([web()],[row({note:orderId,phone:'0900000999'})]); assert.equal(plan.orders.length,0)
plan = run([web()],[row({date:'2027/1/6'})]); assert.equal(plan.orders.length,0); assert.ok(plan.blockedDates.includes('2027-01-06'))
plan = run([web()],[row({date:'2027/1/6'})],[{sheet_row_uuid:'uuid-1',order_id:orderId}]); assert.equal(plan.orders[0].pickupTime,'2027-01-06 13:00')
plan = run([web()],[row({note:'ORD-1234567890ABCDEF'})],[{sheet_row_uuid:'uuid-1',order_id:orderId}]); assert.equal(plan.issues[0].code,'ROW_ID_CONFLICT')
plan = run([web()],[row(),row()]); assert.equal(plan.orders.length,0); assert.ok(plan.issues.every(issue=>issue.code==='ROW_ID_CONFLICT'))
plan = run([web()],[row({note:orderId}),row({note:orderId,date:'2027/1/6',uuid:'uuid-2'})]); assert.equal(plan.orders.length,0)
plan = run([], [row({phone:'0900000001',uuid:'a'}),row({phone:'0900000001',uuid:'b',item:'焦糖烤布丁',price:'120'}),row({phone:'0900000002',uuid:'c'}),row({phone:'0900000003',uuid:'d',status:'取消'}),row({phone:'09',source:'PEN',uuid:'e',status:'取貨月結'})]); assert.deepEqual(plan.offline,{'2027-01-05':2})
plan = run([], [row({phone:'0900000001',uuid:'a',time:'宅配'}),row({phone:'09',uuid:'b'})]); assert.deepEqual(plan.offline,{}); assert.ok(plan.blockedDates.includes('2027-01-05'))
plan = run([web({pickup_time:'2027-01-06 13:00',final_price:1500})],[row()]); assert.deepEqual(plan.offline,{}); assert.equal(plan.issues[0].code,'POSSIBLE_WEBSITE_ORDER')
plan = run([web({pickup_time:'2026-12-01 13:00',status:'completed'})],[row()]); assert.deepEqual(plan.offline,{'2027-01-05':1})
plan = run([web({pickup_time:'2027-01-03 13:00',status:'completed'})],[row()]); assert.deepEqual(plan.offline,{'2027-01-05':1})
plan = run([web()],[row({phone:'+886900000123'})]); assert.equal(plan.orders.length,1)

const snapshot = { capturedAt: Date.now(), sheetId: 'sheet', rows:[SYNC_HEADER,row()], dryRun:false }
assert.equal(parseSnapshot(snapshot,'sheet').sheetId,'sheet')
for (const input of [{...snapshot,sheetId:'wrong'},{...snapshot,capturedAt:Date.now()-121000},{...snapshot,rows:[['bad'],row()]},{...snapshot,dryRun:'false'}]) {
  assert.throws(()=>parseSnapshot(input,'sheet'))
}

// Exercise the real service with a fake persistence boundary. Verify forward writes and retry.
const fakeOrder = web({ id:'fake-member-order',user_id:'fake-member',created_at:'2026-12-27T00:00:00+00:00' })
let updates = [], linkWrites = [], capacityWrites = [], runs = 0, reportLog
const links = []
let activeLease = false
let lastCapture = 0
let failNextComplete = false
const query = (table) => {
  let action, payload, stamp
  const builder = {
    select() { return builder }, in() { return builder }, gte() { return builder }, order() { return builder },
    eq() { return builder }, lt(_field,v) { stamp=v; return builder }, or() { return builder },
    update(value) { action='update'; payload=value; return builder },
    async range() { return {data:table==='orders'?[{...fakeOrder}]:links,error:null} },
    async insert(value) { links.push(...value); linkWrites.push(...value); return {error:null} },
    async maybeSingle() {
      if (table==='shop_pickup_points') return {data:{granted_points:13,granted_at:'2026-12-27T02:00:00Z',needs_review:false},error:null}
      assert.equal(table,'shop_order_sheet_sync_state'); assert.equal(action,'update')
      if (payload.lease_token) { if (activeLease || stamp <= lastCapture) return {data:null,error:null}; activeLease=true; lastCapture=stamp; runs++; return {data:{id:1},error:null} }
      activeLease=false; reportLog=payload.last_report; return {data:{id:1},error:null}
    },
    then(fulfill) { activeLease=false; reportLog=payload.last_report; return Promise.resolve({error:null}).then(fulfill) },
  }
  return builder
}
const realCapacity = {default_limit:5,special_dates:{},offline_orders:{}}
const service = load('src/services/order-sheet-sync.service.ts', {
  'node:crypto':{randomUUID:()=>`lease-${runs+1}`},
  '@/lib/supabase-admin':{createAdminClient:()=>({from:query,rpc:async(name,args)=>{assert.equal(name,'apply_shop_sheet_offline_capacity');capacityWrites.push(args.p_value);Object.assign(realCapacity,plain(args.p_value));return {data:true,error:null}}})},
  '@/src/repositories/order.repository':{findAdminOrderById:async()=>({...fakeOrder})},
  '@/src/repositories/settings.repository':{
    fetchBusinessSettings:async()=>({business_hours:{closed_days:[]}}), fetchSettingVersion:async()=>({setting_value:realCapacity,updated_at:'v'}),
  },
  './order-capacity-warning.service':{getCapacityWarning:async()=>null},
  './order-status-transition.service':{updateAdminOrderWithStatusEffects:async(_prev,payload)=>{
    if (payload.status==='completed' && failNextComplete) {failNextComplete=false;throw Error('transient')}
    updates.push(plain(payload));Object.assign(fakeOrder,payload,{updated_at:`v${updates.length+1}`});
    return {updatedOrder:{...fakeOrder},notificationResult:{channels:{discord:{state:'skipped'}}}}
  }},
})
const future = new Date(Date.now()+3*86400000).toISOString().slice(0,10)
fakeOrder.pickup_time = `${future} 13:00-14:00`
const sheet = { ...snapshot, capturedAt: Date.now(), rows: [SYNC_HEADER,row({date:future.replaceAll('-','/'),status:'取貨並付款'}),row({date:future.replaceAll('-','/'),phone:'0900000777',uuid:'offline'})] }
let report = await service.runOrderSheetSync(sheet,'2026-12-27',false); assert.equal(report.mode,'preview'); assert.equal(updates.length,0); assert.equal(linkWrites.length,0); assert.equal(capacityWrites.length,0)
failNextComplete=true
report=await service.runOrderSheetSync(sheet,'2026-12-27',true); assert.deepEqual(updates.map(x=>x.status),['paid']); assert.ok(updates[0].payment_date); assert.ok(report.issues.some(x=>x.code==='ORDER_UPDATE_RETRY')); assert.ok(!activeLease)
await assert.rejects(()=>service.runOrderSheetSync(sheet,'2026-12-27',true), /SNAPSHOT_BUSY_OR_STALE/)
report=await service.runOrderSheetSync({...sheet,capturedAt:sheet.capturedAt+1},'2026-12-27',true); assert.deepEqual(updates.map(x=>x.status),['paid','completed']); assert.equal(links.length,1); assert.equal(report.changed.length,1); assert.equal(reportLog.mode,'live')
assert.equal(report.changed[0].pointsGranted,13)
assert.equal(capacityWrites.length,1); assert.equal(capacityWrites[0].offline_orders[future],1)
await service.runOrderSheetSync({...sheet,capturedAt:sheet.capturedAt+2},'2026-12-27',true); assert.equal(updates.length,2); assert.equal(links.length,1)
assert.equal(capacityWrites.length,1)

// Test the authentication and dry-run route boundaries without making external requests.
const routeCalls=[]
const route = load('app/api/integrations/order-sheet/route.ts',{
  'next/server':{NextResponse:{json:(data,init)=>Response.json(data,init)}},
  'googleapis':{google:{auth:{OAuth2:class {async verifyIdToken({idToken,audience}){assert.equal(audience,'aud');if(idToken==='bad')throw Error();return {getPayload:()=>({sub:idToken==='other'?'wrong':'sub'})}}}}}},
  '@/src/services/order-sheet-sync.service':{SnapshotBusyError:class extends Error{},runOrderSheetSync:async(_snap,_cut,live)=>{routeCalls.push(live);return {mode:live?'live':'preview'}}},
},{ORDER_SHEET_SYNC_GOOGLE_AUDIENCE:'aud',ORDER_SHEET_SYNC_GOOGLE_SUB:'sub',ORDER_SHEET_SYNC_ID:'sheet',ORDER_SHEET_SYNC_FROM:'2026-12-27',ORDER_SHEET_SYNC_MODE:'preview'})
const request = (token,body=snapshot)=>new Request('https://shop.example/api/integrations/order-sheet',{method:'POST',headers:token?{Authorization:`Bearer ${token}`}:{},body:JSON.stringify(body)})
for(const token of [null,'bad','other']) assert.equal((await route.POST(request(token))).status,401)
assert.equal((await route.POST(request('good',{...snapshot,sheetId:'wrong'}))).status,400)
assert.equal((await route.POST(request('good'))).status,200);assert.deepEqual(routeCalls,[false])
console.log('Order sheet sync: exact & ambiguous matches, durable links, reschedule, status transitions, offline counts, dry run, auth, stale snapshot, partial retry and idempotency passed')
