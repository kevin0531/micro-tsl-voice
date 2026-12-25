# 微台灣手語｜手語轉文字、即時語音發聲

跨裝置（手機、平板、電腦）即時台灣手語、英文與數字翻譯發聲平台。

## 核心特色

- **端側 0 Token 即時辨識**：以 MediaPipe Hand + Face + Pose Landmarker 在瀏覽器即時分析手形、位置、動作與臉部非手控表情（挑眉／皺眉／搖頭／微笑），**不儲存任何影音與圖片檔**，僅保存純字符骨架參數。
- **相似手形自動組字**：支援 `0 ↔ O`、`2 ↔ V`、`3 / 6 ↔ W`、`9 ↔ F`、`1 ↔ I / L` 等數字與英文同形手勢自動脈絡組字（如 `L + 0 + 2 + E → love`、`1 + O + 1 → 101`）。
- **重複比 3 次自動清畫面**：支援為詞條（如「清除」）啟用特殊功能，在即時翻譯台重複比 3 次完後自動清空「翻譯句子與發聲」畫面，並附一鍵「清除」按鍵。
- **AI 組句與語音發聲**：整合 Gemini Flash 輕量組句與 0 Token 台灣手語語法規則備援，並透過 Web Speech API 支援繁體中文、英文與雙語語音播放及全螢幕大字展示。
- **詞庫治理與防破壞**：即時最高票排序、一般用戶新提案保留 7 天待管理員審查、詞庫管理員（Curator）權限與版本快照防竄改保護。

## 本機開發與啟動

```bash
pnpm install
pnpm dev
```

開啟 [http://localhost:3000](http://localhost:3000)。若要啟用 Gemini AI 組句與自訂管理員通行碼，可複製 `.env.example` 為 `.env.local` 並設定：

```env
GEMINI_API_KEY=your_key_here
CURATOR_PASSCODE=your_custom_passcode
```

## GitHub Pages 靜態建置

```bash
pnpm run export:snapshot
pnpm run build:pages
```

靜態版會自動載入純字符骨架快照並於瀏覽器端執行即時辨識、規則組句、語音發聲與 `localStorage` 暫存。
