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

- 2026-12-18 13:31-13:49（`192.168.50.109` / MAC `5c-41-5a-70-99-8e`）：`reink-standalone`（PID `15768`）完成 `CYCLE=1 OK`（`80%` 電量、`2587ms`）後進入 1800s 休眠並執行 `lipc wirelessEnable 0` 關閉 Wi-Fi；接上 USB 雖短暫恢復 SSH／日誌，但隨後 `Test-Connection` 持續為 `False`（ARP 曾殘留動態紀錄）。重開機後需手動啟動 daemon，目前待 `2026-12-18T14:01:11+08:00` 下一輪喚醒驗收畫面推進與 `crontab`／自啟狀態。
- 2026-12-18 14:00（`192.168.50.109`）：將 `/var/local/reink-weather/config.json` 的 `schedule.refreshIntervalSeconds` 由 `1800` 改為 `3600`（已備份 `config.json.bak`），清理殘留 daemon PID `18816`／`21057`／`21529` 後以單一實例 PID `24724` 重啟；`CYCLE=1 OK`（`84%` 電量、`2517ms`）後進入 `3600s` 休眠，下一輪喚醒 `2026-12-18T15:00:46+08:00`，待 `15:00` 驗收畫面推進與 `crontab` 狀態。

## 2026-12-18 16:33 RTC_WAKE 中斷與重啟紀錄
- 實際日誌路徑：/mnt/us/reink-weather/standalone.log（/var/log/reink-standalone.log 不存在）
- 正常區間：15:00 / 16:00 週期完成，排定下次喚醒 17:01:12+08:00
- 異常現象：16:32:44–16:33:50 出現密集 RTC_WAKE（rc=0, usb=false）後行程退出，17:00 未推進
- 清理與重啟：移除 0-byte config.json.tmp；以 --config /var/local/reink-weather/config.json --check-config 驗證通過（新北市蘆洲區），再以 --daemon --log /mnt/us/reink-weather/standalone.log 啟動；隨後 SSH/USB 離線，待 18:30 喚醒視窗驗收。

- 2026-12-18 18:31 驗收結果：畫面與排程正常更新，無密集 RTC_WAKE 重現（日誌：/mnt/us/reink-weather/standalone.log）
