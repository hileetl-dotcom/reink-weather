# Kobo Standalone 無伺服器獨立運作指南（ADR-012）

**Standalone 模式**讓除役或閒置的 Kobo 閱讀器完全脫離家用主機／樹莓派，**只需連上 Wi-Fi** 即可長期獨立運作：裝置端由單一靜態編譯的 Rust ARMv7 執行檔（`devices/eink-standalone`，約 `3.1 MB`）直接抓取氣象預報、執行與伺服器端一致的 ADR-010 背書融合與 `smart_day` 聚焦、透過純 Rust `resvg` 於本機渲染高對比灰階 PNG，再交由 `FBInk` 全刷並進入硬體 RTC 深度休眠。

> 已於實體 **Kobo Clara 2E（FW 4.38.23852，純電池）**完成全閉環實測：本機算圖約 `0.95s`、`FBInk` 全刷 `0.15s`、峰值記憶體約 `19.7 MiB`、RTC `mem` 深度休眠誤差 `0s`、冷重連 Wi-Fi 約 `8s`。

---

## 1. 特色與安全設計（防變磚機制）

- **零常駐伺服器、零 API Key 即可運作**：預設使用免金鑰的 **Open-Meteo**（支援台灣與全球自訂經緯度）；亦可選擇寫入 `CWA_API_KEY`，自動升級為台灣「CWA 主錨點 + Open-Meteo 背書融合」。
- **雙端唯讀環境檢測（Preflight）**：佈署前自動檢查本機端（ARMv7 ELF 標頭、字型子集、`udev` 範本、地區座標）與 Kobo 裝置端（SSH 指令轉發、root、`armv7l`、`FBInk Image=Yes`、磁碟剩餘空間、RTC `wakealarm`/`mem`、`/dev/ntx_io`、Wi-Fi 設定、觸控節點與 `udev` 目錄）。
- **預設「防變磚安全試驗模式（Trial Mode）」**：
  - 首次佈署預設採 `--mode trial`（預設 `2` 輪、牆上時間上限 `10` 分鐘、輪間 `30` 秒）。
  - **硬性保證不安裝 `udev` 開機自啟**，且強制於試驗結束、超時或連續失敗後**自動 6 秒熱恢復原廠閱讀介面（`nickel`）與 Wi-Fi**，同時寫入 `trial-result.json` 供後台／CLI 確認通過紀錄。
  - MUI 後台在尚未偵測到試驗通過紀錄前切換「正式常駐模式」會跳出二次確認警示。
- **非侵入式冷開機自啟與 30 秒抗幽靈觸控緩衝頁**：
  - 正式模式僅透過 `/etc/udev/rules.d/99-reink-standalone.rules` 觸發自啟，**零修改 `/etc/init.d/rcS`**。
  - 僅在「冷開機／斷電重啟」時顯示 30 秒緩衝畫面（日常 RTC 休眠喚醒直接靜默刷屏省電）；需在退出鈕內以同一接觸點**持續長按滿 3 秒**才觸發退出，過濾幽靈觸控短脈衝與飄移雜訊。
- **USB 插電自動喚醒與多重逃生門**：
  - 純電池深度休眠中插上 USB 線，約 10 秒自動喚醒並重連 Wi-Fi，方便隨時透過後台或 SSH 連線操作或還原（拔線後自動斷網睡回休眠）。
  - 執行「安全還原（Restore）」時，會自動移除 `udev` 規則、**原子性抹除裝置內之 `CWA_API_KEY`**，並於 6 秒內熱恢復原廠介面與 Wi-Fi。

<p align="center">
  <img src="../assets/standalone-boot-guard-preview.png" alt="Kobo Standalone 冷開機 30 秒安全緩衝畫面預覽（倒數 25 秒）" width="720" />
  <br />
  <sub>冷開機 30 秒安全緩衝畫面（由 <code>reink-standalone --render-boot-guard</code> 本機實際渲染，示範倒數 25 秒狀態）：每 5 秒步進刷新、提供「長按 3 秒退出並還原」與「立即進入天氣模式」抗幽靈觸控按鈕</sub>
</p>

---

## 2. 事前準備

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

CLI（`scripts/standalone.mjs`）與 MUI 後台「電子紙裝置 → Kobo → Standalone 獨立模式」共用同一套後端服務（`StandaloneDeployService`），檢查邏輯 100% 一致。

### 步驟一：雙端環境檢測（Preflight）

```bash
# CLI（--host 預設讀取 KOBO_SSH_HOST 或 kobo）
pnpm standalone:preflight -- --host kobo
```
或於 MUI 後台點擊 **「執行環境檢測」**，確認本機端與裝置端均無紅燈失敗項目。

### 步驟二：啟動防變磚安全試驗模式（建議首次必跑）

```bash
# 預設 --mode trial：2 輪 / 最長 10 分鐘 / 間隔 30 秒，不裝 udev 且必定自動還原
pnpm standalone:deploy -- --host kobo --location tw-taipei-daan

# 若尚未編譯執行檔，可加上 --build 自動編譯；若要同時啟用 CWA 台灣主錨點，加上 --include-cwa-key
pnpm standalone:deploy -- --host kobo --build --location tw-taipei-daan --include-cwa-key

# 海外／非台灣地區（純 Open-Meteo 免金鑰）
pnpm standalone:deploy -- --host kobo --lat 35.6812 --lon 139.7671 --name "東京車站"
```

啟動後**拔除 USB 線**，觀察 Kobo 完成 2 輪刷屏與純電池 RTC 深度休眠喚醒，並自動熱恢復原廠介面。接著確認試驗結果：

```bash
pnpm standalone:status -- --host kobo
```

### 步驟三：切換正式常駐模式

確認安全試驗通過後，即可佈署為正式常駐（自動安裝 `udev` 冷開機 30 秒緩衝自啟，預設每 30 分鐘更新、夜間 `23:00–07:00` 長休眠）：

```bash
pnpm standalone:deploy -- --host kobo --mode production --location tw-taipei-daan --include-cwa-key
```

### 步驟四：安全還原回原廠閱讀介面

隨時可透過以下任一方式還原（皆會停用 `udev` 自啟、抹除 `CWA_API_KEY` 並熱恢復 `nickel` 與 Wi-Fi）：

1. **CLI 或 MUI 後台（最方便）**：
   - 若裝置正處於純電池深度休眠，先插上 USB 線等待約 10 秒讓裝置自動喚醒並連回 Wi-Fi，再執行：
     ```bash
     pnpm standalone:restore -- --host kobo
     # 若欲連同整份 config.json 一併刪除，可加 --wipe-config
     ```
   - 或於 MUI 後台點擊 **「安全還原並清除金鑰」**。
2. **裝置端冷開機觸控**：長按電源鍵重開機，於 30 秒緩衝頁持續長按「退出並還原」按鈕 3 秒。
3. **旗標檔逃生門**：透過 SSH 建立 `/mnt/onboard/.kobo/reink-restore` 後重開機（注意：`nickel` 停用期間插 USB 線不會自動掛載電腦磁碟機，建議優先使用方式 1 或 2）。

---

## 4. 進階自訂（字型與設定檔）

- 設定檔位置（裝置端）：`/mnt/onboard/.adds/reink-weather/config.json`（格式範本見 [devices/eink-standalone/config.example.json](../../devices/eink-standalone/config.example.json)）。
- **自訂側載字型**：若偏好使用自己的 `.ttf`／`.otf` 字型（如放在 `/mnt/onboard/fonts/`），修改 `config.json` 的 `device.fontPaths` 陣列即可，`reink-standalone` 會自動偵測載入字型的家族名稱。
- 重新產生繁體字型子集的方式請見 [devices/eink-standalone/assets/fonts/README.md](../../devices/eink-standalone/assets/fonts/README.md)。
- 完整 CLI 參數可執行 `node scripts/standalone.mjs --help` 查詢；架構設計背景請參閱 [docs/03-standalone-mode-proposal.md](../03-standalone-mode-proposal.md)。
