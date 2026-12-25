# 微台灣手語會說話小平台（Micro TSL Voice）實作計畫

## Goal Description

參考 **Google Live Transcribe（Sign-to-Text）** 的直覺即時轉字幕體驗，打造一套**跨裝置通用（手機／平板／桌機瀏覽器免安裝）**的「微台灣手語會說話小平台」，專注於**台灣手語（Taiwan Sign Language, TSL）、英文與數字**，同時捕捉**手形、位置、動作、臉部表情（非手控特徵 NMMs）與肩膀姿態**，讓使用者能：

1. **Live Transcribe 風格即時拍攝轉文字（台灣手語＋英文＋數字）**：一鍵開啟前／後鏡頭並提供「臉部與雙手構圖引導框」，在瀏覽器本地（0 token）即時辨識動作並串流顯示於**高對比大字字幕區**；支援開箱即用的基礎手勢＋台灣手語數字 `0–9`＋英文手指拼字 `A–Z`，並可開啟「停頓自動組句與播放說話（Auto Live Translate）」。
2. **錄製個人手語動作（上限 5 個詞彙）**：在瀏覽器端本地建立少樣本動作特徵（0 token），詞彙可為台灣手語中文、英文或數字（如 `吃飯`、`Coffee`、`101`），隨時辨識並可覆蓋校準。
3. **AI 分析組句＋一鍵播放說話**：比完動作後，將精簡詞彙序列與臉部語氣標記交由 AI（或本地規則備援）重組成自然台灣口語中文（或英文／雙語），並透過瀏覽器原生語音合成（`zh-TW` / `en-US`）大聲朗讀，另附全螢幕大字展示模式。
4. **即時編輯與投票**：辨識當下點擊字幕中的詞彙晶片即可微調定義、重錄動作樣本、投票支持近義詞或投否定票。
5. **台灣手語社群詞彙庫**：定義與瀏覽台灣手語詞彙（區分「台灣自然手語」與「教學／文字手語」及地區慣用），支援近義／否定投票與匿名骨架動畫預覽。
6. **防止惡意破壞資料庫**：透過個人／沙盒／正式三層隔離、信任分數加權、速率限制、爭議鎖定與審計日誌，保護詞彙庫不被單一或惡意使用者洗版竄改。
7. **未來外部手語網站擴充架構**：預留標準化的外部來源註冊表、批次匯入管線與「影片轉骨架向量分析器」，未來抓取授權台灣手語教學網站時只需抽取數學骨架特徵，不重製原片、亦幾乎不耗 Token。

---

## User Review Required

> [!IMPORTANT]
> **關於 iPhone / Android「裝置內建 AI 模型」的瀏覽器現況與解法**
> - **iPhone（iOS Safari）**：目前蘋果僅開放原生 Swift App 呼叫裝置內建 Apple Intelligence（Foundation Models），**網頁瀏覽器無法直接呼叫 iPhone 內建 AI**；而在手機瀏覽器內用 WebGPU 下載開源模型（數百 MB）容易觸發 iOS Safari 記憶體上限閃退。
> - **Android（Chrome for Android）**：Google 目前僅在**桌機版 Chrome** 開放網頁端內建 Prompt API（Gemini Nano），Android 手機端同樣僅限原生 App（ML Kit GenAI SDK）呼叫。
> - **本計畫採用的「三層漸進式省 Token 引擎」**：
>   1. **裝置瀏覽器內建 AI（自動偵測，0 token）**：若使用者在支援內建 AI 的桌機環境（如已啟用 Prompt API 的 Chrome）開啟，可選用裝置內建模型。*(註：Modern Web Guidance 將 `language-model` 標記為單一瀏覽器實驗性 volatile 功能；如需解鎖該官方指引，需由使用者手動執行 `npx modern-web-guidance@latest set-allow-volatile-features`。本計畫預設將其封裝為可選 Adapter，不強依賴。)*
>   2. **雲端輕量 Gemini API（跨 iPhone / Android / 桌機主力，極省 token）**：只傳純文字詞彙與表情 JSON，每次組句約 250～450 tokens（1,000 次約 NT\$ 1～3 元）。
>   3. **本地台灣手語規則引擎（完全離線備援，0 token）**：未設定 API Key 或離線時，仍能依台灣手語「主題優先、挑眉轉疑問、搖頭轉否定」規則組出通順句子。
>   - 同時預留統一的 `SentenceComposerAdapter` 介面，未來若以 Capacitor／原生殼包裝成 iOS／Android App，即可無痛掛載 Apple Foundation Models 與 Android ML Kit Gemini Nano。

> [!NOTE]
> **隱私與跨裝置效能原則**
> - 資料庫與後端**絕不儲存使用者人臉照片或錄影畫面**，僅儲存經過肩寬正規化的匿名數學骨架向量（24 幀時序特徵）。
> - 手機端自動啟用節能取樣（640×480、12–15 fps），並支援前後鏡頭切換與鏡像開關。

---

## Architecture & Data Flow

### 系統整體架構（端側 0 Token 辨識 ＋ 雲端／本地組句 ＋ 防破壞 SQLite）

```mermaid
flowchart LR
    subgraph Client["瀏覽器端 (iPhone / Android / 桌機)"]
        Cam["攝影機 WebRTC"] --> MP["MediaPipe Tasks Vision\n(Hands + Face Blendshapes + Pose)"]
        MP --> Norm["肩膀中心正規化 +\nNMM 非手控語氣萃取"]
        Norm --> DTW["端側即時辨識 (0 token)\n5 詞槽 DTW + 社群詞 +\n內建數字 0-9 / 英文 A-Z 手形"]
        DTW --> Queue["即時翻譯詞彙列\n(停頓自動組句 / 即時修改投票)"]
        Queue --> Adapter["三層組句路由器\n(繁中 / 英文 / 雙語)"]
        Adapter --> LocalAI["層 1: 裝置內建 AI (可選, 0 token)"]
        Adapter --> RuleAI["層 3: 台灣手語規則引擎 (0 token)"]
        Adapter --> TTS["Web Speech API\n(zh-TW / en-US 播放說話, 0 token)"]
    end

    subgraph Server["Next.js App Router + Node 內建 SQLite"]
        Adapter -->|"精簡 JSON (約 300 tokens)"| ComposeAPI["/api/compose (層 2: Gemini Flash)"]
        Queue <--> LexAPI["/api/signs & /api/lexicon & /api/votes"]
        LexAPI --> Guard["六層防破壞守門員\n(限流/信譽權重/沙盒門檻/審計)"]
        Guard <--> DB[("SQLite WAL\n(node:sqlite)")]
        Ingest["/api/ingestion\n未來外部網站/影片骨架匯入"] --> Guard
    end
```

### 台灣手語特徵正規化與防破壞狀態機

```mermaid
stateDiagram-v2
    [*] --> personal: 使用者自訂 5 詞槽
    personal --> community_staging: 公開提案至社群沙盒
    community_staging --> verified: 加權淨票 >= 5 且同意率 >= 75%\n(至少 3 位獨立貢獻者)
    community_staging --> archived: 否定率 >= 70% 或系統檢核攔截
    verified --> disputed: 加權否定 >= 5 且否定率 >= 60%\n(保留原版不直接刪除)
    disputed --> verified: 社群複核共識恢復
    disputed --> archived: 複核確認錯誤並保留版本快照
```

---

## Visual & UX Design Direction

依 `frontend-design` 與 Modern Web Guidance `accessibility` 規劃，打造溫潤、高對比、無障礙友善的現代台灣手語工具介面（避免深色霓虹與模板卡片堆疊）：

- **色彩系統（墨青瓷與宣紙白，對比度皆達 WCAG AA/AAA）**
  - `--bg-paper: #F7F8F6`（柔和微冷紙白，降低鏡頭周圍反光干擾）
  - `--bg-surface: #FFFFFF` 搭配 `--border-subtle: #D8DFDC`
  - `--ink-primary: #142622`（深墨松綠，主文字對比 > 13:1）
  - `--accent-sign: #0F6B5E`（台灣青瓷，主操作按鈕與雙手骨架線）
  - `--accent-nmm: #C26D00`（琥珀暖橘，專屬標示「臉部表情／挑眉／搖頭」非手控訊號與錄製態）
  - `--accent-reject: #B83227`（朱紅，否定投票與爭議標示）
- **字體與排版**
  - `Noto Sans TC`（中文主字）＋ `Plus Jakarta Sans`（英數），全域 `text-autospace: normal;` 與 `tabular-nums`（秒數與票數穩定不跳動）。
- **版面配置**
  - **桌機雙欄（60% / 40%）**：左側為大型鏡像鏡頭畫布（即時繪製青瓷手部骨架＋右上角琥珀色表情語氣儀表）與下方 5 格橫向手語槽；右側為「待組句詞彙列 → AI 組句結果大字卡 → 超大『播放說話』與『大字給對方看』按鈕」。
  - **手機單欄**：鏡頭置頂、5 詞槽水平捲動條、底部固定「組句／播放說話」快捷列，所有按鈕點擊區 `>= 44×44 CSS px`。
- **無障礙規範**
  - 完整 `<header>` / `<nav>` / `<main>` / `<footer>` 地標與 Skip Link。
  - 所有編輯、投票、大字卡彈窗一律採用原生 `<dialog>` + `.showModal()`。
  - 辨識命中與組句結果透過單一集中式 `aria-live="polite"` 播報，限流與錯誤以 `role="alert"` 提示。

---

## Proposed Changes

### 1. 專案基礎設施與設定（Next.js App Router + pnpm + Tailwind CSS v4）

#### [NEW] [package.json](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/package.json)
- 使用 `pnpm` 管理依賴：
  - `next`、`react`、`react-dom`、`typescript`
  - `tailwindcss`、`@tailwindcss/postcss`
  - `@mediapipe/tasks-vision`（瀏覽器端雙手＋臉部＋姿態偵測）
  - `@google/genai`（官方新版 Gemini SDK，僅於 server route 呼叫）
  - `lucide-react`（現成線性介面圖標）
  - `zod`（API 與表單嚴格型別驗證）
  - `vitest`（單元與 API 防破壞邏輯測試）

#### [NEW] [next.config.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/next.config.ts)
- 設定 `serverExternalPackages: ['node:sqlite']` 與 PWA 友善安全標頭（`Permissions-Policy: camera=(self)`）。

#### [NEW] [.env.example](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/.env.example)
- 定義可選環境變數：`GEMINI_API_KEY`、`GEMINI_MODEL=gemini-2.5-flash-lite`、`COOKIE_SECRET`、`DATABASE_PATH=./data/tsl.sqlite`。

---

### 2. SQLite 資料庫與六層防惡意破壞系統

#### [NEW] [src/lib/db/index.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/db/index.ts)
- 使用 Node v26 原生 `node:sqlite` (`DatabaseSync`)，開啟 `PRAGMA journal_mode = WAL;` 與 `PRAGMA foreign_keys = ON;`。
- 首次啟動自動建立完整 Schema 並注入台灣手語教學示範種子資料（Seed Data）：
  - `contributors`：簽章訪客／貢獻者表（`id`, `display_name`, `trust_score`, `trust_weight`, `status`, `created_at`）。
  - `personal_slots`：個人 5 詞手語槽（`id`, `contributor_id`, `slot_index` `1..5` UNIQUE, `term`, `meaning`, `style` (`tsl_natural` | `signed_chinese`), `region`, `nmm_hint`, `samples_json`, `linked_lexicon_id`, `updated_at`）。
  - `lexicon_entries`：台灣手語公共詞彙庫（`id`, `term`, `meaning`, `category`, `style`, `region`, `handshape_note`, `location_note`, `movement_note`, `nmm_note`, `canonical_motion_json`, `status` (`community_staging` | `verified` | `disputed` | `archived`), `creator_id`, `version`, `source_id`, `created_at`, `updated_at`）。
  - `lexicon_synonyms`：詞彙近義詞表（`id`, `entry_id`, `synonym_term`, `proposed_by`, `weighted_upvotes`, `weighted_downvotes`, `status`）。
  - `votes`：投票紀錄表（`id`, `target_type` (`entry` | `synonym`), `target_id`, `contributor_id`, `vote_type` (`confirm` | `synonym_up` | `reject`), `reason`, `weight_snapshot`, `created_at`，對 `(target_type, target_id, contributor_id)` 設 UNIQUE 防止重複刷票）。
  - `lexicon_revisions` 與 `audit_logs`：版本快照與審計紀錄，支援查看歷程與回滾。
  - `rate_limits`：滑動視窗限流紀錄。
  - `external_sources` 與 `ingestion_jobs`：未來抓取外部台灣手語網站的來源清單、授權標記與批次分析任務紀錄。

#### [NEW] [src/lib/security/contributor.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/security/contributor.ts)
- 使用 HMAC-SHA256 簽章的 HttpOnly Cookie（`tsl_contributor`）自動建立／驗證匿名貢獻者身份，搭配裝置指紋雜湊防簡易清 Cookie 洗票。

#### [NEW] [src/lib/security/anti-vandalism.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/security/anti-vandalism.ts)
- 實作六道防破壞邏輯（純函式可單元測試）：
  1. `checkRateLimit()`：每分鐘投票上限 15 次、每小時新增詞條上限 5 筆。
  2. `validateTermContent()`：長度、字元白名單（允許繁體中文、英文字母 `A-Z/a-z`、數字 `0-9` 與常見符號如 `-`、`/`、`&`）、重複亂碼與不當詞彙過濾。
  3. `validateMotionSample()`：檢查錄製樣本有效幀數（≥ 8 幀）、手部偵測率（≥ 50%）與動作位移量，拒絕空白或惡意靜止雜訊。
  4. `calculateTrustWeight()`：依 `trust_score` 映射投票權重（新手 `1.0`、受信任貢獻者最高 `3.0`、受限帳號 `0.2`）。
  5. `evaluateEntryConsensus()`：計算加權支持／否定票與獨立貢獻者人數，決定是否自動升級 `verified` 或轉為 `disputed`（爭議保護，不直接刪除正式詞條）。
  6. `recordAuditAndRevision()`：寫入不可竄改的版本快照與審計日誌。

---

### 3. 瀏覽器端台灣手語骨架引擎（MediaPipe + DTW + NMM 非手控語氣）

#### [NEW] [src/lib/sign/mediapipe-tracker.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/sign/mediapipe-tracker.ts)
- 封裝 `@mediapipe/tasks-vision`：單例載入 `HandLandmarker`（最多 2 隻手）、`FaceLandmarker`（啟用 `outputFaceBlendshapes: true` 與 `outputFacialTransformationMatrixes: true`）與 `PoseLandmarker`（lite 模型取左右肩與軀幹）。
- 內建裝置自適應排程（行動裝置 12–15 fps、桌機 20–24 fps），並妥善釋放 WebGL / Camera Stream 防止記憶體洩漏。

#### [NEW] [src/lib/sign/features.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/sign/features.ts)
- 將單幀結果轉為**尺度無關的特徵向量（Normalized Sign Frame）**：
  - 以雙肩中心 `(leftShoulder + rightShoulder) / 2` 為原點、肩寬為單位尺度，正規化雙手手腕位置與每指關節相對手腕向量（10 指彎曲度＋掌心法向量）。
  - 萃取關鍵 **NMM（非手控語氣）分數**：`browRaise`（挑眉／是非疑問）、`browFurrow`（皺眉／疑問詞或否定）、`mouthOpen`（口型開合）、`smile`（微笑）、`headYaw`（左右搖頭）、`headPitch`（上下點頭）。
- 提供 `resampleSequence(frames, 24)` 把不同快慢的動作統一成 24 幀，並計算整段動作的 NMM 摘要（例如是否出現「明顯挑眉」或「搖頭動作」）。

#### [NEW] [src/lib/sign/matcher.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/sign/matcher.ts)
- 實作**多維加權 DTW（Dynamic Time Warping）＋ Sakoe-Chiba 帶狀加速**，讓比對 5～20 個動態詞彙可在 < 15 ms 內完成（0 token）。
- 結合滑動視窗動作能量偵測（雙手抬起開始 → 動作靜止 0.6 秒結算單詞；若開啟「即時自動翻譯」，連續靜止 1.4 秒自動觸發 AI 組句與可選自動朗讀），即時輸出中文／英文／數字並附上當次 NMM 語氣標籤。

#### [NEW] [src/lib/sign/static-classifier.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/sign/static-classifier.ts)
- **免錄製內建即時手形辨識器（0 token，不佔用 5 詞槽）**：
  - **開箱即用基礎手勢（Starter TSL Signs）**：開鏡馬上可試比基礎常用手形（如 `我`［食指指胸前］、`你`［食指指鏡頭］、`好`［豎大拇指］、`OK`［拇食指成圈］、`等一下`［掌心朝前五指張開］、`謝謝`［手掌貼近下巴微前伸］），即時呈現 Live Transcribe 般的轉中文效果；若使用者在 5 詞槽自訂了動作，個人自訂槽與已載入詞庫優先權更高。
  - **台灣手語數字 `0–9` 模式**：依據 21 關節伸直狀態、指尖相對距離與掌心方向辨識（支援台灣常用 6「大拇指＋小指」、7/8/9 手形，並附手勢小圖卡提示）。
  - **英文手指拼字 `A–Z` 模式**：依靜態手指幾何特徵即時辨識常用英文字母，穩定停留 0.55 秒自動送入拼字緩衝區（可連拼成 `OK`、`WIFI`、`TAIPEI` 等英文單字或 `101` 等多位數字，再一鍵併入即時字幕串流）。
  - 使用者可一鍵切換鏡頭即時辨識模式：**「台灣手語（5 詞＋詞庫＋基礎）」**、**「數字 `0–9`」**、**「英文 `A–Z`」**，避免動態手語與靜態數字／拼字互相誤觸。

---

### 4. 三層漸進式 AI 組句與語音播放

#### [NEW] [src/lib/ai/tsl-rule-composer.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/ai/tsl-rule-composer.ts)
- **層 3（完全離線 0 token 規則引擎）**：針對台灣手語語序（主題優先、時間詞前置、挑眉→「…嗎？」、皺眉＋疑問詞→問句、搖頭→「不／沒有…」）與常見日常動詞、**中英數混排（如 `我要 2 杯 Coffee`、`101`）**組句，支援輸出語言：**繁體中文**、**English** 或 **中英雙語**，回傳主句、語法說明與 2 個替代口氣。

#### [NEW] [src/lib/ai/client-composer.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/ai/client-composer.ts)
- 統一的 `SentenceComposerAdapter` 路由器：
  1. 偵測瀏覽器環境能力（可選裝置端內建 AI 偵測，預設明確標示相容狀態與未來 Native Bridge 介面）。
  2. 呼叫 `/api/compose`（Gemini Flash），若 API Key 未設定或離線則無縫降級至 `tsl-rule-composer`。
  3. 顯示透明的來源標籤與 Token 消耗估算。

#### [NEW] [src/app/api/compose/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/compose/route.ts)
- 接收精簡 JSON（詞彙序列含中文／英文／數字＋NMM 標記＋輸出語言 `zh-TW` / `en` / `bilingual`），使用 `@google/genai` 呼叫 `gemini-2.5-flash-lite`（透過 JSON Structured Output 嚴格回傳 `{ sentence, englishSentence, grammarNote, alternatives }`），並回傳真實 `usageMetadata` Token 數。
- 若未設定 `GEMINI_API_KEY`，直接回傳 `tsl-rule-composer` 結果與 `mode: 'local_rule'`。

#### [NEW] [src/lib/speech/tts.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/speech/tts.ts)
- 封裝 Web Speech API（`speechSynthesis`）：依輸出語言自動挑選 `zh-TW`（支援中英數混讀）或 `en-US` 語音，處理 iOS Safari 需使用者點擊解鎖音訊與 `voiceschanged` 非同步載入問題，支援語速切換與停止播放。

---

### 5. REST API 路由（個人 5 詞槽、詞彙庫、投票與未來外部匯入）

#### [NEW] [src/app/api/slots/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/slots/route.ts) & [src/app/api/slots/[slotIndex]/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/slots/[slotIndex]/route.ts)
- `GET /api/slots`：讀取目前使用者的 5 個手語槽與信任資訊。
- `PUT /api/slots/[slotIndex]`（限制 `1..5`）：儲存／即時修改詞彙定義與正規化動作樣本（含動作有效性檢核）。
- `DELETE /api/slots/[slotIndex]`：清空該格位。

#### [NEW] [src/app/api/lexicon/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/lexicon/route.ts) & [src/app/api/lexicon/[id]/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/lexicon/[id]/route.ts)
- `GET /api/lexicon`：搜尋、篩選（分類、自然／文字手語、狀態）與分頁，附帶近義詞清單、加權票數與骨架重播向量。
- `POST /api/lexicon`：提案新增台灣手語詞彙（強制進入 `community_staging` 沙盒＋限流＋內容檢核）。
- `PATCH /api/lexicon/[id]`：即時修改（若是 `verified` 正式詞彙，需高信譽或存為修訂紀錄並寫入審計日誌）。

#### [NEW] [src/app/api/votes/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/votes/route.ts)
- `POST /api/votes`：對詞條或近義詞投「認同 / 近義支持 / 否定」，即時依貢獻者信譽加權計算，觸發 `evaluateEntryConsensus()` 自動升降級或進入爭議保護。
- `POST /api/lexicon/[id]/synonyms`：為詞彙新增近義詞提案。

#### [NEW] [src/app/api/ingestion/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/ingestion/route.ts) & [src/lib/ingestion/schema.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/lib/ingestion/schema.ts)
- 預留未來外部台灣手語網站（如教育／公益公開授權資源）來源管理與匯入 API。
- 支援將「影片骨架分析器」在前端從本地測試影片抽出的 24 幀正規化向量，以 `ExternalSignRecord` 格式批次匯入至 `community_staging` 沙盒。

#### [NEW] [src/app/api/audit/route.ts](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/api/audit/route.ts)
- 查詢防破壞審計日誌、詞彙狀態變更紀錄與貢獻者信任等級摘要。

---

### 6. 前端介面元件（跨裝置響應式＋即時互動）

#### [NEW] [src/app/layout.tsx](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/layout.tsx) & [src/app/globals.css](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/app/globals.css)
- 設定 `lang="zh-Hant-TW"`、`Noto Sans TC` + `Plus Jakarta Sans`、色票 Token、`text-autospace: normal;`、無障礙 `:focus-visible` 與 Skip Link。

#### [NEW] [src/components/SignStudio.tsx](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/components/SignStudio.tsx)
- **Live Transcribe 風格即時翻譯台主畫面**：
  - **鏡頭畫布與構圖引導框**：支援一鍵開啟「比手語轉文字」、前後鏡頭切換、鏡像翻轉、虛線「臉部＋雙手入鏡構圖引導框」、青瓷雙手骨架疊層、琥珀色非手控表情即時條（`挑眉`、`皺眉`、`微笑`、`點頭／搖頭`）。
  - **即時辨識模式切換列**：一鍵切換 `台灣手語` / `數字 0–9` / `英文 A–Z`，並提供「**即時自動翻譯（Auto Live Translate）**」與「**組句後自動朗讀**」開關，以及鏡頭下方高對比即時字幕條（比出即跳字）。
  - **我的 5 詞手語槽（Slots 1–5）**：清楚顯示 `已定義 X / 5`，詞彙支援中／英／數混合，每格可「錄製 2–3 次樣本」、「即時修改定義」、「一鍵發佈到社群詞庫」、「對連結詞彙投近義／否定票」、「直接點選加入即時串流列（無鏡頭測試也順暢）」。
  - **Live Transcribe 大字字幕串流區 ＋ AI 組句與播放說話面板**：即時顯示串流詞彙晶片與表情語氣（點擊任一詞彙可即時編輯定義或投票），提供輸出語言切換（`繁體中文` / `English` / `中英雙語`），按「AI 分析組句」（或停頓自動觸發）產出大字自然句子＋語法解析＋替代說法，按「播放說話」依語言朗讀，按「大字展示」開啟全螢幕高對比對話卡。

#### [NEW] [src/components/LexiconBoard.tsx](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/components/LexiconBoard.tsx)
- **台灣手語詞彙庫與社群投票**：
  - 搜尋、依語系（自然手語 / 教學文字手語）、分類與驗證狀態篩選。
  - 內嵌輕量 `<canvas>` **匿名骨架動作重播器（Skeleton Preview）**，直觀呈現動作軌跡。
  - 每個詞條直接操作「認同」、「投近義／新增近義詞」、「投否定（附原因）」、「加入我的 5 詞槽」與「修改提案」。

#### [NEW] [src/components/GovernanceAndIngest.tsx](file:///Users/kevin0531/Sites/ai_kev_all_115/ai_signlanguage_11512/src/components/GovernanceAndIngest.tsx)
- **防破壞安全面板與未來影片匯入原型**：
  - 呈現目前帳號信譽權重、沙盒共識規則、即時審計日誌。
  - 內建「**影片轉手語骨架分析器（Video-to-Landmark Prototype）**」：可選擇本地測試影片（`.mp4/.webm`），用瀏覽器端 MediaPipe 逐幀抽骨架特徵並預覽重播，一鍵送入沙盒詞庫——直接驗證需求 6 的未來爬蟲／匯入資料管線。

---

## Verification Plan

### Automated Tests
以 Vitest 撰寫並執行單元與整合測試（`pnpm test`）：
1. **骨架正規化、靜態英數手形與 DTW 比對測試**（`src/lib/sign/__tests__/sign-engine.test.ts`）：
   - 驗證不同距離／縮放下的肩膀正規化不變性。
   - 驗證相同手勢不同速度（12 幀 vs 30 幀）經重取樣與 DTW 後距離顯著小於不同手勢。
   - 驗證挑眉／搖頭 NMM 門檻判定正確。
   - 驗證台灣手語數字 `0–9` 與基礎英文字母手形分類器回傳正確。
2. **本地台灣手語規則組句測試**（`src/lib/ai/__tests__/composer.test.ts`）：
   - 驗證 `["你", "吃飯"] + 挑眉` 組成問句、`["我", "喝水"] + 搖頭` 組成否定句。
   - 驗證中英數混排（如 `["我", "要", "2", "Coffee"]`）與 `English` / `中英雙語` 輸出格式正確。
3. **防惡意破壞機制測試**（`src/lib/security/__tests__/anti-vandalism.test.ts`）：
   - 驗證同一使用者重複刷票不會疊加。
   - 驗證單一使用者投否定票無法直接下架 `verified` 詞彙；達 3 位以上獨立貢獻者共識才升級或進入 `disputed`。
   - 驗證速率限制、空動作雜訊攔截與亂碼詞條阻擋。
4. **TypeScript 型別與 Production Build 檢查**：
   - 執行 `pnpm tsc --noEmit` 與 `pnpm build` 確認零錯誤。

### Manual Verification
啟動本機伺服器（`pnpm dev`）後，於桌面與行動裝置 viewport 逐項驗證：
1. **5 詞槽錄製與上限保護**：錄製（或使用測試動作）建立第 1～5 個詞彙，確認第 5 個後顯示上限提示且可即時修改定義、重錄樣本與刪除。
2. **AI 組句與播放說話**：串接 2～4 個詞彙並附帶挑眉／搖頭語氣，確認能組出自然台灣中文句子、顯示 Token 用量，點擊「播放說話」可清晰朗讀 `zh-TW` 語音並開啟大字展示卡。
3. **即時投票與防破壞**：在詞彙庫新增詞條確認先落入「沙盒審核中」、投票近義詞與否定票，檢查審計日誌記錄完整，且連點刷票被限流攔截。
4. **未來匯入原型與無障礙檢查**：檢查影片轉骨架分析介面、鍵盤 Tab 導覽與原生 `<dialog>` Esc 關閉行為正常。
