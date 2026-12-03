/**
 * Quire Office 可擴充模板註冊表 (Schema v1)
 *
 * 擴充設計原則：
 * 1. 每套模板皆為純宣告式 JSON 物件，零外部網路與圖片依賴。
 * 2. 新增內建或市場模板只需於 CATALOG_TEMPLATES 陣列追加一個物件，
 *    或於執行期呼叫 registerTemplate(tpl) / 透過模板市場匯入 .json 存入 IndexedDB。
 * 3. 三大編輯器（Docs / Sheets / Slides）的「設計」頁籤皆透過
 *    getActiveDesignTemplates(app, installedList) 自動合併內建與 IndexedDB 已下載模板。
 */

export const TEMPLATE_SCHEMA_VERSION = 1;

export const APP_META = {
  docs: { label: 'Docs 文件', short: 'Docs', ext: '.docx', page: './word.html', color: '#185abd', soft: '#ebf3fc' },
  sheets: { label: 'Sheets 試算表', short: 'Sheets', ext: '.xlsx', page: './sheet.html', color: '#107c41', soft: '#e6f4ea' },
  slides: { label: 'Slides 簡報', short: 'Slides', ext: '.pptx', page: './slides.html', color: '#c43e1c', soft: '#fdf0ec' },
};

/**
 * 內建預設 + 模板市場目錄（每套件 3 套內建預設 + 3 套市場可下載擴充，共 18 套）
 */
export const CATALOG_TEMPLATES = [
  // ===================== DOCS 文件（內建 3 套） =====================
  {
    schemaVersion: 1,
    id: 'docs-business-proposal',
    app: 'docs',
    name: '商務企劃書',
    category: '商務辦公',
    description: '涵蓋專案背景、執行策略、時程里程碑與預算規劃的完整提案架構。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['企劃', '提案', '商務'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#185abd', secondary: '#ebf3fc', text: '#1f2937', layout: 'doc-formal' },
    payload: {
      fileName: '商務企劃書.docx',
      markdown: [
        '# 2026 年度專案商務企劃書',
        '提案單位：產品策略部 ｜ 日期：2026-12-03 ｜ 版本：v1.0',
        '## 一、專案背景與目標',
        '本企劃旨在透過本機離線優先架構，提升團隊日常文件、試算表與簡報協作效率，確保核心資料全程掌握於本地端，兼顧資安合規與流暢操作體驗。',
        '## 二、核心執行策略',
        '- 建立一致化現代介面與快捷操作流程，降低跨工具切換成本。',
        '- 導入模組化模板庫與本機 IndexedDB 快取，一鍵建立標準化表單與報告。',
        '- 針對行動與桌面雙端最佳化，確保會議簡報與即時修訂皆能順暢進行。',
        '## 三、預計時程與里程碑',
        '1. 第一階段（第 1–2 週）：需求盤點與標準範本建置。',
        '2. 第二階段（第 3–4 週）：內部試點導入與回饋優化。',
        '3. 第三階段（第 5 週起）：全團隊正式上線與季度檢討。',
        '## 四、預期效益與風險控管',
        '預期可縮短 40% 以上的文件排版與報表製作工時，並透過標準化格式減少跨部門溝通落差。',
      ].join('\n\n'),
    },
  },
  {
    schemaVersion: 1,
    id: 'docs-meeting-minutes',
    app: 'docs',
    name: '會議紀錄標準版',
    category: '會議協作',
    description: '條理分明的會議基本資訊、討論摘要、決議事項與負責人追蹤清單。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['會議', '紀錄', '待辦'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#0f766e', secondary: '#e6f7f5', text: '#1f2937', layout: 'doc-agenda' },
    payload: {
      fileName: '會議紀錄.docx',
      markdown: [
        '# 產品週會會議紀錄',
        '時間：2026 年 12 月 3 日 10:00–11:00 ｜ 地點：A3 會議室 ｜ 紀錄：陳小明',
        '出席人員：王主管、林工程師、張設計師、陳小明',
        '## 一、議程與討論重點',
        '- 確認本季度版本釋出範圍與測試驗收標準。',
        '- 檢視各套件模板庫擴充規格，決議統一以 JSON Schema 管理並儲存於 IndexedDB。',
        '- 討論行動版檢視與編輯手勢體驗改善項目。',
        '## 二、核心決議事項',
        '1. 模板市場置於左側側邊欄最下方，方便使用者隨時下載擴充。',
        '2. 提供一鍵清空本機儲存資料功能，清楚呈現已儲存檔案與模板佔用空間。',
        '## 三、待辦事項（Action Items）',
        '- [張設計師] 12/05 前完成新增模板預覽縮圖配色規範。',
        '- [林工程師] 12/08 前完成 IndexedDB v3 升級與自動化回歸測試。',
      ].join('\n\n'),
    },
  },
  {
    schemaVersion: 1,
    id: 'docs-modern-resume',
    app: 'docs',
    name: '現代個人履歷',
    category: '個人求職',
    description: '簡潔專業的個人簡介、工作經歷、核心技能與專案成果版型。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['履歷', '求職', '個人'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#4338ca', secondary: '#eef2ff', text: '#1e1b4b', layout: 'doc-resume' },
    payload: {
      fileName: '現代個人履歷.docx',
      markdown: [
        '# 林語晴 — 資深前端與互動設計工程師',
        '聯絡信箱：yuching.lin@example.com ｜ 所在城市：新北市 ｜ GitHub：github.com/example',
        '## 個人簡介',
        '具備 6 年以上大型 Web 應用與桌面級生產力工具開發經驗，擅長高效能渲染、離線優先儲存架構與設計系統建置。',
        '## 工作經歷',
        '### 資深前端工程師 ｜ 啟元科技股份有限公司（2023 – 至今）',
        '- 主導 Web Office 編輯器外殼重構，將行動端與桌面端操作流暢度提升 50%。',
        '- 設計可擴充模板引擎與 IndexedDB 本地資料管理層，支援零伺服器離線運作。',
        '### 前端工程師 ｜ 雲端互動工作室（2020 – 2023）',
        '- 負責企業儀表板與報表匯出模組開發，建立完整自動化測試流程。',
        '## 核心技能',
        '- 程式語言：TypeScript / JavaScript (ES2023) / Rust (WebAssembly) / HTML5 & CSS3',
        '- 專長領域：IndexedDB 離線架構、Canvas/SVG 繪製、無障礙與響應式介面設計',
      ].join('\n\n'),
    },
  },

  // ===================== DOCS 文件（市場可下載 3 套） =====================
  {
    schemaVersion: 1,
    id: 'docs-tech-rfc',
    app: 'docs',
    name: '技術規格設計書 (RFC)',
    category: '工程研發',
    description: '軟體架構評審專用，含背景動機、系統架構、資料結構與風險備案。',
    author: 'Quire Community',
    version: '1.1.0',
    tags: ['RFC', '技術文件', '架構'],
    builtIn: false,
    preview: { bg: '#ffffff', accent: '#0369a1', secondary: '#e0f2fe', text: '#0f172a', layout: 'doc-tech' },
    payload: {
      fileName: '技術規格設計書_RFC.docx',
      markdown: [
        '# RFC-042：本機離線模板市場與 IndexedDB 統一儲存架構',
        '狀態：草案審查中 ｜ 作者：系統架構組 ｜ 更新日期：2026-12-03',
        '## 1. 動機與目標',
        '現有編輯器缺乏統一的模板擴充機制，且使用者需要明確掌握本機瀏覽器儲存空間與一鍵清除能力。本提案定義標準化模板 Schema v1 與 IndexedDB v3 資料層。',
        '## 2. 系統架構與儲存設計',
        '- IndexedDB 資料庫：quire-editor-recent (v3)',
        '- Object Stores：meta（檔案中繼資料）、blobs（二進位檔案）、templates（已下載與匯入模板）、drafts（自動草稿）。',
        '## 3. 安全與相容性考量',
        '- 嚴格遵守零外部網路依賴與 CSP 規範，所有匯入 JSON 模板皆經過白名單欄位驗證。',
        '- 升級過程保留舊版資料遷移路徑，確保既有使用者無痛升級。',
        '## 4. 驗收標準',
        '1. 模板下載後立即同步至對應套件的「設計」頁籤。',
        '2. 點擊一鍵清空資料後，所有 IndexedDB 儲存區歸零並即時更新狀態。',
      ].join('\n\n'),
    },
  },
  {
    schemaVersion: 1,
    id: 'docs-weekly-okr',
    app: 'docs',
    name: '週報與 OKR 進度追蹤',
    category: '團隊管理',
    description: '快速回顧本週完成項目、關鍵指標進度、卡關風險與下週重點。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['週報', 'OKR', '管理'],
    builtIn: false,
    preview: { bg: '#ffffff', accent: '#b45309', secondary: '#fef3c7', text: '#292524', layout: 'doc-agenda' },
    payload: {
      fileName: '週報與OKR追蹤.docx',
      markdown: [
        '# 產品研發部週報（2026 W49）',
        '負責人：研發團隊 ｜ 報告週期：2026/11/30 – 2026/12/04',
        '## 本週核心成果',
        '- 完成 Slides 桌面版現代多頁籤功能區與 32 組多色 SVG 圖示升級。',
        '- 完成模板市場與三大套件「設計」頁籤模板系統串接。',
        '## OKR 季度目標進度',
        '- KR1：三套件核心離線編輯體驗達標 — 目前進度 85%（綠燈）。',
        '- KR2：建置可擴充模板庫達 15 套以上 — 目前進度 100%（已達標）。',
        '## 風險與需協助事項',
        '- 需安排下週針對超大檔案（>20MB）在行動裝置上的記憶體佔用壓測。',
        '## 下週工作重點',
        '1. 蒐集使用者對模板市場匯入／匯出流程的回饋。',
        '2. 持續強化試算表條件格式與簡報轉場動畫支援。',
      ].join('\n\n'),
    },
  },
  {
    schemaVersion: 1,
    id: 'docs-formal-letter',
    app: 'docs',
    name: '正式商務邀請函',
    category: '公關行政',
    description: '適用於企業合作邀約、發表會通知或正式客戶致函的典雅格式。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['信函', '邀請', '公關'],
    builtIn: false,
    preview: { bg: '#fffdf9', accent: '#7c2d12', secondary: '#ffedd5', text: '#292524', layout: 'doc-formal' },
    payload: {
      fileName: '正式商務邀請函.docx',
      markdown: [
        '# 2026 Quire 產品發表暨生態系交流會 邀請函',
        '敬啟者：',
        '誠摯邀請 貴公司團隊蒞臨指導「2026 Quire 離線生產力平台年度發表會」。本次活動將首度展示全新一代本機優先文件、試算表與簡報引擎，以及開放式模板市集生態。',
        '## 活動資訊',
        '- 活動日期：2026 年 12 月 18 日（星期五）14:00 – 17:00',
        '- 活動地點：台北國際會議中心 301 會議廳',
        '- 報名聯絡：events@example.com ｜ 聯絡電話：(02) 2345-6789',
        '期待與您現場交流，共同探索更安全、流暢的現代辦公體驗。',
        '順頌 商祺',
        'Quire 產品團隊 敬邀',
      ].join('\n\n'),
    },
  },

  // ===================== SHEETS 試算表（內建 3 套） =====================
  {
    schemaVersion: 1,
    id: 'sheets-monthly-budget',
    app: 'sheets',
    name: '個人月度收支預算',
    category: '財務理財',
    description: '內建自動加總與結餘公式，清楚追蹤每月固定支出、變動開銷與儲蓄率。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['預算', '記帳', '公式'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#107c41', secondary: '#e6f4ea', text: '#14532d', layout: 'sheet-finance' },
    payload: {
      fileName: '個人月度收支預算.xlsx',
      themeColor: '#107c41',
      headerBg: '#e6f4ea',
      sheets: [
        {
          name: '月度預算',
          rows: [
            ['類別', '項目名稱', '預算金額', '實際支出', '差額'],
            ['固定支出', '房租與管理費', 18000, 18000, '=C2-D2'],
            ['固定支出', '水電網路通訊', 2800, 2650, '=C3-D3'],
            ['生活開銷', '餐飲與日用品', 12000, 11400, '=C4-D4'],
            ['交通通勤', '大眾運輸與油資', 3000, 2750, '=C5-D5'],
            ['自我進修', '書籍與線上課程', 2500, 1900, '=C6-D6'],
            ['休閒娛樂', '聚餐與旅遊基金', 4500, 5100, '=C7-D7'],
            ['總計', '本月支出合計', '=SUM(C2:C7)', '=SUM(D2:D7)', '=SUM(E2:E7)'],
          ],
        },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'sheets-project-tracker',
    app: 'sheets',
    name: '專案進度追蹤表',
    category: '專案管理',
    description: '掌握任務負責人、預估工時、實際工時與整體平均完成率。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['專案', '進度', '任務'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#185abd', secondary: '#ebf3fc', text: '#1e3a8a', layout: 'sheet-tracker' },
    payload: {
      fileName: '專案進度追蹤表.xlsx',
      themeColor: '#185abd',
      headerBg: '#ebf3fc',
      sheets: [
        {
          name: '任務清單',
          rows: [
            ['編號', '任務名稱', '負責人', '狀態', '預估工時', '實際工時', '完成度(%)'],
            ['T-01', 'IndexedDB v3 儲存層升級', '林工程師', '已完成', 8, 7, 100],
            ['T-02', '模板 Schema v1 規格設計', '王架構師', '已完成', 6, 6, 100],
            ['T-03', '模板市場頁面與縮圖元件', '張設計師', '進行中', 12, 9, 80],
            ['T-04', '三套件設計頁籤整合', '林工程師', '進行中', 16, 12, 75],
            ['T-05', '跨裝置驗收與自動化測試', '陳測試', '待啟動', 10, 2, 20],
            ['彙總', '專案總工時與平均完成度', '', '', '=SUM(E2:E6)', '=SUM(F2:F6)', '=AVERAGE(G2:G6)'],
          ],
        },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'sheets-quarterly-sales',
    app: 'sheets',
    name: '季度業績統計表',
    category: '業務分析',
    description: '自動計算各區域 Q1–Q4 營收合計、年度總計與季平均表現。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['業績', '營收', '報表'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#0f766e', secondary: '#ccfbf1', text: '#134e4a', layout: 'sheet-finance' },
    payload: {
      fileName: '季度業績統計表.xlsx',
      themeColor: '#0f766e',
      headerBg: '#e6f7f5',
      sheets: [
        {
          name: '年度業績',
          rows: [
            ['業務區域', 'Q1 營收', 'Q2 營收', 'Q3 營收', 'Q4 營收', '年度合計', '季平均'],
            ['北區團隊', 420000, 465000, 510000, 580000, '=SUM(B2:E2)', '=AVERAGE(B2:E2)'],
            ['中區團隊', 285000, 310000, 335000, 370000, '=SUM(B3:E3)', '=AVERAGE(B3:E3)'],
            ['南區團隊', 240000, 260000, 295000, 340000, '=SUM(B4:E4)', '=AVERAGE(B4:E4)'],
            ['企業海外', 190000, 225000, 270000, 320000, '=SUM(B5:E5)', '=AVERAGE(B5:E5)'],
            ['總計', '=SUM(B2:B5)', '=SUM(C2:C5)', '=SUM(D2:D5)', '=SUM(E2:E5)', '=SUM(F2:F5)', '=AVERAGE(G2:G5)'],
          ],
        },
      ],
    },
  },

  // ===================== SHEETS 試算表（市場可下載 3 套） =====================
  {
    schemaVersion: 1,
    id: 'sheets-inventory-alert',
    app: 'sheets',
    name: '庫存盤點與補貨警示',
    category: '倉儲營運',
    description: '內建 IF 判斷公式自動標示低於安全庫存的品項，並試算庫存總值。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['庫存', 'IF公式', '倉儲'],
    builtIn: false,
    preview: { bg: '#ffffff', accent: '#c2410c', secondary: '#ffedd5', text: '#7c2d12', layout: 'sheet-tracker' },
    payload: {
      fileName: '庫存盤點管理表.xlsx',
      themeColor: '#c2410c',
      headerBg: '#ffedd5',
      sheets: [
        {
          name: '庫存清單',
          rows: [
            ['料號', '品名', '現有庫存', '安全庫存', '單價', '庫存總值', '補貨狀態'],
            ['SKU-101', '無線靜音滑鼠', 42, 20, 690, '=C2*E2', '=IF(C2<D2,"需補貨","正常")'],
            ['SKU-102', '機械鍵盤（中文版）', 12, 15, 2490, '=C3*E3', '=IF(C3<D3,"需補貨","正常")'],
            ['SKU-103', 'USB-C 多埠集線器', 8, 15, 1190, '=C4*E4', '=IF(C4<D4,"需補貨","正常")'],
            ['SKU-104', '27 吋 4K 螢幕', 19, 10, 9800, '=C5*E5', '=IF(C5<D5,"需補貨","正常")'],
            ['合計', '全部品項總計', '=SUM(C2:C5)', '', '', '=SUM(F2:F5)', ''],
          ],
        },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'sheets-event-expense',
    app: 'sheets',
    name: '活動經費核銷明細',
    category: '行政財務',
    description: '適合社團、研討會或部門活動，自動計算小計與核銷總額。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['核銷', '活動', '經費'],
    builtIn: false,
    preview: { bg: '#ffffff', accent: '#6d28d9', secondary: '#f3e8ff', text: '#4c1d95', layout: 'sheet-finance' },
    payload: {
      fileName: '活動經費核銷明細.xlsx',
      themeColor: '#6d28d9',
      headerBg: '#f3e8ff',
      sheets: [
        {
          name: '核銷明細',
          rows: [
            ['日期', '費用項目', '單價', '數量', '小計', '發票號碼'],
            ['2026-12-01', '場地租借費', 15000, 1, '=C2*D2', 'AB-10293847'],
            ['2026-12-01', '茶點餐盒', 180, 60, '=C3*D3', 'AB-10293899'],
            ['2026-12-02', '海報與識別證印刷', 45, 80, '=C4*D4', 'CD-55667788'],
            ['2026-12-02', '講師車馬費', 3600, 2, '=C5*D5', '收據-001'],
            ['總計', '本次活動核銷總額', '', '', '=SUM(E2:E5)', ''],
          ],
        },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'sheets-shift-roster',
    app: 'sheets',
    name: '團隊週排班與工時表',
    category: '人資營運',
    description: '自動加總每位夥伴週工時，快速檢視人力配置是否均衡。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['排班', '工時', '人資'],
    builtIn: false,
    preview: { bg: '#ffffff', accent: '#0369a1', secondary: '#e0f2fe', text: '#0c4a6e', layout: 'sheet-tracker' },
    payload: {
      fileName: '團隊週排班表.xlsx',
      themeColor: '#0369a1',
      headerBg: '#e0f2fe',
      sheets: [
        {
          name: '本週排班',
          rows: [
            ['成員', '週一', '週二', '週三', '週四', '週五', '週工時合計'],
            ['林小安', 8, 8, 8, 8, 8, '=SUM(B2:F2)'],
            ['陳大衛', 8, 8, 4, 8, 8, '=SUM(B3:F3)'],
            ['黃心怡', 8, 8, 8, 8, 4, '=SUM(B4:F4)'],
            ['每日總工時', '=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)', '=SUM(E2:E4)', '=SUM(F2:F4)', '=SUM(G2:G4)'],
          ],
        },
      ],
    },
  },

  // ===================== SLIDES 簡報（內建 3 套） =====================
  {
    schemaVersion: 1,
    id: 'slides-quire-light',
    app: 'slides',
    name: 'Quire 亮白商務',
    category: '商務簡報',
    description: '經典白底搭配陶土紅強調色，乾淨俐落適合產品報告與會議簡報。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['商務', '亮白', '預設'],
    builtIn: true,
    preview: { bg: '#ffffff', accent: '#c43e1c', secondary: '#fdf0ec', text: '#1e293b', layout: 'slide-modern' },
    payload: {
      fileName: '商務報告簡報.pptx',
      theme: { id: 'quire-light', name: 'Quire 亮白', bg: '#ffffff', accent: '#c43e1c', text: '#1e293b', sub: '#475569' },
      slides: [
        { title: '年度產品策略簡報', subtitle: '簡報人：產品策略部 ｜ 2026 年 12 月', notes: '封面頁：開場介紹本次報告主軸。' },
        { title: '核心目標與三大方向', subtitle: '1. 強化離線優先與本機資料掌控\n2. 打造現代化一致操作介面\n3. 透過可擴充模板庫加速日常產出', notes: '說明今年三大核心策略。' },
        { title: '執行時程與關鍵成果', subtitle: '• Q1–Q2：核心引擎與三大工作區穩定化\n• Q3：行動版操作體驗全面翻新\n• Q4：模板市場與 IndexedDB 統一儲存上線', notes: '強調各季度里程碑。' },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'slides-dark-tech',
    app: 'slides',
    name: '深邃科技發表',
    category: '科技發表',
    description: '深藍夜幕背景搭配亮橘點綴，高對比聚焦大螢幕發表會視覺。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['深色', '科技', '發表會'],
    builtIn: true,
    preview: { bg: '#0f172a', accent: '#f97316', secondary: '#1e293b', text: '#f8fafc', layout: 'slide-dark' },
    payload: {
      fileName: '科技產品發表會.pptx',
      theme: { id: 'dark-executive', name: '深邃簡報', bg: '#0f172a', accent: '#f97316', text: '#f8fafc', sub: '#cbd5e1' },
      slides: [
        { title: '下一代本機生產力引擎', subtitle: '零延遲、零上傳、全跨平台網頁原生體驗', notes: '深色科技風封面。' },
        { title: '為什麼選擇離線優先？', subtitle: '• 機密文件不離本機，徹底消除外洩疑慮\n• WebAssembly 原生速度，大檔毫秒渲染\n• IndexedDB 統一管理檔案與擴充模板', notes: '核心技術優勢。' },
        { title: '即刻開始體驗', subtitle: '支援 DOCX / XLSX / PPTX 與開放式 JSON 模板市集', notes: '結尾行動呼籲。' },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'slides-emerald-fresh',
    app: 'slides',
    name: '清新翠綠提案',
    category: '永續與教育',
    description: '柔和淺綠底色與森林綠主色，適合 ESG 報告、教學或健康主題。',
    author: 'Quire Official',
    version: '1.0.0',
    tags: ['清新', '綠色', 'ESG'],
    builtIn: true,
    preview: { bg: '#f0fdf4', accent: '#107c41', secondary: '#dcfce7', text: '#064e3b', layout: 'slide-modern' },
    payload: {
      fileName: '永續發展提案.pptx',
      theme: { id: 'emerald-fresh', name: '清新翠綠', bg: '#f0fdf4', accent: '#107c41', text: '#064e3b', sub: '#047857' },
      slides: [
        { title: '綠色數位轉型提案', subtitle: '以無紙化與高效本機運算降低企業碳足跡', notes: '永續提案封面。' },
        { title: '三大減碳實踐步驟', subtitle: '• 全面電子化簽核與數位表單模板\n• 邊緣本機運算減少雲端伺服器耗能\n• 建立跨部門標準化報告範本', notes: '三個具體做法。' },
      ],
    },
  },

  // ===================== SLIDES 簡報（市場可下載 3 套） =====================
  {
    schemaVersion: 1,
    id: 'slides-startup-pitch',
    app: 'slides',
    name: '新創募資 Pitch Deck',
    category: '募資路演',
    description: '經典 5 頁投資人簡報架構：願景封面、市場痛點、產品解法、商業模式與團隊聯絡。',
    author: 'Quire Community',
    version: '1.2.0',
    tags: ['募資', 'Pitch', '新創'],
    builtIn: false,
    preview: { bg: '#1e1b4b', accent: '#818cf8', secondary: '#312e81', text: '#f8fafc', layout: 'slide-dark' },
    payload: {
      fileName: '新創募資_PitchDeck.pptx',
      theme: { id: 'pitch-indigo', name: '募資靛藍', bg: '#1e1b4b', accent: '#818cf8', text: '#f8fafc', sub: '#c7d2fe' },
      slides: [
        { title: 'Project Nova — 種子輪募資簡報', subtitle: '重新定義次世代跨平台智慧工作區', notes: '30 秒電梯簡報開場。' },
        { title: '01 市場痛點', subtitle: '• 傳統辦公軟體過於肥大，跨裝置體驗割裂\n• 雲端訂閱費用高昂且面臨企業機密合規挑戰', notes: '點出目標客群最大痛點。' },
        { title: '02 我們的解決方案', subtitle: '• 瀏覽器即開即用的原生級三套件引擎\n• 開放式模板市集與 100% 本地隱私保護', notes: '展示產品核心差異化。' },
        { title: '03 商業模式與成長飛輪', subtitle: '• 核心開源免費吸引開發者與個人用戶\n• 企業私有部署＋專屬模板市集授權訂閱', notes: '說明營收來源與毛利結構。' },
        { title: '感謝聆聽 ｜ Let’s Talk', subtitle: '聯絡信箱：founders@example.com ｜ 歡迎現場 Q&A', notes: '結尾聯絡資訊。' },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'slides-quarterly-review',
    app: 'slides',
    name: '季度業務回顧簡報',
    category: '管理彙報',
    description: '專業商務藍調，內含 KPI 達成回顧、亮點專案與下季行動計畫。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['回顧', 'KPI', '季度報告'],
    builtIn: false,
    preview: { bg: '#f0f6fc', accent: '#185abd', secondary: '#dbeafe', text: '#0f172a', layout: 'slide-modern' },
    payload: {
      fileName: '季度業務回顧.pptx',
      theme: { id: 'corporate-blue', name: '商務藍調', bg: '#f0f6fc', accent: '#185abd', text: '#0f172a', sub: '#334155' },
      slides: [
        { title: '2026 Q4 季度業務回顧', subtitle: '營運管理部 ｜ 數據統計截至 2026-12-03', notes: '季度回顧封面。' },
        { title: '關鍵 KPI 達成概況', subtitle: '• 季度總營收達成率：112%（超越目標）\n• 活躍團隊留存率：94.6%\n• 客戶滿意度 NPS：68 分（+9 分）', notes: '重點數據一目了然。' },
        { title: '下季關鍵行動計畫', subtitle: '1. 擴充垂直產業專屬模板庫至 30+ 套\n2. 優化跨平台檔案互通與大型試算表效能\n3. 啟動校園與中小企業推廣專案', notes: '下一季核心重點。' },
      ],
    },
  },
  {
    schemaVersion: 1,
    id: 'slides-course-lecture',
    app: 'slides',
    name: '教育訓練課程講義',
    category: '教學培訓',
    description: '暖米色護眼底色搭配清晰章節層次，適合內訓、演講與教學課程。',
    author: 'Quire Community',
    version: '1.0.0',
    tags: ['教學', '課程', '講義'],
    builtIn: false,
    preview: { bg: '#fffbeb', accent: '#b45309', secondary: '#fef3c7', text: '#292524', layout: 'slide-modern' },
    payload: {
      fileName: '教育訓練課程講義.pptx',
      theme: { id: 'warm-lecture', name: '暖陽講義', bg: '#fffbeb', accent: '#b45309', text: '#292524', sub: '#57534e' },
      slides: [
        { title: '現代網頁離線應用開發實戰', subtitle: '講師：技術學院 ｜ 課程時數：2 小時', notes: '課程開場介紹。' },
        { title: '本堂課學習目標', subtitle: '• 認識 IndexedDB 交易機制與版本升級策略\n• 學會設計資料驅動的可擴充前端模板系統\n• 實作安全的一鍵資料管理與備份匯出', notes: '三個學習目標。' },
        { title: '實作練習與課後延伸', subtitle: '試著匯出一份 JSON 模板，修改配色與內容後重新匯入模板市場！', notes: '課堂互動練習題。' },
      ],
    },
  },
];

const _runtimeExtras = [];

export const MAX_TEMPLATE_JSON_BYTES = 2 * 1024 * 1024;
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_RGB_COLOR_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/;
const UNSAFE_CSS_RE = /url\s*\(|expression\s*\(|image-set\s*\(|var\s*\(|gradient\s*\(|[;{}\\]/i;

/**
 * 嚴格 CSS 色彩白名單驗證器：僅接受 #RGB/#RGBA/#RRGGBB/#RRGGBBAA 或 rgb()/rgba()，
 * 徹底封鎖 url()、expression()、分號與 CSS 注入語法。
 */
export function sanitizeCssColor(raw, fallback = '#ffffff') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_CSS_RE.test(trimmed)) return fallback;
  if (SAFE_HEX_COLOR_RE.test(trimmed)) return trimmed;
  const m = SAFE_RGB_COLOR_RE.exec(trimmed);
  if (m) {
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (r <= 255 && g <= 255 && b <= 255 && a >= 0 && a <= 1) {
      return trimmed;
    }
  }
  return fallback;
}

export function isBuiltInTemplateId(id) {
  const key = String(id || '').trim();
  if (!key) return false;
  return CATALOG_TEMPLATES.some((t) => t.builtIn && t.id === key);
}

function estimateUtf8Bytes(obj) {
  try {
    const str = JSON.stringify(obj);
    return typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(str).byteLength
      : str.length * 2;
  } catch {
    return Infinity;
  }
}

function sanitizePayload(app, rawPayload) {
  const payload = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
    ? rawPayload
    : null;
  if (!payload) {
    throw new Error('模板缺少 payload 內容定義');
  }

  const out = {};
  if (typeof payload.fileName === 'string' && payload.fileName.trim()) {
    out.fileName = payload.fileName.trim().slice(0, 120);
  }

  if (app === 'docs') {
    const hasMd = typeof payload.markdown === 'string';
    const hasParas = Array.isArray(payload.paragraphs);
    if (!hasMd && !hasParas) {
      throw new Error('Docs 模板 payload 必須包含 markdown 字串或 paragraphs 陣列');
    }
    if (hasMd) {
      if (payload.markdown.length > 200_000) {
        throw new Error('Docs 模板 markdown 內容過長（上限 200,000 字元）');
      }
      out.markdown = payload.markdown;
    }
    if (hasParas) {
      if (payload.paragraphs.length > 2000) {
        throw new Error('Docs 模板 paragraphs 數量過多（上限 2,000 段）');
      }
      out.paragraphs = payload.paragraphs.map((item) => {
        if (typeof item === 'string') return { text: item.slice(0, 10_000) };
        if (item && typeof item === 'object') {
          const cleanP = { text: String(item.text ?? '').slice(0, 10_000) };
          if (Number.isInteger(item.heading) && item.heading >= 1 && item.heading <= 6) cleanP.heading = item.heading;
          if (typeof item.bold === 'boolean') cleanP.bold = item.bold;
          if (typeof item.italic === 'boolean') cleanP.italic = item.italic;
          if (typeof item.align === 'string' && ['left', 'center', 'right', 'justify'].includes(item.align)) cleanP.align = item.align;
          return cleanP;
        }
        return { text: '' };
      });
    }
    return out;
  }

  if (app === 'sheets') {
    if (!Array.isArray(payload.sheets) || payload.sheets.length === 0) {
      throw new Error('Sheets 模板 payload 必須包含非空的 sheets 陣列');
    }
    if (payload.sheets.length > 30) {
      throw new Error('Sheets 模板工作表數量超過上限（30 張）');
    }
    if (payload.themeColor !== undefined) {
      out.themeColor = sanitizeCssColor(payload.themeColor, APP_META.sheets.color);
    }
    if (payload.headerBg !== undefined) {
      out.headerBg = sanitizeCssColor(payload.headerBg, APP_META.sheets.soft);
    }
    out.sheets = payload.sheets.map((s, idx) => {
      if (!s || typeof s !== 'object') {
        throw new Error(`Sheets 模板第 ${idx + 1} 張工作表格式無效`);
      }
      const rows = Array.isArray(s.rows) ? s.rows : [];
      if (rows.length > 2000) {
        throw new Error(`Sheets 模板工作表列數超過上限（2,000 列）`);
      }
      const cleanRows = rows.map((row) => {
        if (!Array.isArray(row)) return [];
        if (row.length > 200) throw new Error('Sheets 模板單列欄數超過上限（200 欄）');
        return row.map((cell) => {
          if (cell === null || cell === undefined) return '';
          if (typeof cell === 'number' && Number.isFinite(cell)) return cell;
          if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
          return String(cell).slice(0, 5000);
        });
      });
      return {
        name: String(s.name || `工作表${idx + 1}`).trim().slice(0, 40) || `工作表${idx + 1}`,
        rows: cleanRows,
      };
    });
    return out;
  }

  // slides
  const hasSlides = Array.isArray(payload.slides);
  const hasTheme = Boolean(payload.theme && typeof payload.theme === 'object' && !Array.isArray(payload.theme));
  if (!hasSlides && !hasTheme) {
    throw new Error('Slides 模板 payload 必須包含 slides 陣列或 theme 物件');
  }
  if (hasTheme) {
    const t = payload.theme;
    out.theme = {
      id: typeof t.id === 'string' ? t.id.slice(0, 40) : 'custom',
      name: typeof t.name === 'string' ? t.name.slice(0, 40) : '自訂主題',
      bg: sanitizeCssColor(t.bg, '#ffffff'),
      accent: sanitizeCssColor(t.accent, APP_META.slides.color),
      text: sanitizeCssColor(t.text ?? t.titleColor, '#1e293b'),
      sub: sanitizeCssColor(t.sub ?? t.bodyColor, '#475569'),
    };
    if (t.titleColor !== undefined) out.theme.titleColor = sanitizeCssColor(t.titleColor, out.theme.text);
    if (t.bodyColor !== undefined) out.theme.bodyColor = sanitizeCssColor(t.bodyColor, out.theme.sub);
  }
  if (hasSlides) {
    if (payload.slides.length > 100) {
      throw new Error('Slides 模板投影片頁數超過上限（100 頁）');
    }
    out.slides = payload.slides.map((sl) => {
      const s = sl && typeof sl === 'object' ? sl : {};
      return {
        title: String(s.title ?? '').slice(0, 200),
        subtitle: String(s.subtitle ?? '').slice(0, 4000),
        notes: String(s.notes ?? '').slice(0, 4000),
      };
    });
  }
  return out;
}

/**
 * 執行期擴充註冊 API：供外部模組或開發者動態加入模板
 */
export function registerTemplate(tpl) {
  const checked = normalizeTemplateSchema(tpl, { rejectBuiltInIdCollision: true });
  const idx = _runtimeExtras.findIndex((t) => t.id === checked.id);
  if (idx >= 0) _runtimeExtras[idx] = checked;
  else _runtimeExtras.push(checked);
  return checked;
}

/**
 * 統一模板 Schema 驗證與正規化器（匯入、匯出與 IndexedDB 寫入共用單一事實來源）
 */
export function normalizeTemplateSchema(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模板必須為合法的 JSON 物件');
  }
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : MAX_TEMPLATE_JSON_BYTES;
  const estBytes = estimateUtf8Bytes(raw);
  if (estBytes > maxBytes) {
    throw new Error(`模板 JSON 容量超出上限（上限 ${Math.round(maxBytes / (1024 * 1024))} MB）`);
  }

  const app = String(raw.app || '').toLowerCase();
  if (!APP_META[app]) {
    throw new Error('模板 app 欄位必須為 docs、sheets 或 slides');
  }
  const id = String(raw.id || '').trim();
  if (!id || !/^[a-zA-Z0-9._-]{2,80}$/.test(id)) {
    throw new Error('模板 id 須為 2–80 字元的英數字、連字號或底線');
  }
  if ((options.rejectBuiltInIdCollision || raw.custom) && isBuiltInTemplateId(id)) {
    throw new Error(`模板 id「${id}」與內建模板衝突，拒絕覆蓋內建模板`);
  }
  const name = String(raw.name || '').trim();
  if (!name) {
    throw new Error('模板缺少名稱（name）');
  }

  const cleanPayload = sanitizePayload(app, raw.payload);
  const prev = raw.preview && typeof raw.preview === 'object' && !Array.isArray(raw.preview) ? raw.preview : {};
  const safeLayout = typeof prev.layout === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(prev.layout.trim())
    ? prev.layout.trim()
    : `${app}-default`;

  return {
    schemaVersion: TEMPLATE_SCHEMA_VERSION,
    id,
    app,
    name: name.slice(0, 60),
    category: String(raw.category || '自訂模板').slice(0, 30),
    description: String(raw.description || '自訂擴充模板').slice(0, 200),
    author: String(raw.author || '自訂匯入').slice(0, 40),
    version: String(raw.version || '1.0.0').slice(0, 20),
    tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 6).map((t) => String(t).slice(0, 20)) : [],
    builtIn: Boolean(raw.builtIn) && isBuiltInTemplateId(id),
    custom: Boolean(raw.custom),
    preview: {
      bg: sanitizeCssColor(prev.bg, '#ffffff'),
      accent: sanitizeCssColor(prev.accent, APP_META[app].color),
      secondary: sanitizeCssColor(prev.secondary, APP_META[app].soft),
      text: sanitizeCssColor(prev.text, '#1f2937'),
      layout: safeLayout,
    },
    payload: cleanPayload,
  };
}

/**
 * 嚴格驗證匯入或註冊的模板 JSON（防壞檔、CSS 注入與內建 ID 覆蓋）
 */
export function validateTemplate(raw, options = {}) {
  return normalizeTemplateSchema(raw, options);
}

/**
 * 統一匯出序列化器：走同一個 schema 驗證與正規化器，輸出乾淨可攜 JSON 物件
 */
export function serializeTemplateForExport(tpl) {
  const normalized = normalizeTemplateSchema(tpl, { rejectBuiltInIdCollision: false });
  return {
    schemaVersion: normalized.schemaVersion,
    id: normalized.id,
    app: normalized.app,
    name: normalized.name,
    category: normalized.category,
    description: normalized.description,
    author: normalized.author,
    version: normalized.version,
    tags: normalized.tags,
    preview: normalized.preview,
    payload: normalized.payload,
  };
}

/**
 * 取得完整目錄（內建 + 市場目錄 + 執行期註冊）
 */
export function getCatalogTemplates(app = null) {
  const all = [...CATALOG_TEMPLATES, ..._runtimeExtras];
  if (!app) return all;
  const key = String(app).toLowerCase();
  return all.filter((t) => t.app === key);
}

/**
 * 合併單一 App「設計」頁籤應顯示的模板：內建預設 + IndexedDB 已下載/自訂匯入模板
 * （安全紅線：IndexedDB 條目永遠不得覆蓋內建模板 ID）
 */
export function getActiveDesignTemplates(app, installedList = []) {
  const key = String(app).toLowerCase();
  const map = new Map();
  const builtInIds = new Set();
  for (const tpl of getCatalogTemplates(key)) {
    if (tpl.builtIn) {
      builtInIds.add(tpl.id);
      map.set(tpl.id, { ...tpl, source: 'builtin' });
    }
  }
  for (const inst of installedList || []) {
    if (inst && inst.app === key && inst.id && !builtInIds.has(inst.id)) {
      map.set(inst.id, { ...inst, source: inst.custom ? 'custom' : 'installed' });
    }
  }
  return Array.from(map.values());
}

/**
 * 依 ID 解析模板（內建模板優先受保護不可被覆寫；其餘優先查 IndexedDB，其次查目錄）
 */
export async function resolveTemplateById(id, recentStoreMod) {
  if (!id) return null;
  const builtInHit = CATALOG_TEMPLATES.find((t) => t.builtIn && t.id === id);
  if (builtInHit) return builtInHit;
  if (recentStoreMod && typeof recentStoreMod.getInstalledTemplate === 'function') {
    try {
      const found = await recentStoreMod.getInstalledTemplate(id);
      if (found) return found;
    } catch {
      // fallback to catalog
    }
  }
  return getCatalogTemplates().find((t) => t.id === id) || null;
}

/**
 * 安全建立零外部圖片的微型模板預覽縮圖 DOM
 */
function formatPreviewCell(val) {
  const s = String(val ?? '');
  if (!s) return '';
  if (s.startsWith('=SUM')) return 'Σ 合計';
  if (s.startsWith('=AVERAGE')) return 'Avg';
  if (s.startsWith('=IF')) return '自動判讀';
  if (s.startsWith('=')) return 'fx 計算';
  if (/^\d{4,}$/.test(s)) return Number(s).toLocaleString('en-US');
  return s.length > 9 ? s.slice(0, 8) + '…' : s;
}

export function createTemplatePreviewEl(tpl, opts = {}) {
  const p = (tpl && tpl.preview) || {};
  const rich = !!(opts && opts.rich);
  const appMeta = APP_META[tpl?.app] || APP_META.docs;
  const safeBg = sanitizeCssColor(p.bg, '#ffffff');
  const safeAccent = sanitizeCssColor(p.accent, appMeta.color);
  const safeSecondary = sanitizeCssColor(p.secondary, appMeta.soft);
  const safeText = sanitizeCssColor(p.text, '#1f2937');

  if (rich && tpl.app === 'docs') {
    const paper = document.createElement('div');
    paper.className = 'qtpl-rich-doc';
    paper.style.backgroundColor = safeBg;
    paper.style.color = safeText;

    const topBar = document.createElement('div');
    topBar.className = 'qtpl-rich-doc-bar';
    topBar.style.backgroundColor = safeAccent;
    paper.appendChild(topBar);

    const body = document.createElement('div');
    body.className = 'qtpl-rich-doc-body';
    const rawMd = (tpl.payload && typeof tpl.payload.markdown === 'string') ? tpl.payload.markdown : '';
    const blocks = rawMd.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).slice(0, 7);

    if (blocks.length > 0) {
      for (const blk of blocks) {
        const firstLine = blk.split('\n')[0].trim();
        if (firstLine.startsWith('# ')) {
          const h1 = document.createElement('div');
          h1.className = 'qtpl-rich-doc-h1';
          h1.style.color = safeAccent;
          h1.textContent = firstLine.slice(2).trim();
          body.appendChild(h1);
        } else if (firstLine.startsWith('## ') || firstLine.startsWith('### ')) {
          const h2 = document.createElement('div');
          h2.className = 'qtpl-rich-doc-h2';
          h2.style.borderLeftColor = safeAccent;
          h2.textContent = firstLine.replace(/^#{2,3}\s+/, '');
          body.appendChild(h2);
        } else if (firstLine.startsWith('- ') || firstLine.startsWith('1. ')) {
          const lines = blk.split('\n').slice(0, 2);
          for (const ln of lines) {
            const li = document.createElement('div');
            li.className = 'qtpl-rich-doc-li';
            li.textContent = '• ' + ln.replace(/^(-|\d+\.)\s+/, '').trim();
            body.appendChild(li);
          }
        } else {
          const para = document.createElement('div');
          para.className = 'qtpl-rich-doc-p';
          if (blk.includes('｜')) {
            para.className = 'qtpl-rich-doc-meta';
            para.style.backgroundColor = safeSecondary;
          }
          para.textContent = firstLine;
          body.appendChild(para);
        }
      }
    } else if (tpl.payload && Array.isArray(tpl.payload.paragraphs)) {
      for (const item of tpl.payload.paragraphs.slice(0, 7)) {
        const txt = typeof item === 'string' ? item : String(item?.text ?? '');
        if (!txt.trim()) continue;
        const heading = typeof item === 'object' && item ? Number(item.heading) : 0;
        const el = document.createElement('div');
        if (heading === 1) {
          el.className = 'qtpl-rich-doc-h1';
          el.style.color = safeAccent;
        } else if (heading >= 2) {
          el.className = 'qtpl-rich-doc-h2';
          el.style.borderLeftColor = safeAccent;
        } else {
          el.className = 'qtpl-rich-doc-p';
        }
        el.textContent = txt.trim();
        body.appendChild(el);
      }
    }
    paper.appendChild(body);
    return paper;
  }

  if (rich && tpl.app === 'sheets') {
    const sheetWrap = document.createElement('div');
    sheetWrap.className = 'qtpl-rich-sheet';
    const accent = sanitizeCssColor(tpl.payload && tpl.payload.themeColor, safeAccent);
    const soft = sanitizeCssColor(tpl.payload && tpl.payload.headerBg, safeSecondary);
    const s0 = tpl.payload && Array.isArray(tpl.payload.sheets) && tpl.payload.sheets[0];
    const rows = (s0 && Array.isArray(s0.rows) ? s0.rows : []).slice(0, 5);
    const cols = Math.min(4, Math.max(3, (rows[0] && rows[0].length) || 4));

    const table = document.createElement('table');
    table.className = 'qtpl-rich-sheet-tbl';

    // Column letters A, B, C, D
    const thead = document.createElement('thead');
    const ltrRow = document.createElement('tr');
    const corner = document.createElement('th');
    corner.className = 'qtpl-rs-rn';
    corner.textContent = '';
    ltrRow.appendChild(corner);
    for (let c = 0; c < cols; c++) {
      const th = document.createElement('th');
      th.className = 'qtpl-rs-col';
      th.textContent = String.fromCharCode(65 + c);
      ltrRow.appendChild(th);
    }
    thead.appendChild(ltrRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach((row, rIdx) => {
      const tr = document.createElement('tr');
      const rn = document.createElement('td');
      rn.className = 'qtpl-rs-rn';
      rn.textContent = String(rIdx + 1);
      tr.appendChild(rn);

      const isHdr = rIdx === 0;
      const isTot = rIdx === rows.length - 1 && rows.length >= 4 && /總計|合計|彙總/.test(String(row[0] || ''));
      for (let c = 0; c < cols; c++) {
        const td = document.createElement('td');
        td.className = 'qtpl-rs-cell';
        const rawVal = row[c];
        td.textContent = formatPreviewCell(rawVal);
        if (isHdr) {
          td.style.backgroundColor = accent;
          td.style.color = '#ffffff';
          td.style.fontWeight = '700';
        } else if (isTot) {
          td.style.backgroundColor = soft;
          td.style.fontWeight = '700';
        } else if (typeof rawVal === 'number' || String(rawVal || '').startsWith('=')) {
          td.style.textAlign = 'right';
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    sheetWrap.appendChild(table);

    const tabBar = document.createElement('div');
    tabBar.className = 'qtpl-rich-sheet-tabbar';
    const tabPill = document.createElement('span');
    tabPill.className = 'qtpl-rich-sheet-tab';
    tabPill.style.borderBottomColor = accent;
    tabPill.style.color = accent;
    tabPill.textContent = (s0 && s0.name) || '工作表1';
    tabBar.appendChild(tabPill);
    sheetWrap.appendChild(tabBar);
    return sheetWrap;
  }

  if (rich && tpl.app === 'slides') {
    const deck = document.createElement('div');
    deck.className = 'qtpl-rich-slide';
    const t = (tpl.payload && tpl.payload.theme) || {};
    const bg = sanitizeCssColor(t.bg, safeBg);
    const accent = sanitizeCssColor(t.accent, safeAccent);
    const text = sanitizeCssColor(t.titleColor || t.text, safeText);
    const subColor = sanitizeCssColor(t.bodyColor || t.sub, safeText);
    deck.style.backgroundColor = bg;
    deck.style.color = text;

    const stripe = document.createElement('div');
    stripe.className = 'qtpl-rich-slide-stripe';
    stripe.style.backgroundColor = accent;
    deck.appendChild(stripe);

    const slides = (tpl.payload && Array.isArray(tpl.payload.slides)) ? tpl.payload.slides : [];
    const s0 = slides[0] || { title: tpl.name, subtitle: tpl.description || '' };

    const content = document.createElement('div');
    content.className = 'qtpl-rich-slide-content';

    const title = document.createElement('div');
    title.className = 'qtpl-rich-slide-h1';
    title.style.color = text;
    title.textContent = s0.title || tpl.name;
    content.appendChild(title);

    const sub = document.createElement('div');
    sub.className = 'qtpl-rich-slide-sub';
    sub.style.color = subColor;
    sub.textContent = String(s0.subtitle || '').split('\n')[0];
    content.appendChild(sub);

    const accentBar = document.createElement('div');
    accentBar.className = 'qtpl-rich-slide-accent';
    accentBar.style.backgroundColor = accent;
    content.appendChild(accentBar);

    deck.appendChild(content);

    const footer = document.createElement('div');
    footer.className = 'qtpl-rich-slide-foot';
    const dots = document.createElement('div');
    dots.className = 'qtpl-rich-slide-dots';
    const cnt = Math.max(1, Math.min(5, slides.length || 1));
    for (let i = 0; i < cnt; i++) {
      const d = document.createElement('span');
      d.className = 'qtpl-rich-slide-dot';
      d.style.backgroundColor = i === 0 ? accent : subColor;
      d.style.opacity = i === 0 ? '1' : '0.35';
      dots.appendChild(d);
    }
    const badge = document.createElement('span');
    badge.className = 'qtpl-rich-slide-count';
    badge.style.backgroundColor = accent;
    badge.textContent = `${slides.length || 1} 頁`;
    footer.append(dots, badge);
    deck.appendChild(footer);
    return deck;
  }

  // Compact mode (for Ribbon small chips)
  const wrap = document.createElement('div');
  wrap.className = `qtpl-mini qtpl-mini-${tpl.app}`;
  wrap.style.backgroundColor = safeBg;
  wrap.style.color = safeText;

  if (tpl.app === 'docs') {
    const bar = document.createElement('div');
    bar.className = 'qtpl-mini-bar';
    bar.style.backgroundColor = safeAccent;
    wrap.appendChild(bar);

    const title = document.createElement('div');
    title.className = 'qtpl-mini-doc-title';
    title.style.backgroundColor = safeAccent;
    wrap.appendChild(title);

    const sub = document.createElement('div');
    sub.className = 'qtpl-mini-line short';
    sub.style.backgroundColor = safeSecondary;
    wrap.appendChild(sub);

    for (let i = 0; i < 4; i++) {
      const line = document.createElement('div');
      line.className = i === 3 ? 'qtpl-mini-line med' : 'qtpl-mini-line';
      wrap.appendChild(line);
    }
  } else if (tpl.app === 'sheets') {
    const hdr = document.createElement('div');
    hdr.className = 'qtpl-mini-sheet-hdr';
    hdr.style.backgroundColor = safeAccent;
    wrap.appendChild(hdr);

    const grid = document.createElement('div');
    grid.className = 'qtpl-mini-sheet-grid';
    for (let i = 0; i < 12; i++) {
      const cell = document.createElement('div');
      cell.className = 'qtpl-mini-sheet-cell';
      if (i < 4) cell.style.backgroundColor = safeSecondary;
      grid.appendChild(cell);
    }
    wrap.appendChild(grid);
  } else {
    const strip = document.createElement('div');
    strip.className = 'qtpl-mini-slide-strip';
    strip.style.backgroundColor = safeAccent;
    wrap.appendChild(strip);

    const heading = document.createElement('div');
    heading.className = 'qtpl-mini-slide-title';
    heading.textContent = String(tpl.name || '').slice(0, 8);
    heading.style.color = safeText;
    wrap.appendChild(heading);

    const pill = document.createElement('div');
    pill.className = 'qtpl-mini-slide-sub';
    pill.style.backgroundColor = safeAccent;
    wrap.appendChild(pill);
  }
  return wrap;
}
