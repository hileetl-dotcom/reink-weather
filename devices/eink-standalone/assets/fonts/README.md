# Standalone 繁體中文字型子集（OFL 1.1）

因 Kobo 系統內建中文字型（如 `ub_arudjingxihei.ttf`、`KBJ-UDKakugoPr6N-M.ttf`）採用專有 `QTE`/`QTD` 混淆格式（`SESSION-015` 實機驗證），`reink-standalone` 隨附精簡開源繁體中文字型子集，並透過 `config.json` 的 `device.fontPaths` 外部載入。

## 隨附檔案

- `NotoSansCJKtc-Subset-Medium.otf`（字重 500，約 1.3 MB）
- `NotoSansCJKtc-Subset-Bold.otf`（字重 700，約 1.3 MB）
- 來源字型：Google Noto Sans CJK TC（SIL Open Font License 1.1）
- 字元涵蓋範圍：
  - 可列印 ASCII（`U+0020..U+007E`）
  - 氣象與電子紙常用標點符號（`°`、`–`、`—`、`·`、`…`、`⚠`、`｜`、`：`、`（`、`）` 等）
  - Big5 第一字面常用繁體字（5,401 字）
  - 台灣 22 縣市與 368 鄉鎮市區全部字元、氣象預報描述、生活建議與冷開機緩衝介面字元

## 重新產生字型子集

需先安裝 `fonttools`（`pip install fonttools`）並備妥來源 `NotoSansCJKtc-{Medium,Bold}.otf`：

```bash
python3 devices/eink-standalone/scripts/build-font-subset.py \
  --medium /path/to/NotoSansCJKtc-Medium.otf \
  --bold /path/to/NotoSansCJKtc-Bold.otf
```

## 自訂側載字型

若您偏好在 Kobo 上使用個人自訂 `.ttf` / `.otf` 字型（例如存放在 `/mnt/onboard/fonts/`），只需修改 `config.json` 中的 `device.fontPaths` 陣列即可，`reink-standalone` 會自動偵測載入字型的字型家族名稱並優先套用。
