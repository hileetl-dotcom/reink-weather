# 電子紙「Standalone 無伺服器獨立運作模式」評估計畫（Proposal）

> 狀態：`Hardware Feasible（SESSION-015 硬體前置全數通過，待決議與多裝置管理之實作先後順序後立項為 ADR）`  
> 建立日期：2026-12-14  
> 相關文件：[需求定案與 ADR](./00-discussion-draft.md)｜[系統架構設計](./01-architecture-draft.md)｜[里程碑與規劃](./02-roadmap-and-sessions.md)

---

## 1. 背景與產品定位

目前 `reink-weather` 已建立 **Server-backed** 運作模式（由家用主機／NAS／開發機運行 `apps/api`，再由電子紙透過 USB Push 或區網 Pull 拉取渲染好的 PNG）。

然而對於多數想把閒置 Kobo／Kindle 改造成桌邊天氣看板的自架與開源使用者而言，**「必須維持一台 24 小時開機的伺服器」仍是最大門檻**；同時對出差、辦公室或無常駐主機環境，閱讀器若能脫離主機獨立運作，實用性將大幅提升。

因此本提案評估在既有架構上擴充**第三種裝置運作模式 —— Standalone（Serverless 獨立運作模式）**：

| 運作模式 | 依賴自家伺服器 | 支援行程／後台即時調整 | 典型使用情境 |
| --- | --- | --- | --- |
| **Push 模式** | 是（USB / SSH 主動推圖） | 是 | 開發除錯、固定插電桌邊機 |
| **Pull 模式（Server-backed）** | 是（區網定時拉圖） | 是 | 家中有 NAS／樹莓派，需多裝置控管與行程天氣 |
| **Standalone 模式（本提案）** | **否（僅需 Wi-Fi）** | 否（佈署時寫入設定） | **零常駐伺服器**、辦公室／書房／出差獨立桌邊天氣看板 |

---

## 2. 目標使用者體驗（理想閉環）

1. **一鍵自動安裝與設定寫入（透過 MUI 後台或 CLI）**：
   - 使用者在電腦端設定目標地區（縣市／鄉鎮或經緯度）、更新頻率、夜間長休眠時段、顯示方向與選填的 `CWA_API_KEY`。
   - 透過 SSH（或未來 USB 安裝包）自動將單一靜態執行檔、設定檔（含 Key）、字型資源與開機自啟設定佈署至電子紙裝置。
2. **斷線獨立運作與開機自動接管**：
   - 拔線或關閉電腦後，裝置只要連上 Wi-Fi 即可獨立抓預報、本機合成並刷新電子紙，再進入 RTC 深度休眠。
   - **斷電／冷開機後自動啟動**，不需手動進系統重啟服務。
3. **30 秒開機倒數緩衝與安全 Restore 介面（防誤觸、防變磚）**：
   - **僅於冷開機（Cold Boot）自啟時**進入 30 秒啟動緩衝畫面（日常 RTC 深度休眠喚醒更新天氣時直接靜默刷屏並睡回，不浪費 30 秒電力）：
     - 顯示 30 秒倒數（採低頻步進刷新如每 5 秒或進度條，避免電子紙高頻閃爍）。
     - **「長按 3 秒退出並 Restore」按鈕**：必須於按鈕區域內持續按住滿 3 秒才觸發（**避開短脈衝幽靈觸控誤觸**），觸發後自動停用開機自啟並還原回原廠原生閱讀介面（`nickel`）。
     - **「立即進入獨立模式」按鈕**：不需等滿 30 秒，可立即進入 Standalone 天氣運作流程（可視需求加輕量防誤觸確認）。
     - **30 秒倒數歸零（無操作）**：自動進入 Standalone 獨立天氣模式。
   - **無觸控備援逃生門**（針對嚴重幽靈觸控或完全停用觸控的機台）：
     - 透過 USB 掛載放入旗標檔（例如 `.kobo/reink-restore`）開機自動還原，或透過後台／SSH 一鍵 Restore。
     - 執行完整解除安裝／Restore 時，**同步清除裝置內儲存的 `CWA_API_KEY` 與設定檔**，避免裝置轉手時外洩金鑰。

### 啟動與還原流程概念圖

```mermaid
flowchart TD
    Boot["裝置開機 / 喚醒"] --> WakeType{"喚醒類型?"}
    WakeType -- "RTC 休眠定時喚醒" --> Fetch["靜默連網抓預報 -> 本機融合渲染 -> FBInk 刷屏"]
    Fetch --> Sleep["計算下次喚醒時間 -> RTC 深度休眠"]

    WakeType -- "冷開機 / 斷電重啟" --> FlagCheck{"偵測到 .kobo/reink-restore 旗標?"}
    FlagCheck -- "是" --> DoRestore["自動停用自啟並 Restore 原生介面"]
    FlagCheck -- "否" --> Guard["顯示 30 秒倒數緩衝介面"]

    Guard --> Action{"使用者操作?"}
    Action -- "長按退出鈕滿 3 秒" --> DoRestore
    Action -- "點擊立即進入鈕" --> Fetch
    Action -- "倒數 30 秒歸零" --> Fetch
```

---

## 3. 技術架構評估（Rust 單一靜態執行檔方案）

以 Kobo Clara 2E（ARMv7 1GHz / 512MB RAM / 16GB 儲存）為代表目標裝置，評估採用 **Rust** 開發輕量獨立代理程式（例如於 Monorepo 新增 `devices/eink-standalone/` crate）：

| 評估面向 | 設計方案 | 優勢與取捨 |
| --- | --- | --- |
| **編譯目標與相依** | `armv7-unknown-linux-musleabihf` 靜態連結單一執行檔 | 零外部動態函式庫相依，完全避開裝置舊版 `glibc` 相容問題；預期執行檔 2–5 MB、執行期記憶體 < 15 MB、毫秒級啟動。 |
| **HTTPS / TLS 憑證** | `ureq`（或 `reqwest`）+ `rustls` + `webpki-roots` | 將 Mozilla 根憑證內嵌進執行檔，100% 免疫閱讀器系統 OpenSSL／CA 過舊導致無法連 CWA／Open-Meteo 的問題。 |
| **氣象來源與零 Key 支援** | 複用 ADR-010 策略：Open-Meteo（免 Key）+ CWA（選填 `CWA_API_KEY`） | **零 Key 即可開箱運行**（純 Open-Meteo，且天然支援海外經緯度）；寫入 `CWA_API_KEY` 後自動升級為台灣 CWA 主錨點 + Open-Meteo 背書融合。 |
| **本機渲染與中文字型** | 本機透過 `resvg` / `tiny-skia` 繪製 PNG 或緩衝，再透過 `FBInk` 刷屏 | 優先評估複用 Kobo 系統內建中文字型；若需跨機型一致，則打包精簡繁體字型子集（約 1–2 MB）。由 `FBInk` 處理機型波形、旋轉與防殘影。 |
| **緩衝畫面觸控判定** | 30 秒緩衝頁直接讀取 `/dev/input/eventX`（Linux `evdev`） | 以接觸槽（`ABS_MT_TRACKING_ID`）與時間戳驗證「持續停留在退出鈕區域 >= 3 秒」；短脈衝、飄移點與按鈕外誤觸皆直接忽略。 |
| **開機自啟安全性** | 優先採用 Kobo `udev` 規則或非侵入式啟動掛載 | **避免直接修改 `/etc/init.d/rcS`**，降低韌體更新覆蓋或腳本錯誤導致無法開機的風險。 |
| **TS / Rust 邏輯對齊** | 將台灣 368 鄉鎮對照表與 ADR-010 脫敏測試 Fixture 抽為共用 JSON | Rust 僅實作精簡核心（讀設定 → 抓預報 → 融合 → 渲染 → 休眠），不含後台 CRUD 與行程系統，透過共用 Fixture 確保兩端融合結果一致。 |
| **金鑰存放位置** | 存於非根目錄專屬設定區（如 `/mnt/onboard/.adds/reink-weather/config.json` 或系統保護區） | 避免 USB 掛載根目錄直接裸露金鑰，且 Restore／解除安裝時提供抹除選項。 |

---

## 4. 本次延伸討論備忘（附帶收斂）

為保留完整脈絡，一併記錄本次接機前討論的兩項周邊評估結論：

1. **Google Calendar 整合（維持低優先 opt-in）**：
   - 授權面向：Google 無單純私密靜態 API Token；實務上以 **私有 iCal (`.ics`) URL** 最輕量且相容區網／Apple／Outlook，OAuth 2.0 則受限於自架 GCP 門檻、Testing 模式 7 天過期與區網 IP Redirect URI 限制。
   - 效益與解析邊界：日常同區移動或未填地點欄時整合效益接近 0；現有本地規則（[location-lookup.ts](../packages/core/src/schedule/location-lookup.ts)）對 Google Maps 自動補全中文地址命中率高，但對純地標／簡稱／英文地址／只寫在標題等情境會保守回退預設地區。
   - 結論：不急於排入近期里程碑，保留於 Phase 5+ 選配清單。
2. **Kobo 幽靈觸控落點分析與原生介面過濾可能性（探索性質）**：
   - 可先於 SSH 旁聽 `/dev/input/eventX` 蒐集座標與持續時間分佈（熱區圖），判斷屬局部壞點、短脈衝雜訊或整片飄移。
   - 若未來有需求留在原廠 `nickel` 介面讀正版 Kobo 書籍並避開壞點，技術上可透過 `NickelHook` / `LD_PRELOAD` 攔截 `evdev` `read()` 實作區域排除或長按防抖（以完整接觸生命週期為單位）。

---

## 5. SESSION-015 實機探測追加檢核結果（全數通過）

已於 Kobo Clara 2E（`N506` / `goldfinch` / Mark 10、韌體 `4.38.23852`）完成全部 4 項 Standalone 硬體前置實測（完整數據詳見 [SESSION-015 Handoff](./handoff/SESSION-015-kobo-hardware-probe-and-adr.md)）：

- [x] **CPU 架構與靜態執行檔驗證（Pass）**：實機為 `Linux 4.1.15 armv7l`、`glibc 2.11.1`、`495 MB RAM`（可用 `366 MB`）、`/mnt/onboard` 剩餘 `13.6 GB`。於 macOS 直接透過 `rustc --target armv7-unknown-linux-musleabihf -C linker=rust-lld`（免 Docker、免外部 C cross-compiler）編譯出 `345 KB` 靜態執行檔 `ntx-io`，於 Clara 2E 原生零相依執行成功並實測 `ioctl(/dev/ntx_io, 208, 0/1)` 控制 Wi-Fi 晶片電源。
- [x] **系統內建中文字型清點（Pass — 確認需自帶開源字型）**：實機 `/usr/local/Trolltech/QtEmbedded-4.6.2-arm/lib/fonts/` 內建之 `ub_arudjingxihei.ttf`、`KBJ-UDKakugoPr6N-M.ttf` 等檔案標頭皆為 Kobo `QTE`/`QTD` 混淆格式（`51 54 45 9e`），無法由標準字型引擎直接載入；定案 Standalone 模式須打包精簡開源繁體字型（如 Noto Sans TC 子集約 1–2 MB），同時可跨 Kobo / Kindle 保持一致畫質且零授權疑慮。
- [x] **觸控裝置與幽靈觸控取樣（Pass）**：觸控節點為 `/dev/input/event1`（`fts_ts`，`PROP=2`、`EV=b`、`ABS=6618000 0`），`FBInk -e` 直接提供精確座標轉換旗標（`touchSwapAxes=1`、`touchMirrorX=1`、`touchMirrorY=0`）。靜置 10 秒取樣為 `0 bytes`（屬間歇發作而非持續洗頻），且 15 秒 `mem` 深度休眠期間 `fts_ts` 中斷維持 `519 → 519`（核心未註冊為 PM wakeup source），確認**幽靈觸控不會中斷休眠，3 秒長按退出鈕可行**。
- [x] **安全開機自啟與無網逃生門探測（Pass）**：確認 `/etc/udev/rules.d/` 乾淨啟用且 `rcS` 執行 `udevadm trigger`，可比照 NiLuJe `99-kfmon.rules`（`KERNEL=="loop0"`）採非侵入式 `udev` 規則掛載開機自啟（零修改 `/etc/init.d/rcS`）。且 RTC `mem` 休眠喚醒會直接自執行中程序之 `echo mem > /sys/power/state` 返回、不會重新觸發 `udev` 開機鉤子，天然可 100% 精準區分冷開機（顯示 30 秒倒數）與 RTC 喚醒（靜默刷屏）。

---

## 6. 後續決策點（SESSION-015 完成後）

待上述實機探測取得數據後，再決議：
1. 是否將 Standalone 模式正式定案為新 ADR，並確認先打通 **Server-backed 多裝置管理** 還是 **Rust Standalone MVP**（或並行）。
2. 是否將同一套 Rust Standalone 代理架構延伸支援至 Kindle Paperwhite 5（共核心、僅驅動腳本／硬體抽象分叉）。
