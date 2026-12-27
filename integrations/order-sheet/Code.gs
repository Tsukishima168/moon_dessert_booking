// MoonMoon Sheet -> Shop. Install in a standalone Apps Script project; existing bound script is untouched.
const MOONMOON_SYNC_SHEET_ID = '1YgUKW-cJJSnYgvYihAqcNI0c7V3JxREfGpR5_5vse68';
const MOONMOON_SYNC_URL = 'https://shop.kiwimu.com/api/integrations/order-sheet';
const MOONMOON_SYNC_LOG = 'Shop同步紀錄';
const MOONMOON_SYNC_MARKER = '月島 Shop 同步｜由程式更新';
const MOONMOON_SYNC_FROM = '2026-12-27';
const MOONMOON_SYNC_ISSUES = {
  ROW_ID_CONFLICT: 'UUID 或 ORD 重複／衝突，請核對訂單',
  ORDER_GROUP_CONFLICT: '同一 ORD 的日期或時段不一致，請統一品項列',
  AMBIGUOUS_ITEM_GROUP: '多筆相似訂單，請在附註填入對應 ORD',
  ORDER_DATA_MISMATCH: '品項、金額、日期或電話不同，請核對',
  REVIEW_STATUS_CHANGE: '取消、退款或倒退狀態，請由店主核對',
  PAYMENT_HISTORY_MISSING: '缺少確認付款紀錄，請核對已付款狀態',
  AMBIGUOUS_ORDER: '可能有重複網站單，請在附註填入正確 ORD',
  INVALID_SHEET_DATE: '訂單日期無法辨識',
  UNCONFIRMED_OFFLINE_ORDER: '站外單資料不足，請核對電話、狀態、日期及金額',
  POSSIBLE_WEBSITE_ORDER: '可能已在網站建單，請核對 ORD',
  CAPACITY_MANUAL_OVERRIDE: '此日有手動上限，請店主確認名額',
  CAPACITY_CONFLICT_RETRY: '名額同時被更新，下次同步重試',
  CAPACITY_NOT_CONFIGURED: '尚未設定每日接單上限',
  PICKUP_CAPACITY_CONFLICT: '改期日名額不足，請核對日期',
  ORDER_VERSION_CONFLICT: '網站單同時被更新，下次同步重試',
  ORDER_UPDATE_RETRY: '更新未完成，下次同步重試',
  NOTIFICATION_REVIEW: '訂單已同步，通知結果需核對',
  POINTS_REVIEW: '訂單已完成，會員給點紀錄需核對',
  LINK_CONFLICT: 'UUID 已對應其他網站單，請核對',
};

function moonmoonSyncIdentity() {
  const token = ScriptApp.getIdentityToken();
  if (!token) throw new Error('需要 openid 授權');
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(token.split('.')[1])).getDataAsString());
  console.log(JSON.stringify({ audience: claims.aud, subject: claims.sub }));
}

function moonmoonSyncPreview() { moonmoonSyncSnapshot_(true); }
function moonmoonSyncNow() { moonmoonSyncSnapshot_(false); }

function moonmoonSyncInstall() {
  // Idempotent: only this integration's triggers are replaced.
  const handlers = ['moonmoonSyncOnEdit', 'moonmoonSyncNow'];
  ScriptApp.getProjectTriggers().forEach(trigger => {
    if (handlers.includes(trigger.getHandlerFunction())) ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('moonmoonSyncOnEdit').forSpreadsheet(MOONMOON_SYNC_SHEET_ID).onEdit().create();
  ScriptApp.newTrigger('moonmoonSyncNow').timeBased().everyMinutes(5).create();
}

function moonmoonSyncOnEdit(event) {
  if (!event || !event.range || event.range.getSheet().getName() !== '訂單資料庫') return;
  if (event.range.getLastRow() < 2 || event.range.getColumn() > 19) return;
  moonmoonSyncNow();
}

function moonmoonSyncSnapshot_(dryRun) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return; // five-minute snapshot will catch the change
  let spreadsheet;
  let failureCode = '';
  try {
    spreadsheet = SpreadsheetApp.openById(MOONMOON_SYNC_SHEET_ID);
    const source = spreadsheet.getSheetByName('訂單資料庫');
    if (!source || source.getLastRow() < 2) throw new Error('訂單資料庫不存在或沒有資料');
    const values = source.getRange(1, 1, source.getLastRow(), 19).getDisplayValues();
    // Do not send customer names, staff, recipient addresses, or unrelated note text.
    const rows = values.map((row, index) => {
      if (!index) return row;
      const date = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(row[3].trim());
      const iso = date && [date[1], date[2].padStart(2, '0'), date[3].padStart(2, '0')].join('-');
      if (iso && iso < MOONMOON_SYNC_FROM) return Array(19).fill('');
      row[4] = ''; row[13] = ''; row[15] = ''; row[16] = ''; row[17] = '';
      row[14] = (String(row[14]).match(/\bORD-?[0-9A-F]{10,}\b/gi) || []).join(' ');
      return row;
    });
    const token = ScriptApp.getIdentityToken();
    if (!token) throw new Error('需要 openid 授權');
    const response = UrlFetchApp.fetch(MOONMOON_SYNC_URL, {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ sheetId: MOONMOON_SYNC_SHEET_ID, capturedAt: Date.now(), rows, dryRun }),
      muteHttpExceptions: true, followRedirects: false,
    });
    const data = JSON.parse(response.getContentText());
    if (!data.success) {
      failureCode = String(data.code || response.getResponseCode());
      throw new Error('Shop 同步未成功：' + failureCode);
    }
    const report = data.report;
    const details = [
      ['最近同步', new Date(), report.mode === 'live' ? '已啟用' : '預覽'],
      ['對應網站單', report.matched, '新增連結列', report.linkedRows],
      ['變更／預計變更', report.changed.length, '例外', report.issues.length],
      ['類型', '網站 ORD／日期', '訂單表列', '結果'],
      ...report.changed.map(item => ['網站單', item.orderId, item.rows.join(','), item.from + ' → ' + item.to + (item.pickupTime ? ' / ' + item.pickupTime : '') + (typeof item.pointsGranted === 'number' ? ' / 已給 ' + item.pointsGranted + ' 點' : '')]),
      ...report.capacity.map(item => ['站外名額', item.date, '', String(item.previous) + ' → ' + String(item.desired)]),
      ...report.issues.map(item => ['待核對', item.orderId || item.date || '', item.rows.join(','), MOONMOON_SYNC_ISSUES[item.code] || item.code]),
    ];
    moonmoonSyncWriteLog_(spreadsheet, details);
    console.log(JSON.stringify({ mode: report.mode, matched: report.matched, changes: report.changed.length, capacity: report.capacity.length, issues: report.issues.length }));
  } catch (error) {
    // An HTTP failure is retried by the time trigger. Do not log the payload or credential.
    if (spreadsheet) moonmoonSyncWriteLog_(spreadsheet, [['同步失敗，五分鐘後重試', new Date(), failureCode || '查看 Apps Script 執行紀錄']]);
    throw error;
  } finally { lock.releaseLock(); }
}

function moonmoonSyncWriteLog_(spreadsheet, details) {
  let sheet = spreadsheet.getSheetByName(MOONMOON_SYNC_LOG);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(MOONMOON_SYNC_LOG);
    sheet.getRange('A1').setValue(MOONMOON_SYNC_MARKER);
    sheet.setFrozenRows(1);
  }
  if (sheet.getRange('A1').getValue() !== MOONMOON_SYNC_MARKER) throw new Error('既有 Shop同步紀錄 分頁不是本同步程式建立');
  const oldRows = sheet.getLastRow();
  if (oldRows > 1) sheet.getRange(2, 1, oldRows - 1, 4).clearContent();
  const rows = details.map(row => [...row, '', '', '', ''].slice(0, 4));
  if (rows.length) sheet.getRange(2, 1, rows.length, 4).setValues(rows);
}
