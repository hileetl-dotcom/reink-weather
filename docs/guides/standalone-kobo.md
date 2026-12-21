> **歷史歸檔說明**：本文件記錄舊版 Node.js 後端與 SSH 多裝置控管／佈署細節；目前 `reink-weather` 以裝置端 **Standalone**（`lipc` + `open-meteo` + `fbink`）為主，日常使用不需常駐後端或遠端 SSH 推送。
# Kobo / Kindle Standalone 無伺服器獨立運作指南（ADR-012）

**Standalone 模式**讓除役或閒置的 **Kobo** 與 **Kindle** 閱讀器完全脫離家用主機／樹莓派，**只需連上 Wi-Fi** 即可長期獨立運作：裝置端由**同一支統一靜態編譯的 Rust ARMv7 執行檔**（`devices/eink-standalone`，約 `3.1 MB`）直接抓取氣象預報、執行與伺服器端一致的 ADR-010 背書融合與 `smart_day` 聚焦、透過純 Rust `resvg` 於本機渲染高對比灰階 PNG，再交由 `FBInk` 全刷並進入硬體 RTC 深度休眠。

> 雙品牌實體機全閉環實測數據（純電池）：
> - **Kobo Clara 2E（FW 4.38.23852）**：本機算圖 `~0.95s`、`FBInk` 全刷 `0.15s`、峰值記憶體 `19.7 MiB`、RTC `mem` 深度休眠誤差 `0s`、冷重連 Wi-Fi `8s`、6 秒熱恢復原廠介面。
> - **Kindle Paperwhite 5（FW 5.19.2）**：本機 `1236×1648` 算圖 `~1.03s`、`FBInk -a -W GC16` 全刷 `0.15–0.18s`、峰值記憶體 `23.4 MiB`、RTC `mem` 深度休眠誤差 `0s`、`lipc wirelessEnable` 重連 Wi-Fi `7s`、插上 USB 即自動喚醒。

> **相容性與風險提醒**：上述實測數據僅代表特定機型與韌體版本之測試結果。不同代數或韌體之電子紙裝置在路徑、電源管理與驅動行為上可能存在差異；於其他機型使用前建議先完成資料備份，並透過 `preflight` 與 `trial`（安全試驗模式）逐步驗證。完整聲明請參閱 [README](../../README.md#適用範圍與免責聲明)。

---

## 1. 特色與安全設計（安全常駐預設模型）

- **零常駐伺服器、零 API Key 即可運作**：預設使用免金鑰的 **Open-Meteo**（支援台灣與全球自訂經緯度）；亦可選擇寫入 `CWA_API_KEY`，自動升級為台灣「CWA 主錨點 + Open-Meteo 背書融合」。
- **預設「安全常駐模式（重開即回原廠）」**：
  - Kobo 與 Kindle 預設皆以 `installAutostart: false` 佈署，**不安裝開機自啟、不修改開機流程以降低系統風險**——正常情況下長按電源鍵重開機即可回到原廠閱讀器介面。
  - **Kindle 強制鎖定安全常駐**：執行檔、字型與 `config.json` 隔離寫入 `/var/local/reink-weather`（與 USB 隨身碟 `/mnt/us` 分離，保護選填 `CWA_API_KEY`），日誌與旗標放於 `/mnt/us/reink-weather`，**絕不觸碰唯讀 rootfs**，亦不呼叫易造成 PW5 閃退的 `fbink -e`。
- **選用「安全試驗模式（Trial Mode）」**：
  - 適合首次於未知機型快速驗測純電池 RTC 深度休眠喚醒與刷屏：預設 `2` 輪、牆上時間上限 `10` 分鐘、輪間 `30` 秒，結束或超時後**會自動嘗試恢復原廠介面**並寫入 `trial-result.json`。
- **雙端唯讀環境檢測（Preflight）**：
  - 佈署前自動檢查本機端（ARMv7 ELF 標頭、字型子集、地區座標與金鑰）與裝置端（SSH、root、`armv7l`、`FBInk Image=Yes`、儲存空間、RTC `wakealarm`/`mem`；Kobo 額外檢核 `/dev/ntx_io`、`wpa_supplicant`、觸控節點與 `udev`；Kindle 額外檢核 `lipc-get-prop`、`initctl` 與 USB 喚醒感測）。
- **（Kobo 進階選配）非侵入式 `udev` 冷開機自啟與 30 秒抗幽靈觸控緩衝頁**：
  - 僅在 Kobo 顯式勾選「冷開機自動接管」或傳入 `--autostart` 時安裝 `/etc/udev/rules.d/99-reink-standalone.rules`（**零修改 `/etc/init.d/rcS`**）；若尚未通過安全試驗，MUI 後台會要求二次確認。
  - 僅於冷開機時顯示 30 秒緩衝畫面，需於退出鈕內以同一接觸點**持續長按滿 3 秒**才觸發退出，過濾幽靈觸控短脈衝與飄移雜訊。
- **USB 插電自動喚醒、行程熱同步（ADR-013）與一鍵安全還原**：
  - 純電池深度休眠中插上 USB 線，約 10 秒自動喚醒並重連 Wi-Fi（維持喚醒不睡回 `mem`）；可一鍵從本機 SQLite 推送最新預設地區與未來 14 天跨區行程至獨立 `schedule.json`（不觸碰含 `CWA_API_KEY` 之 `config.json`），並以 `SIGHUP` 於 2 秒內熱重載刷出跨區標題與行程徽章；拔線後自動斷網睡回休眠。
  - 裝置端內建兩項省電護欄：單輪顯示視窗最多抓取 **4 個不重複地點**（超出之較晚行程降級回退預設地區並記錄 `SCHEDULE_CAP`），且**同縣市 CWA `F-D0047`（及 `F-C0032-001`）單輪記憶體快取**，避免跨區重複下載。
  - 執行「安全還原（Restore）」時，會自動停用背景程式、移除自啟（Kobo）、**原子性抹除 `CWA_API_KEY` 並刪除 `schedule.json`**，再恢復原廠介面（Kobo 約 6–18 秒熱恢復 `nickel`；Kindle 約 30–60 秒重啟 `lab126_gui`）。

<p align="center">
  <img src="../assets/standalone-boot-guard-preview.png" alt="Kobo Standalone 冷開機 30 秒安全緩衝畫面預覽（倒數 25 秒）" width="720" />
  <br />
  <sub>冷開機 30 秒安全緩衝畫面（由 <code>reink-standalone --render-boot-guard</code> 本機實際渲染，示範倒數 25 秒狀態）：每 5 秒步進刷新、提供「長按 3 秒退出並還原」與「立即進入天氣模式」抗幽靈觸控按鈕</sub>
</p>

---

## 2. 事前準備

### 裝置端（Kindle）
1. 越獄並開啟 root 免密碼 SSH（USB `usbnet` 或 Wi-Fi），於本機 `~/.ssh/config` 設定別名（例如 `kindle-usb`、`kindle`）。
2. 先於原廠介面連上並記住目標 Wi-Fi，確認可連外網。
3. 確認已安裝完整版 **`FBInk`（`Image=Yes`）**（預設路徑 `/var/local/kmc/kindlehf/bin/fbink`，可在裝置設定或 `--fbink` 覆寫）。
4. 確認 `/var/local`（剩餘 ≥ 15 MB）與 `/mnt/us`（剩餘 ≥ 10 MB）皆可寫。

### 裝置端（Kobo）
1. 先於原廠介面連上目標 Wi-Fi 並確認可上網。
2. 開啟 root 免密碼 SSH，並於本機 `~/.ssh/config` 設定別名（例如 `kobo`）。
3. 若使用 Kobo 原生 `.kobo/ssh-enabled`，請確認 `/etc/ssh/initial_ssh_setup.sh` 末端已補上指令轉發（否則非互動 SSH 指令會被攔截）：
   ```sh
   if [ -n "$SSH_ORIGINAL_COMMAND" ]; then
     exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"
   fi
   ```
4. 安裝完整版 **`FBInk`（`Image=Yes`）** 於 `/usr/bin/fbink`（KFMon 內建之 `Image=No` 精簡版無法繪製 PNG）。

### 本機端（交叉編譯 ARMv7 執行檔）
`devices/eink-standalone` 採 100% 純 Rust 相依鏈（`ureq` + `rustls` + `webpki-roots` + `resvg`），可於 macOS／Linux **免 Docker、免外部 C 交叉編譯器**直接以 `rust-lld` 靜態編譯：

```bash
# 安裝 ARMv7 musl 編譯目標（只需執行一次）
rustup target add armv7-unknown-linux-musleabihf

# 編譯靜態 release 執行檔（輸出於 devices/eink-standalone/target/.../reink-standalone）
pnpm standalone:build
```

> 隨附之繁體中文字型子集（`NotoSansCJKtc-Subset-{Medium,Bold}.otf`，SIL OFL 1.1）已內建於 `devices/eink-standalone/assets/fonts/`，佈署時會以 SHA256 去重自動上傳，免手動搬運。

---

## 3. 操作流程（CLI 與 MUI 後台雙入口）

CLI（`scripts/standalone.mjs`）與 MUI 後台「電子紙裝置 → Kobo / Kindle → Standalone 獨立模式」共用同一套後端服務（`StandaloneDeployService`），檢查邏輯 100% 一致。

### 步驟一：雙端環境檢測（Preflight）

```bash
# Kobo（--driver 可省略，依 --host / --profile 自動推斷）
pnpm standalone:preflight -- --host kobo

# Kindle Paperwhite 5（透過 USB 或 Wi-Fi SSH）
pnpm standalone:preflight -- --driver kindle --host kindle-usb
```
或於 MUI 後台點擊 **「執行環境檢測」**，確認本機端與裝置端均無紅燈失敗項目。

### 步驟二：一鍵佈署「安全常駐模式」（預設，重開即回原廠）

```bash
# Kindle 安全常駐（零金鑰 Open-Meteo，預設每 30 分鐘更新、夜間 23:00–07:00 長休眠）
pnpm standalone:deploy -- --driver kindle --host kindle-usb --location tw-taipei-daan

# Kobo 安全常駐（寫入 .env 之 CWA_API_KEY 升級雙來源融合；加 --build 可自動編譯）
pnpm standalone:deploy -- --host kobo --build --location tw-taipei-daan --include-cwa-key

# 海外／非台灣地區（純 Open-Meteo 免金鑰）
pnpm standalone:deploy -- --driver kindle --host kindle-usb --lat 35.6812 --lon 139.7671 --name "東京車站"
```

啟動完成並確認螢幕刷出天氣畫面後，**直接拔除 USB 線**即可進入純電池 RTC 深度休眠長期獨立運作。

### 步驟三：日常同步預設地點與未來行程（Schedule Sync · ADR-013）

變更後台「主要預設地區」或新增／修改未來跨區行程後，不需重新佈署也不會觸碰 `config.json` 金鑰：

1. 若裝置正處於純電池深度休眠，插上 USB 線等待約 10 秒自動喚醒並連回 Wi-Fi。
2. 執行 CLI 一鍵同步（自動讀取本機 SQLite 主要預設地區與未來 14 天行程並送出 `SIGHUP` 即時重刷），或於 MUI 後台 Standalone 卡片點選 **「同步最新地點與行程」**：
   ```bash
   # Kobo（預設同步未來 14 天，上限 60 筆）
   pnpm standalone:sync-schedule -- --host kobo

   # Kindle Paperwhite 5（可自訂 --days 7|14|30 或 --location <id>）
   pnpm standalone:sync-schedule -- --driver kindle --host kindle-usb --days 14
   ```
3. 確認電子紙螢幕已即時熱重載顯示最新地區／跨區行程徽章後，拔除 USB 線即可恢復純電池 RTC 深度休眠。

### 步驟四（可選）：安全試驗模式與 Kobo 進階冷開機自啟

- **2 輪自動還原快速驗測（雙平台皆可用）**：
  ```bash
  pnpm standalone:deploy -- --driver kindle --host kindle-usb --mode trial --trial-cycles 2 --trial-interval 30
  pnpm standalone:status -- --driver kindle --host kindle-usb
  ```
- **（僅 Kobo 進階選配）啟用 `udev` 冷開機自動接管**：
  ```bash
  pnpm standalone:deploy -- --host kobo --autostart --location tw-taipei-daan --include-cwa-key
  ```
  > Kindle 採「安全常駐」設計、嚴禁寫入唯讀 rootfs，若對 Kindle 傳入 `--autostart` 將被拒絕。

### 步驟五：安全還原回原廠閱讀介面

隨時可透過以下任一方式還原（皆會停止背景程式、移除自啟、抹除 `CWA_API_KEY`、刪除 `schedule.json` 並恢復原生介面）：

1. **物理逃生門（安全常駐模式最直覺）**：正常情況下長按電源鍵重開機，即可回到原廠 Kindle／Kobo 介面。
2. **CLI 或 MUI 後台（同時抹除 `CWA_API_KEY`）**：
   - 若裝置正處於純電池深度休眠，先插上 USB 線等待約 10 秒讓裝置自動喚醒並連回 Wi-Fi，再執行：
     ```bash
     # Kobo（6–18 秒熱恢復 nickel）
     pnpm standalone:restore -- --host kobo
     # Kindle（30–60 秒恢復 lab126_gui）
     pnpm standalone:restore -- --driver kindle --host kindle-usb
     # 若欲連同整份 config.json 一併刪除，可加 --wipe-config
     ```
   - 或於 MUI 後台點擊 **「安全還原並清除金鑰」**。
3. **（僅 Kobo 啟用 `udev` 時）裝置端冷開機觸控**：重開機後於 30 秒緩衝頁持續長按「退出並還原」按鈕 3 秒，或透過 SSH 建立 `/mnt/onboard/.kobo/reink-restore`。

---

## 4. 裝置路徑配置與進階自訂

| 項目 | Kobo 路徑 | Kindle 路徑 |
| --- | --- | --- |
| 執行檔 | `/usr/local/reink-weather/bin/reink-standalone` | `/var/local/reink-weather/bin/reink-standalone` |
| 字型目錄 | `/usr/local/reink-weather/fonts/` | `/var/local/reink-weather/fonts/` |
| 設定檔 (`config.json`) | `/mnt/onboard/.adds/reink-weather/config.json` | `/var/local/reink-weather/config.json`（與 USB 分離） |
| 行程快照 (`schedule.json`) | `/mnt/onboard/.adds/reink-weather/schedule.json` | `/var/local/reink-weather/schedule.json`（與 USB 分離，還原時自動刪除） |
| 日誌／試驗報告／旗標 | `/mnt/onboard/.adds/reink-weather/`、`.kobo/reink-restore` | `/mnt/us/reink-weather/{standalone.log,trial-result.json,STOP,reink-restore}` |
| 冷開機自啟 | 選配 `/etc/udev/rules.d/99-reink-standalone.rules` | **不安裝**（保護唯讀 rootfs） |

- 格式範本見 [config.example.json](../../devices/eink-standalone/config.example.json)（Kobo）與 [config.kindle.example.json](../../devices/eink-standalone/config.kindle.example.json)（Kindle）。
- **自訂側載字型**：若偏好使用自己的 `.ttf`／`.otf` 字型，修改 `config.json` 的 `device.fontPaths` 陣列即可，`reink-standalone` 會自動偵測載入字型的家族名稱。
- 重新產生繁體字型子集的方式請見 [devices/eink-standalone/assets/fonts/README.md](../../devices/eink-standalone/assets/fonts/README.md)。
- 完整 CLI 參數可執行 `node scripts/standalone.mjs --help` 查詢；架構設計背景請參閱 [docs/03-standalone-mode-proposal.md](../03-standalone-mode-proposal.md)。
