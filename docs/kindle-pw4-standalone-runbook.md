# Kindle PW4 Standalone 安全常駐模式維護小抄

- 裝置：Kindle PW4（`192.168.50.109`，SSH `root`）
- 模式：Safe Resident Mode（唯讀 rootfs、零金鑰 Open-Meteo、每 30 分鐘喚醒）
- 畫面：新北市蘆洲區（`tw-new-taipei-luzhou`）、`portrait`、18 小時預報

## 日常維護指令

| 用途 | PowerShell 指令 | 備註 |
| :--- | :--- | :--- |
| 同步地區／行程並熱重載 | `pnpm standalone:sync-schedule -- --driver kindle --host 192.168.50.109` | 送出 `SIGHUP` 即時重刷，不需重佈署 |
| 重新佈署（跳過 build） | `pnpm standalone:deploy -- --driver kindle --host 192.168.50.109 --orientation portrait --hours 18` | 本機無 `cargo`，勿串 `standalone:build` |
| 安全還原原廠介面 | `pnpm standalone:restore -- --driver kindle --host 192.168.50.109` | 清除金鑰與行程快照，約 30–60 秒恢復 |
| 緊急回原廠 | 長按電源鍵重開機 | 不改動唯讀 rootfs，重開即 100% 回原廠 |

## 快速排障流程

1. **先判休眠逾時或真斷線**：按一下電源鍵喚醒並等約 15–20 秒，再執行：
   `ping -n 3 192.168.50.109; Test-NetConnection -ComputerName 192.168.50.109 -Port 22`
2. **查背景程序與 RTC 喚醒時間**：
   `ssh -o ConnectTimeout=8 root@192.168.50.109 "ps | grep reink; cat /sys/class/rtc/rtc0/wakealarm; date"`
3. **查 Wi-Fi 狀態與對外解析**：
   `ssh -o ConnectTimeout=8 root@192.168.50.109 "lipc-get-prop com.lab126.wifid cmState; ping -c 2 -W 2 1.1.1.1; nslookup api.open-meteo.com 2>&1 || true"`
4. **還原後重佈署（避免連擊）**：`restore` 後等約 60 秒讓 `lab126_gui` 與舊程序收尾，再跑 `deploy`。

## 本機環境地雷提醒

- **不要跑 `pnpm standalone:build`**：Windows 主機未安裝 Rust／`cargo`，會固定以 exit code 1 失敗，但不影響佈署。
- **不要在 `restore` 後秒接 `deploy`**：間隔太短容易觸發 `[WARN] 背景衝突程序`，等約 60 秒再佈署最乾淨。
- **SSH 逾時先看螢幕**：休眠期間網路堆疊可能暫停，只要時間戳記有推進，通常代表排程正常。

## 驗收紀錄

| 日期 | 項目 | 基準時間 -> 更新時間 | 結果 | 備註 |
| :--- | :--- | :--- | :--- | :--- |
| 2026-12-18 | 30 分鐘 RTC 自動喚醒更新 | 11:30 -> 11:59 | PASS | 拔線獨立運作，RTC 自動喚醒並刷新畫面 |
