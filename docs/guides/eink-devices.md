> **歷史歸檔說明**：本文件記錄舊版 Node.js 後端與 SSH 多裝置控管／佈署細節；目前 `reink-weather` 以裝置端 **Standalone**（`lipc` + `open-meteo` + `fbink`）為主，日常使用不需常駐後端或遠端 SSH 推送。
# 電子紙裝置使用與擴充指南（Kindle / Kobo / 自訂裝置）

本文件說明 `reink-weather` 如何管理多品牌電子紙顯示器（ADR-011），以及當你想支援新機型或自訂解析度時，**如何自行新增裝置描述與驅動**。

> 若想讓 Kobo 或 Kindle 脫離伺服器完全獨立運作，請直接參閱 [Kobo / Kindle Standalone 無伺服器指南](./standalone-kobo.md)。

---

## 1. 內建電子紙解析度規格

所有內建規格皆以**直式原生 Framebuffer 解析度（`portraitWidth × portraitHeight`）**定義；橫式預覽時會自動互換寬高，推圖至裝置時則自動旋轉回原生直式尺寸（向量 SVG 等比置中縮放，不失真）。

| Profile ID | 裝置名稱 | 原生解析度（直式） | 尺寸 / PPI | 適用機型 |
| --- | --- | --- | --- | --- |
| `kindle-pw5` | Kindle Paperwhite 5（預設） | `1236 × 1648` | 6.8" / 300 PPI | Kindle Paperwhite 11th Gen（實機驗證） |
| `kobo-clara-2e` | Kobo Clara 2E | `1072 × 1448` | 6.0" / 300 PPI | Kobo Clara 2E / Clara BW / Clara HD（Clara 2E 實機驗證） |
| `kobo-libra-2` | Kobo Libra 2 | `1264 × 1680` | 7.0" / 300 PPI | Kobo Libra 2 / Libra Colour / Kindle Oasis |
| `eink-6in-300` | 6" E-Ink (300 PPI) | `1072 × 1448` | 6.0" / 300 PPI | 通用 6 吋 300 PPI 電子紙（Kindle PW3/4/Basic 等） |
| `eink-8in-300` | 8" E-Ink (300 PPI) | `1440 × 1920` | 8.0" / 300 PPI | 通用 8 吋 300 PPI 電子紙（Kobo Sage / Forma 等） |
| `custom` | 自訂尺寸 | `400..3000` | 自訂 | 任何非內建解析度的電子紙閱讀器或桌邊電子紙相框 |

亦可隨時呼叫 `GET /api/render/profiles` 取得目前系統支援的完整規格清單。

---

## 2. 支援的驅動與裝置事前準備

| 驅動類型 (`driver`) | SSH 控制／推圖 | 無線 RTC Pull | 前光／色溫 | 恢復原廠介面 | 獨立無伺服器 (Standalone) |
| --- | :---: | :---: | :---: | :---: | :---: |
| `kindle` | ✅ | ✅ | 前光 `0–24` | 還原框架（30–60 秒） | ✅ 安全常駐（零改動系統、重開即回原廠，詳見 [Standalone 指南](./standalone-kobo.md)） |
| `kobo` | ✅ | ✅ | 前光 `0–100` + 色溫 `0–10` | **6 秒免重開機熱恢復** | ✅ 安全常駐＋選配 `udev` 自啟（詳見 [Standalone 指南](./standalone-kobo.md)） |
| `generic-pull` | — | 專屬 URL 拉圖 | — | — | — |

### SSH 連線與主機設定（Kindle / Kobo）

1. **建立免密碼 SSH 別名**：於本機 `~/.ssh/config` 設定主機別名（例如 `kindle-usb`、`kindle`、`kobo`、`kobo-clara2e`），MUI 後台「電子紙裝置」分頁會自動讀取 `~/.ssh/config` 作為輸入建議，且每台裝置可分別設定 USB 與 Wi-Fi 兩組連線位址。
2. **安全白名單**：預設允許自由輸入通過安全字元檢查的 SSH alias／IP；若部署於共用區網，建議於 `.env` 設定 `EINK_ALLOWED_HOSTS` 限定允許的主機，或以 `EINK_CONTROL_ENABLED=false` 全面停用 SSH 控制端點。
3. **裝置端 `FBInk`**：
   - **Kindle**：需越獄並安裝支援影像繪製之 `FBInk`（預設路徑 `/var/local/kmc/kindlehf/bin/fbink`，可在裝置設定調整）。
   - **Kobo**：
     - 需安裝完整版 **`FBInk`（`Image=Yes`）**（注意：KFMon 內建版本為 `Image=No` 精簡版，無法直接繪製 PNG）。
     - 若使用 Kobo 原生 `.kobo/ssh-enabled` 開啟 SSH，系統預設的 `/etc/ssh/initial_ssh_setup.sh` 會忽略非互動式遠端指令 `$SSH_ORIGINAL_COMMAND`；請於該檔末端補上：
       ```sh
       if [ -n "$SSH_ORIGINAL_COMMAND" ]; then
         exec /bin/sh -c "$SSH_ORIGINAL_COMMAND"
       fi
       ```

---

## 3. 如何自行新增裝置描述（由淺入深三層級）

依據你的使用需求，有**三種層級**可以新增未列出的電子紙裝置——多數情境完全不需要改動程式碼：

### 層級一：免改程式 — 直接透過後台或 API 新增自訂裝置（推薦）

只要你的裝置符合以下任一情境，直接在 MUI 後台 **「電子紙裝置 → 新增裝置」**（或呼叫 `POST /api/eink/devices`）即可完成：

- **同品牌不同解析度（例如 Kindle Oasis、Kindle Basic、Kobo Sage、Kobo Elipsa）**：
  - 選擇既有驅動（`kindle` 或 `kobo`），在「解析度規格」選取最接近的內建規格，或選擇 **`custom`（自訂尺寸）** 並填入該裝置的**直式原生寬度與高度**（範圍 `400`–`3000 px`）。
- **其他品牌電子紙（Boox、PocketBook、ESP32 / 樹莓派電子紙螢幕、自寫拉圖腳本）**：
  - 選擇 **`generic-pull`（通用純網址）** 驅動搭配內建或 `custom` 尺寸。
  - 後台會自動產生該裝置專屬拉圖 URL，例如：
    ```text
    http://<server-ip>:3000/api/render/eink.png?deviceId=<your-device-id>&orientation=landscape-right
    ```
  - 也可不先建裝置，直接於 URL 指定臨時尺寸與方向：
    ```text
    http://<server-ip>:3000/api/render/eink.png?width=1404&height=1872&orientation=portrait&preview=1
    ```

### 層級二：新增「內建解析度規格（Profile）」（適合提交 PR 共享常用機型）

若希望某台常見機型直接出現在後台下拉選單與 `GET /api/render/profiles` 中，只需修改 `packages/shared` 內的 **2 個檔案**：

1. **註冊 Profile ID** — 編輯 `packages/shared/src/schemas.ts`：
   ```ts
   export const EINK_DEVICE_PROFILE_IDS = [
     'kindle-pw5',
     'kobo-clara-2e',
     'kobo-libra-2',
     'eink-6in-300',
     'eink-8in-300',
     'kobo-elipsa-2e', // ← 新增 Profile ID（小寫 kebab-case）
   ] as const;
   ```

2. **填入原生規格描述** — 編輯 `packages/shared/src/eink-profiles.ts` 的 `EINK_DEVICE_PROFILES`：
   ```ts
   {
     id: 'kobo-elipsa-2e',
     label: 'Kobo Elipsa 2E',
     brand: 'kobo', // 'kindle' | 'kobo' | 'generic'
     portraitWidth: 1404,
     portraitHeight: 1872,
     ppi: 227,
     screenInches: 10.3,
     description: 'Kobo Elipsa 2E (10.3", 1404×1872, 227 PPI)',
   },
   ```

3. **驗證**：
   ```bash
   pnpm typecheck
   pnpm test
   ```
   向量渲染層（`apps/api/src/render/`）會自動依據 `portraitWidth × portraitHeight` 等比縮放置中並處理橫／直式旋轉，無需另外撰寫排版程式；MUI 後台也會自動透過 `GET /api/render/profiles` 載入新規格。

### 層級三：新增「新品牌／硬體驅動（`EinkDeviceDriver`）」（進階開發）

若要讓系統支援透過 SSH 遠端控制新品牌裝置（例如 PocketBook 或其他 Linux 電子紙裝置），請依照 ADR-011 驅動抽象實作：

1. **宣告驅動類型與能力旗標（`packages/shared`）**：
   - 在 `packages/shared/src/schemas.ts` 的 `EINK_DEVICE_DRIVERS` 加入新驅動名稱。
   - 在 `packages/shared/src/eink-profiles.ts` 的 `getDefaultProfileForDriver()` 與 `getEinkDriverCapabilities()` 設定預設規格與支援能力（如 `canPush`、`canPullDeploy`、`canHotRestore`、`canFrontlight`、`canWarmth`、`canStandaloneDeploy`、`canStandaloneAutostart`）。
   - MUI 後台（`apps/web/src/views/EinkDevicesView.tsx`）會完全依據 `capabilities` 自動隱藏或呈現對應控制按鈕與亮度滑桿。

2. **實作 `EinkDeviceDriver` 介面（`apps/api/src/services/eink/`）**：
   - 參考 `apps/api/src/services/eink/eink-driver.ts` 定義的介面，新增 `<brand>-driver.ts`（可對照 `kindle-driver.ts` 與 `kobo-driver.ts`），實作：
     - `getStatus(ctx)`：讀取電量、電源、前光、UI 狀態
     - `pushPng(ctx, png, options)`：喚醒並透過 `FBInk` 或該平台繪圖工具刷屏
     - `enterKiosk(ctx, options)` / `restore(ctx)`：停用原生閱讀器 UI 與恢復流程
     - `setLight(ctx, options)`：調整前光亮度（與色溫）
     - `startPullMode(ctx, config)` / `stopPullModeImmediate(ctx)`：部署或停止裝置端無線 RTC Pull 腳本

3. **註冊驅動並補齊測試**：
   - 於 `apps/api/src/services/eink/index.ts` 匯出，並在 `apps/api/src/services/eink/eink-device-controller.ts` 的 `this.drivers` 對照表註冊實例。
   - 建議補齊對應單元測試（參考 `apps/api/tests/eink-devices.test.ts`）並記錄實機硬體探測要點（Framebuffer 寬高與位元深度、看門狗／GUI 行程停用順序、前光 sysfs 路徑、Wi-Fi 斷電方式與 RTC `wakealarm` 喚醒實測）。

---

## 4. 相關文件

- [Kobo / Kindle Standalone 無伺服器獨立運作指南](./standalone-kobo.md)
- [部署指引、環境變數與 API 端點參考](./deployment-and-reference.md)
- [系統設計決策與 ADR（含 ADR-011）](../00-discussion-draft.md)
