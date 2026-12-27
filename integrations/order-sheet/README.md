# 訂單表 → Shop 同步

獨立 Apps Script 專案，保留原本訂單表及其自動化程式。人工編輯與每五分鐘定時同步共同涵蓋 UI、表單、API 寫入。只讀 A:S 訂單資料，移除不需要的姓名、地址、收件人和自由文字備註；唯一新增的工作表為「Shop同步紀錄」。

1. 貼上 `Code.gs` 和 manifest，執行 `moonmoonSyncIdentity` 授權。把執行紀錄中的 Google `audience`、`subject` 設為 Shop 環境變數 `ORDER_SHEET_SYNC_GOOGLE_AUDIENCE`、`ORDER_SHEET_SYNC_GOOGLE_SUB`。不要輸出 ID token。
2. 設 `ORDER_SHEET_SYNC_ID` 為正式表 ID，`ORDER_SHEET_SYNC_FROM` 為開始接受同步的取貨日（台灣日期），`ORDER_SHEET_SYNC_MODE=preview`。
3. 部署 migration、Shop 預覽版與正式版（預覽模式）。執行 `moonmoonSyncPreview()`；核對「Shop同步紀錄」中的網站單、站外名額及例外。`preview` 模式即使收到 live 請求也不寫入 Shop。
4. 用隔離資料走完整付款、取貨、發點、重送、站外名額、改期與拒絕歧義測試。確認正式預覽無錯配後，將 `ORDER_SHEET_SYNC_MODE=live` 重新部署。執行 `moonmoonSyncInstall()` 安裝兩個觸發器，另執行 `moonmoonSyncNow()` 並驗證兩邊狀態。

付款狀態可前進：未付款→已付款→取貨並付款。一次把未付款改成取貨並付款會先寫已付款，再寫已完成，以保留既有點數觸發規則。已付款且尚未取貨的取消須有明確 ORD 或既有 UUID 對應，店主將表內狀態設為取消即可同步取消網站單；退款金流需另外核對。已取貨退款、付款狀態倒退、恢復取消單、資料不符、重複 UUID、容量手工例外進「待核對」。附註可寫網站 ORD。可靠配對成功後記下列 UUID，日後改期可用它辨識同一張單。

下單容量用既有站外張數合約，保留手工特殊上限與店休日，B2B 暫不佔站外張數。站外同一電話、日期、時段的多品項視為一單，疑似另一網站單的同電話組先人工核對。

停用：把 `ORDER_SHEET_SYNC_MODE` 改回 `preview` 並部署，或移除 `moonmoonSyncOnEdit`、`moonmoonSyncNow` 兩個觸發器。原訂單表可照常使用。同步紀錄不含姓名、電話、地址或 token。
