# Current Project State

Updated: 2026-12-27

## Product

投球報告輸出器是供教練在本機建立投球動作分析報告的 Desktop application。核心結果是可持續編輯的長篇報告，包含文字、圖片、單影片與雙影片，並可輸出成可離線閱讀的 HTML folder 或 ZIP。正式輸出主檔名為 `<safe-report-name>.html`；目前 Tree Polo 對外名稱固定追加 `報告by小樹Polo`。

## Current implementation

- Electron shell 使用隔離 preload／IPC，專案與報告資料保存在專案邊界內。
- 文件編輯器支援多個 section、文字／圖片／單影片／雙影片區塊，以及 autosave、明確儲存、重新開啟與文字匯入。
- 單影片固定為一個播放器；雙影片是兩個各自擁有 side controls 的播放器，可選並排或堆疊。側邊獨立控制不互相傳播；另有 block-level shared controls 會刻意把播放、拖曳、逐幀、速度與循環映射到兩側。
- 單影片 block 與雙影片各 side 已支援純手動逐幀標註圖層：每圖層同一幀最多一點，點只保存 frame index 與影片實際畫面內的 normalized x/y；可有多圖層、名稱／顏色／開始幀／結束幀／個別顯示開關，並可切換點與相鄰標註點連線。標註模式支援滑鼠定位、左鍵或 Space 確認、左右鍵逐幀、Delete 刪除目前幀點、Ctrl/Cmd+Z 復原、Esc 結束；Space 在標註模式不觸發播放。
- 影片匯入時直接從 MP4／MOV 檔讀取真實影格率、總幀數與（影格長度不固定時）每一幀的時間；讀不到的格式（WebM、MKV、分段式 MP4）以 30 fps 估算，並在播放器狀態列明示。幀號與影片時間的換算只有 `src/frame-clock.js` 一份，產生器直接載入，輸出報告內嵌同一份原始碼。
- 編號、標註與畫面以瀏覽器回報「實際顯示的那一幀」為準；定位一律落在該幀時間的正中間，不落在兩幀交界。輸出報告用瀏覽器內建播放時，每次按暫停都會再定位一次，讓編號與兩側畫面一致（iOS 的瀏覽器內建播放除外，仍走原本流程）。
- 單一網頁檔是預設輸出，影片由 `src/export/direct-video.js` 直接解碼原檔播放；產生器的編輯播放器載入同一個檔案，只讀取影片檔中需要的部分。它接管 `<video>` 元素本身的介面（currentTime、play、playbackRate 等）並在上方畫布作畫，所以 `native-frame-player.js` 與標註不需分兩套；解碼失敗時交還瀏覽器。2026-12-27 以獨立測試頁在三星 Note20（直接開檔）與 iPhone（report-opener）確認可直接解碼、拖曳每秒約 55 張；整合進報告後尚待實機驗收。
- 2026-12-26 以前建立的專案把所有影片當成 30 fps 編號。`openProject` 第一次讀到真實影格率時會自動換算標註、區段、同步點與共同區段，並先在專案資料夾留下 `project-before-frame-upgrade-<時間>.json` 備份；換算只發生一次。
- 雙影片的共用時間軸以較高影格率的一側為一步，兩側按相同時間前進；影格率相同時等於每側各一幀。
- 標註後自動前進的 N 幀使用單一數字設定，保存在 project `exportSettings.annotationStepFrames`，關閉與重開產生器後仍由專案 persistence 保存。
- 標註顯示只有「截至目前幀的全部歷史」語意，沒有 trail-length；未來幀的已標點不會提前出現，超過圖層 endFrame 後整個圖層隱藏。同圖層依 frame 排序，把目前可見的相鄰標註點依序連線，不做插值。
- 產生器介面目前仍是既有樣式；這只描述 current implementation，不是固定的產品視覺契約。2026-09-01 已解除對特定色盤、漸層、陰影、圓角、材質、年代風格與教學入口顏色的硬性限制，後續可整體重設 visual direction；功能、responsive、keyboard/touch、accessibility 與狀態辨識契約仍維持。
- 輸出 `<safe-report-name>.html` 內嵌 CSS／JavaScript，媒體使用相對路徑，不依賴 CDN 或網路。含標註的輸出會額外加入唯讀 SVG overlay；讀者可在本次閱讀中切換點、線與個別圖層，但不會回寫 source project。
- 輸出報告有三種，由文件的 `report.kind` 決定：`first` 首次交付（深色、明體、黑色蓋子開場，不顯示次數）、`mid` 中期檢查（淺色、短版、大數字）、`monthly` 例行報告（深色、球場照片、段落清單）。三種設計於 2026-12-27 經使用者看過樣品逐一通過。編輯器標題下方有封面預覽（`src/cover-preview.js`，由同一個報告 renderer 畫出），並可填報告種類、選手姓名、第幾次、月份與交付日期；工具列也固定顯示報告種類；新增文件時依種類帶出不同的起始段落。
- 中期檢查與例行報告共用同一個選手的累計次數；產生器依其他文件建議下一個數字，教練可直接改。沒有報告種類的舊文件視為首次交付。
- 報告內文只重新排版教練寫的文字：行首 `1.` 變成編號清單、`-` 變成條列、連續三行以上「名稱：內容」變成欄位；沒有內容的段落不輸出。
- 報告版面（`report-design/videos.css`、`video-size.js`）：影片與相關文字成對，影片前的文字歸它，最後一支影片也包含其後的文字。電腦版文字在左、影片在右並停留在畫面上；手機版影片在上、縮小後停留，文字從下方捲過。影片有三種大小：閱讀、放大（只有手機）、全螢幕。全螢幕時兩支橫式影片在電腦上為上下排；手機依哪種排法影片較大決定直式或轉橫。iPhone 不提供網頁全螢幕，改由報告自己鋪滿並旋轉。2026-12-31 經使用者看過樣品通過（電腦全螢幕兩支橫式改為上下排是其最後意見）。
- Export pipeline 已收斂為單一 `src/export/exporter.js` orchestration owner；`tree-polo-package.js` 只負責檔名，`report-renderer.js`（頁面）、`report-blocks.js`（影片與圖片）、`report-text.js`（文字排版）、`report-design.js` 與 `report-design/`（樣式、照片、字型）、layout validator、ZIP 各自維持單一責任。舊 branded/refined/canonical exporter wrapper 與 `main-entry.js` monkey-patch 已退出 production tree。
- 匯出只攜帶報告區塊實際引用的媒體，保留來源檔案，標題字型、照片與 logo 內嵌在 HTML 內，並提供 folder／ZIP parity、路徑 containment、symlink 防護與原子化復原。

- `player/` 是獨立的 Windows 影片播放器「TREEPOLO Player」（`install-player.bat` 安裝到目前使用者並登記為可選的預設播放器）。它直接載入 `src/export/` 的報告播放器，不另存一份；`player-ui.js` 只加上播放器軟體需要的部分：開檔、聲音、5 秒跳轉、區段重播、N 幀步進、雙影片對齊、畫面調整、全螢幕與快捷鍵。每支影片（以內容辨認，與檔名無關）各自記住畫面調整、速度、區段、循環、音量、靜音、N 幀與上次位置，比較時以兩支的組合另記一筆並含對齊；存於播放器的 localStorage。左右鍵在這裡是 5 秒（依當下播放速度計），單幀改為 `,` `.`。產生器的逐幀標註不在其中。可開啟 Chromium 支援的格式（MP4、MOV、M4V、WebM、MKV）；Windows 上的安裝已在實機成功，預設登記尚待實機確認。 播放器按 F8 會量測目前影片在這台電腦上的解碼與拖曳表現，結果只複製到剪貼簿（`player/check.js`），不含檔名。

## Deliberate boundaries

- AI 判讀／寫作、登入、CRM、雲端同步、付款、學生互動、醫療診斷與 telemetry 不在目前範圍。
- 逐幀標註目前只做人工點位與視覺軌跡；不做自動物體追蹤、像素速度、真實世界速度、尺度／透視校正或鏡頭運動補償。若未來要加入，需另立需求。
- 舊式同步錨點、綁定模式與相對偏移工作流已退出產品契約；但目前產生器與輸出 runtime 仍保留雙影片共用時間軸、同步點映射與共同循環的有限相容行為，持久化保留 `sync`／`commonSegment`，而非舊 anchor/binding/offset 欄位。若要移除或重做這段行為，必須另立產品與互動決策。
- 真實媒體 codec／FFmpeg、完整 exported `file://` 播放、真人 responsive 與 AT-A～H 驗收仍需分開建立相稱 evidence，不以程式存在視為 VERIFIED。逐幀標註的真人操作、真實媒體 letterbox 座標與 exported `file://` overlay 也仍需相稱 evidence。

## Known limits

- 影格長度不固定、含 B-frame 且中途掉幀的影片，在產生器（Electron 37／Chromium 138）逐幀定位到掉幀處之後的第二幀時，畫面會停在前一幀；測試檔每 20 幀掉 1 幀，因此每 20 幀錯 1 幀。較新的 Chromium（159）與 WebKitGTK 開啟輸出報告沒有這個問題。
- 播放器尚未在本次修正後於真實 iPad 上驗收；自動測試只能以 iPad user agent、慢速定位與 WebKit 的回報方式模擬。

## Verification

- 2026-12-27 三種報告：完整測試 393 項通過、0 失敗、0 skip；另以 WebKitGTK 開啟三種實際輸出，並以 `report-opener` 開啟含標註與直式影片的輸出（Chromium）。仍未在真實 iPad 驗收。
- 2026-12-26 新增 `test/browser/`：用 Electron 實際操作產生器與輸出報告，讀取影片畫面內的幀碼，比對編號、畫面與標註。這組測試對修正前的播放器有 14／17 項失敗。Linux 需要 display（例如 `xvfb-run`）；無法執行時會標為 skip，此時播放器視為未測試。
- 2026-12-26 輸出報告另以 WebKitGTK 2.52 手動檢查單影片（30、29.97、240 fps 與不固定影格）、混合影格率雙影片與區段循環。
- 2026-08-31 逐幀標註新增 9 個專項 unit/contract/source tests；當時本地專項執行結果為 9 pass、0 fail。
- 2026-09-05～09-06 已完成 R7～R9 技術債清理與多輪人工 regression validation：R7 native report playback hotfix、R8 help/header/title ownership cleanup、R9 sole-exporter pipeline 均由使用者實際驗收通過；這些是局部真人 regression evidence，不等同完整 Scenario A～H `VERIFIED`。
- R9 最後一次使用者本機完整 `npm test` evidence 為 301 tests、298 pass、2 個已知 stale test failures、1 個 Electron exported `file://` runtime unavailable skip。R10.1 已將這兩個 stale assertions 對齊目前 production contract；R10 最終完整 suite 需由使用者再次執行後才可記錄新的 pass 數，不先捏造結果。
- 2026-09-06 export architecture 已收斂為 sole exporter；正式 folder、HTML、ZIP naming 與 `REPORT_OUTPUT_SPEC.md` 的 `報告by小樹Polo` 契約一致。
- 2026-09-01 已完成 visual direction governance 解綁：`UI_UX_SPEC.md` 保留功能／互動／responsive／accessibility 硬契約，`REPORT_OUTPUT_SPEC.md` 不再固定 Tree Polo 綠色主體、藍色教學入口或 XP／Windows 7 等特定美術語言；既有視覺只視為 current implementation，後續改版不需先滿足舊色彩風格。
- GitHub remote `treepolo/pitching-analysis-report-generator` 已存在；repository visibility 為 **Public**，這是使用者為了讓遠端協作／開發可進行而刻意採用的決策，不是設定異常。使用者並已由具本地狀態的 AI 檢查過 repository 無敏感資訊。
- 真實媒體、生成報告、壓縮檔、暫存與本機秘密位於 Git 忽略的本機邊界，不進版本庫。

## Source of truth

產品範圍與狀態以本文件為準；產品需求、架構、UI／流程、資料／媒體、輸出與驗收契約分別見 `PRODUCT_REQUIREMENTS.md`、`ARCHITECTURE.md`、`UI_UX_SPEC.md`、`USER_FLOWS.md`、`DATA_MODEL.md`、`DATA_AND_SYNC.md`、`MEDIA_PIPELINE.md`、`REPORT_OUTPUT_SPEC.md`、`ACCEPTANCE_TESTS.md`。`VERTICAL_SLICE_SCOPE.md` 僅保留作歷史 handoff note，不是目前 implementation-state authority。
