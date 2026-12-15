import BatteryChargingFullIcon from '@mui/icons-material/BatteryChargingFull';
import BatteryStdIcon from '@mui/icons-material/BatteryStd';
import BedtimeIcon from '@mui/icons-material/Bedtime';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import LinkIcon from '@mui/icons-material/Link';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import SaveIcon from '@mui/icons-material/Save';
import StopCircleIcon from '@mui/icons-material/StopCircle';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import WifiIcon from '@mui/icons-material/Wifi';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  FormControlLabel,
  Grid,
  IconButton,
  Paper,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import type { EinkDeviceResponse, KindlePullState } from '@weather/shared';
import { useEffect, useState } from 'react';
import {
  startEinkDevicePull,
  stopEinkDevicePull,
  updateEinkDevice,
} from '../api.js';
import { formatErrorMessage, formatTaipeiDateTime } from '../utils/format.js';

export interface EinkPullPanelProps {
  device: EinkDeviceResponse;
  selectedHost: string;
  frontlight: number;
  warmth?: number;
  suggestedServerUrls: readonly string[];
  controlEnabled: boolean;
  actionBusy: boolean;
  onBusyChange: (busy: boolean) => void;
  onDeviceUpdated: (next: EinkDeviceResponse) => void;
  onRefreshDevices: () => Promise<void>;
  onNotify: (severity: 'success' | 'error' | 'info', message: string) => void;
}

const PULL_STATE_META: Record<
  KindlePullState,
  { label: string; color: 'default' | 'success' | 'warning' }
> = {
  idle: { label: '未啟用（待機）', color: 'default' },
  active: { label: '無線 Pull 運作中', color: 'success' },
  stopping: { label: '等待下次喚醒停止', color: 'warning' },
};

const INTERVAL_PRESETS = [
  { label: '30 秒（測試）', seconds: 30 },
  { label: '15 分鐘', seconds: 900 },
  { label: '30 分鐘', seconds: 1800 },
  { label: '60 分鐘', seconds: 3600 },
] as const;

function parseServerUrlsInput(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter((item) => item.length > 0);
}

function formatCountdown(expectedIso: string | undefined, nowMs: number): string {
  if (!expectedIso) {
    return '—';
  }
  const targetMs = Date.parse(expectedIso);
  if (Number.isNaN(targetMs)) {
    return '—';
  }
  const diffSec = Math.round((targetMs - nowMs) / 1000);
  if (diffSec <= 0) {
    const lateSec = Math.abs(diffSec);
    if (lateSec < 60) {
      return `已到期（+${lateSec} 秒）`;
    }
    return `已逾期 ${Math.floor(lateSec / 60)} 分 ${lateSec % 60} 秒`;
  }
  if (diffSec < 60) {
    return `約 ${diffSec} 秒後`;
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) {
    return secs > 0 ? `約 ${mins} 分 ${secs} 秒後` : `約 ${mins} 分鐘後`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `約 ${hours} 小時 ${remMins} 分後`;
}

export function EinkPullPanel({
  device,
  selectedHost,
  frontlight,
  warmth,
  suggestedServerUrls,
  controlEnabled,
  actionBusy,
  onBusyChange,
  onDeviceUpdated,
  onRefreshDevices,
  onNotify,
}: EinkPullPanelProps) {
  const canPullDeploy = device.capabilities.canPullDeploy;

  const [serverUrlsText, setServerUrlsText] = useState(() =>
    (device.pullServerUrls.length > 0
      ? device.pullServerUrls
      : suggestedServerUrls.slice(0, 1)
    ).join('\n'),
  );
  const [intervalSecStr, setIntervalSecStr] = useState(String(device.pullIntervalSeconds));
  const [nightSleepEnabled, setNightSleepEnabled] = useState(device.pullNightSleepEnabled);
  const [nightStartStr, setNightStartStr] = useState(String(device.pullNightStartHour));
  const [nightEndStr, setNightEndStr] = useState(String(device.pullNightEndHour));
  const [showFooterStatus, setShowFooterStatus] = useState(device.pullShowFooterStatus);
  const [maxFailuresStr, setMaxFailuresStr] = useState(String(device.pullMaxFailures));
  const [stopOnUsbReplug, setStopOnUsbReplug] = useState(device.pullStopOnUsbReplug);
  const [maxCyclesStr, setMaxCyclesStr] = useState('0');
  const [localError, setLocalError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setServerUrlsText(
      (device.pullServerUrls.length > 0
        ? device.pullServerUrls
        : suggestedServerUrls.slice(0, 1)
      ).join('\n'),
    );
    setIntervalSecStr(String(device.pullIntervalSeconds));
    setNightSleepEnabled(device.pullNightSleepEnabled);
    setNightStartStr(String(device.pullNightStartHour));
    setNightEndStr(String(device.pullNightEndHour));
    setShowFooterStatus(device.pullShowFooterStatus);
    setMaxFailuresStr(String(device.pullMaxFailures));
    setStopOnUsbReplug(device.pullStopOnUsbReplug);
    setLocalError(null);
  }, [
    device.id,
    device.pullServerUrls,
    suggestedServerUrls,
    device.pullIntervalSeconds,
    device.pullNightSleepEnabled,
    device.pullNightStartHour,
    device.pullNightEndHour,
    device.pullShowFooterStatus,
    device.pullMaxFailures,
    device.pullStopOnUsbReplug,
  ]);

  useEffect(() => {
    if (device.pullState === 'idle') {
      return;
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [device.pullState]);

  const copyText = async (text: string, label: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        onNotify('success', `已複製${label}`);
      } else {
        onNotify('info', text);
      }
    } catch {
      onNotify('info', text);
    }
  };

  const validatePullForm = (requireServerUrl: boolean) => {
    const urls = parseServerUrlsInput(serverUrlsText);
    if (requireServerUrl && urls.length === 0) {
      setLocalError(
        '請至少輸入一個裝置可透過 Wi-Fi 連線的 Server URL（例如 http://192.168.50.10:3000）',
      );
      return null;
    }
    for (const url of urls) {
      if (!/^https?:\/\/[^\s'"`$;|&<>\\]+$/i.test(url)) {
        setLocalError(`Server URL 格式不合法：${url}`);
        return null;
      }
    }
    const intervalSeconds = Number(intervalSecStr);
    if (!Number.isInteger(intervalSeconds) || intervalSeconds < 15 || intervalSeconds > 86400) {
      setLocalError('Pull 更新間隔必須為 15 到 86400 之間的整數（秒）');
      return null;
    }
    const nightStartHour = Number(nightStartStr);
    const nightEndHour = Number(nightEndStr);
    if (
      !Number.isInteger(nightStartHour) ||
      nightStartHour < 0 ||
      nightStartHour > 23 ||
      !Number.isInteger(nightEndHour) ||
      nightEndHour < 0 ||
      nightEndHour > 23
    ) {
      setLocalError('夜間休眠起迄小時必須為 0 到 23 之間的整數');
      return null;
    }
    const maxFailures = Number(maxFailuresStr);
    if (!Number.isInteger(maxFailures) || maxFailures < 1 || maxFailures > 20) {
      setLocalError('連續失敗逃生門上限必須為 1 到 20 之間的整數');
      return null;
    }
    const maxCycles = Number(maxCyclesStr);
    if (!Number.isInteger(maxCycles) || maxCycles < 0 || maxCycles > 1000) {
      setLocalError('最大輪次必須為 0（無限）到 1000 之間的整數');
      return null;
    }
    setLocalError(null);
    return {
      urls,
      intervalSeconds,
      nightStartHour,
      nightEndHour,
      maxFailures,
      maxCycles,
    };
  };

  const handleSavePullSettings = async () => {
    const parsed = validatePullForm(false);
    if (!parsed) {
      return;
    }
    onBusyChange(true);
    try {
      const updated = await updateEinkDevice(device.id, {
        ...(canPullDeploy ? { pullServerUrls: parsed.urls } : {}),
        pullIntervalSeconds: parsed.intervalSeconds,
        pullNightSleepEnabled: nightSleepEnabled,
        pullNightStartHour: parsed.nightStartHour,
        pullNightEndHour: parsed.nightEndHour,
        pullShowFooterStatus: showFooterStatus,
        pullMaxFailures: parsed.maxFailures,
        pullStopOnUsbReplug: stopOnUsbReplug,
      });
      onDeviceUpdated(updated);
      onNotify('success', `已儲存「${device.name}」的 Pull 設定`);
    } catch (error) {
      onNotify('error', `儲存 Pull 設定失敗：${formatErrorMessage(error)}`);
    } finally {
      onBusyChange(false);
    }
  };

  const handleStartPull = async (overrideMaxCycles?: number, overrideInterval?: number) => {
    const parsed = validatePullForm(true);
    if (!parsed) {
      return;
    }
    const effectiveMaxCycles = overrideMaxCycles ?? parsed.maxCycles;
    const effectiveInterval = overrideInterval ?? parsed.intervalSeconds;

    onBusyChange(true);
    try {
      const result = await startEinkDevicePull(device.id, {
        host: selectedHost,
        serverUrls: parsed.urls,
        intervalSeconds: effectiveInterval,
        light: frontlight,
        ...(device.capabilities.canWarmth && warmth !== undefined ? { warmth } : {}),
        maxCycles: effectiveMaxCycles,
        nightSleepEnabled,
        nightStartHour: parsed.nightStartHour,
        nightEndHour: parsed.nightEndHour,
        showFooterStatus,
        maxFailures: parsed.maxFailures,
        stopOnUsbReplug,
      });
      await onRefreshDevices();
      onNotify(
        'success',
        result.maxCycles > 0
          ? `已啟動 ${device.name}（${result.host}）短週期測試 Pull（共 ${result.maxCycles} 輪，每 ${result.intervalSeconds} 秒），現在可拔除 USB 線實測`
          : `已啟動 ${device.name}（${result.host}）無線 Pull 模式（每 ${result.intervalSeconds} 秒），現在可拔除 USB 線純電池運作`,
      );
    } catch (error) {
      onNotify('error', `啟動無線 Pull 模式失敗：${formatErrorMessage(error)}`);
    } finally {
      onBusyChange(false);
    }
  };

  const handleStopPull = async (immediateSsh: boolean) => {
    onBusyChange(true);
    try {
      const result = await stopEinkDevicePull(device.id, {
        ...(canPullDeploy ? { host: selectedHost } : {}),
        immediateSsh,
      });
      await onRefreshDevices();
      onNotify('info', result.message);
    } catch (error) {
      onNotify('error', `停止無線 Pull 模式失敗：${formatErrorMessage(error)}`);
    } finally {
      onBusyChange(false);
    }
  };

  const stateMeta = PULL_STATE_META[device.pullState];
  const hb = device.pullHeartbeat;
  const fullPullUrls =
    suggestedServerUrls.length > 0
      ? suggestedServerUrls.map((base) => `${base.replace(/\/+$/, '')}${device.pullUrlPath}`)
      : [device.pullUrlPath];

  return (
    <Card>
      <CardContent>
        <Stack spacing={2.5}>
          {/* 標題與狀態 */}
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1.5}
            sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              {canPullDeploy ? <BedtimeIcon color="primary" /> : <LinkIcon color="primary" />}
              <Typography variant="h6">
                {canPullDeploy
                  ? '超省電無線 Pull 模式（RTC 深度休眠）'
                  : '專屬被動拉圖網址與心跳監控'}
              </Typography>
              <Chip label={stateMeta.label} color={stateMeta.color} size="small" />
              {device.pullOverdue && (
                <Chip
                  icon={<WarningAmberIcon />}
                  label="逾時未收到心跳"
                  color="error"
                  size="small"
                />
              )}
            </Stack>

            <Button
              size="small"
              variant="outlined"
              startIcon={<RefreshIcon />}
              disabled={actionBusy}
              onClick={() => void onRefreshDevices()}
            >
              重新整理心跳
            </Button>
          </Stack>

          <Typography variant="body2" color="text.secondary">
            {device.driver === 'kobo' ? (
              <>
                透過 SSH 一鍵部署 BusyBox <code>wget</code> + <code>ntx-io</code> RTC Pull 腳本後即可純電池運作；每次醒來拉圖後自動卸載 Wi-Fi 並進入{' '}
                <code>mem</code> 深度休眠，收到 <code>X-Eink-Pull-Action: stop</code> 或觸發逃生門時 6 秒內免重開機熱恢復 Kobo 閱讀介面。
              </>
            ) : device.driver === 'kindle' ? (
              <>
                透過 USB / Wi-Fi SSH 一鍵部署腳本與動態 Server 位址後即可拔除 USB 線純電池運作；Kindle 每次由硬體 RTC 喚醒、連上 Wi-Fi 拉圖後即關閉無線並進入{' '}
                <code>mem</code> 深度休眠。按下「預約下次喚醒停止」後，裝置會在下次醒來收到{' '}
                <code>X-Eink-Pull-Action: stop</code> 並自動恢復正常閱讀。
              </>
            ) : (
              <>
                此裝置不需 SSH 連線。請在目標電子紙、ESP32、樹莓派或平板定時抓取下方專屬 PNG 網址；伺服器會依此裝置設定渲染對應解析度，透過回應標頭{' '}
                <code>X-Next-Refresh-Seconds</code> 與 <code>X-Eink-Pull-Action</code> 回傳建議刷新週期，並於下方記錄心跳與電量。
              </>
            )}
          </Typography>

          {/* 通用純網址拉圖卡片（或讓所有裝置都可直接查看專屬拉圖 URL） */}
          {!canPullDeploy && (
            <Paper variant="outlined" sx={{ p: 2, bgcolor: 'grey.50', borderRadius: 2 }}>
              <Stack spacing={1.25}>
                <Typography variant="subtitle2">專屬被動拉圖 URL（支援附加 &battery=90&charging=0）</Typography>
                {fullPullUrls.map((url) => (
                  <Stack
                    key={url}
                    direction="row"
                    spacing={1}
                    sx={{ alignItems: 'center', justifyContent: 'space-between' }}
                  >
                    <Typography
                      variant="body2"
                      sx={{
                        fontFamily: 'monospace',
                        wordBreak: 'break-all',
                        bgcolor: 'background.paper',
                        px: 1.25,
                        py: 0.75,
                        borderRadius: 1,
                        border: '1px solid',
                        borderColor: 'divider',
                        flex: 1,
                      }}
                    >
                      {url}
                    </Typography>
                    <Tooltip title="複製拉圖網址">
                      <IconButton
                        size="small"
                        aria-label={`複製網址 ${url}`}
                        onClick={() => void copyText(url, '專屬拉圖網址')}
                      >
                        <ContentCopyIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                ))}
              </Stack>
            </Paper>
          )}

          {device.pullOverdue && (
            <Alert severity="warning">
              裝置已超過預期喚醒時間（
              {hb.expectedNextWakeAt ? formatTaipeiDateTime(hb.expectedNextWakeAt) : '未知'}
              ）仍未回報心跳，請檢查區網 Wi-Fi、Server 是否仍在運行或電池電量
              {canPullDeploy ? '；必要時可重插 USB 線觸發本機逃生門退出。' : '。'}
            </Alert>
          )}

          {hb.lastError && <Alert severity="error">最近 Pull 錯誤紀錄：{hb.lastError}</Alert>}

          {/* 心跳與運作監控摘要 */}
          <Grid container spacing={1.5}>
            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
                <Typography variant="caption" color="text.secondary">
                  上次心跳回報
                </Typography>
                <Typography variant="subtitle2" sx={{ mt: 0.5 }}>
                  {hb.lastHeartbeatAt ? formatTaipeiDateTime(hb.lastHeartbeatAt) : '尚未收到'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  成功 {hb.consecutiveSuccesses} 次 / 失敗 {hb.consecutiveFailures} 次
                </Typography>
              </Paper>
            </Grid>

            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
                <Typography variant="caption" color="text.secondary">
                  預期下次喚醒
                </Typography>
                <Typography variant="subtitle2" sx={{ mt: 0.5 }}>
                  {hb.expectedNextWakeAt ? formatTaipeiDateTime(hb.expectedNextWakeAt) : '無排程'}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {device.pullState !== 'idle'
                    ? formatCountdown(hb.expectedNextWakeAt, nowMs)
                    : hb.lastStopReason
                      ? `上次停止：${hb.lastStopReason}`
                      : '待機中'}
                </Typography>
              </Paper>
            </Grid>

            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
                <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                  {hb.isCharging ? (
                    <BatteryChargingFullIcon fontSize="small" color="success" />
                  ) : (
                    <BatteryStdIcon fontSize="small" color="action" />
                  )}
                  <Typography variant="caption" color="text.secondary">
                    上報電量與供電
                  </Typography>
                </Stack>
                <Typography variant="subtitle2" sx={{ mt: 0.5 }}>
                  {hb.batteryLevel !== undefined ? `${hb.batteryLevel}%` : '—'}
                  {hb.isCharging !== undefined ? (hb.isCharging ? '（充電中）' : '（純電池）') : ''}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  USB：{hb.usbOnline === undefined ? '未知' : hb.usbOnline ? '已插入' : '已拔除'}
                </Typography>
              </Paper>
            </Grid>

            <Grid size={{ xs: 12, sm: 6, md: 3 }}>
              <Paper variant="outlined" sx={{ p: 1.5, height: '100%' }}>
                <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                  <WifiIcon fontSize="small" color="action" />
                  <Typography variant="caption" color="text.secondary">
                    Pull 循環與 Wi-Fi
                  </Typography>
                </Stack>
                <Typography variant="subtitle2" sx={{ mt: 0.5 }}>
                  第 {hb.cycleCount ?? 0} 輪
                  {hb.wifiReconnectSeconds !== undefined
                    ? ` · Wi-Fi ${hb.wifiReconnectSeconds}s`
                    : ''}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  最近動作：{hb.lastAction ?? '—'}
                </Typography>
              </Paper>
            </Grid>
          </Grid>

          <Divider />

          {/* 動態 Server URL 設定（僅 SSH Pull 部署裝置需要） */}
          {canPullDeploy && (
            <Stack spacing={1.25}>
              <TextField
                label="動態 Server URL 清單（主／備援，每行一個）"
                multiline
                minRows={2}
                size="small"
                value={serverUrlsText}
                onChange={(e) => setServerUrlsText(e.target.value)}
                placeholder="http://192.168.50.10:3000"
                helperText="裝置會依序嘗試每個網址拉圖；請使用區網 IP 或 .local 網域（勿填 localhost）。"
                disabled={actionBusy}
                fullWidth
              />

              {suggestedServerUrls.length > 0 && (
                <Stack
                  direction="row"
                  spacing={1}
                  sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}
                >
                  <Typography variant="caption" color="text.secondary">
                    偵測到本機建議網址：
                  </Typography>
                  {suggestedServerUrls.map((url) => (
                    <Chip
                      key={url}
                      label={`填入 ${url}`}
                      size="small"
                      variant="outlined"
                      clickable
                      disabled={actionBusy}
                      onClick={() => {
                        const existing = parseServerUrlsInput(serverUrlsText);
                        if (!existing.includes(url)) {
                          setServerUrlsText([...existing, url].join('\n'));
                        }
                      }}
                    />
                  ))}
                </Stack>
              )}
            </Stack>
          )}

          {/* 間隔、夜間休眠與逃生門設定 */}
          <Stack spacing={1.5}>
            <Stack
              direction="row"
              spacing={1}
              sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.75 }}
            >
              <Typography variant="caption" color="text.secondary">
                快速間隔：
              </Typography>
              {INTERVAL_PRESETS.map((preset) => (
                <Chip
                  key={preset.seconds}
                  label={preset.label}
                  size="small"
                  color={intervalSecStr === String(preset.seconds) ? 'primary' : 'default'}
                  variant={intervalSecStr === String(preset.seconds) ? 'filled' : 'outlined'}
                  clickable
                  disabled={actionBusy}
                  onClick={() => setIntervalSecStr(String(preset.seconds))}
                />
              ))}
            </Stack>

            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField
                  label="刷新間隔（秒）"
                  type="number"
                  size="small"
                  value={intervalSecStr}
                  onChange={(e) => setIntervalSecStr(e.target.value)}
                  slotProps={{ htmlInput: { min: 15, max: 86400, step: 1 } }}
                  helperText="15–86400 秒（正式建議 1800）"
                  disabled={actionBusy}
                  fullWidth
                />
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField
                  label="夜間休眠開始（時）"
                  type="number"
                  size="small"
                  value={nightStartStr}
                  onChange={(e) => setNightStartStr(e.target.value)}
                  slotProps={{ htmlInput: { min: 0, max: 23, step: 1 } }}
                  helperText="台北時間 0–23（預設 23）"
                  disabled={actionBusy || !nightSleepEnabled}
                  fullWidth
                />
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField
                  label="夜間休眠結束（時）"
                  type="number"
                  size="small"
                  value={nightEndStr}
                  onChange={(e) => setNightEndStr(e.target.value)}
                  slotProps={{ htmlInput: { min: 0, max: 23, step: 1 } }}
                  helperText="台北時間 0–23（預設 7）"
                  disabled={actionBusy || !nightSleepEnabled}
                  fullWidth
                />
              </Grid>
              {canPullDeploy && (
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <TextField
                    label="測試輪次上限（0=無限）"
                    type="number"
                    size="small"
                    value={maxCyclesStr}
                    onChange={(e) => setMaxCyclesStr(e.target.value)}
                    slotProps={{ htmlInput: { min: 0, max: 1000, step: 1 } }}
                    helperText="測試可設 2–3 輪自動退出"
                    disabled={actionBusy}
                    fullWidth
                  />
                </Grid>
              )}
            </Grid>

            <Grid container spacing={2} sx={{ alignItems: 'center' }}>
              {canPullDeploy && (
                <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                  <TextField
                    label="連續失敗上限（逃生門）"
                    type="number"
                    size="small"
                    value={maxFailuresStr}
                    onChange={(e) => setMaxFailuresStr(e.target.value)}
                    slotProps={{ htmlInput: { min: 1, max: 20, step: 1 } }}
                    helperText="斷網達上限自動恢復閱讀"
                    disabled={actionBusy}
                    fullWidth
                  />
                </Grid>
              )}
              <Grid size={{ xs: 12, sm: 6, md: canPullDeploy ? 9 : 12 }}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={1.5}
                  sx={{ flexWrap: 'wrap' }}
                >
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={nightSleepEnabled}
                        disabled={actionBusy}
                        onChange={(_, checked) => setNightSleepEnabled(checked)}
                      />
                    }
                    label="啟用夜間長休眠省電"
                  />
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={showFooterStatus}
                        disabled={actionBusy}
                        onChange={(_, checked) => setShowFooterStatus(checked)}
                      />
                    }
                    label="電子紙頁尾顯示運作模式／電量／下次更新"
                  />
                  {canPullDeploy && (
                    <FormControlLabel
                      control={
                        <Switch
                          size="small"
                          checked={stopOnUsbReplug}
                          disabled={actionBusy}
                          onChange={(_, checked) => setStopOnUsbReplug(checked)}
                        />
                      }
                      label="重插 USB 線自動退出 Pull（逃生門）"
                    />
                  )}
                </Stack>
              </Grid>
            </Grid>
          </Stack>

          {localError && <Alert severity="warning">{localError}</Alert>}

          {/* 操作按鈕列 */}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.25} sx={{ flexWrap: 'wrap' }}>
            {canPullDeploy && (
              <>
                <Button
                  variant="contained"
                  color="primary"
                  startIcon={<PlayArrowIcon />}
                  disabled={actionBusy || !controlEnabled}
                  onClick={() => void handleStartPull()}
                >
                  啟動無線 Pull 模式
                </Button>

                <Button
                  variant="outlined"
                  color="primary"
                  startIcon={<PlayArrowIcon />}
                  disabled={actionBusy || !controlEnabled}
                  onClick={() => void handleStartPull(3, 30)}
                >
                  短週期測試（30 秒 × 3 輪）
                </Button>
              </>
            )}

            <Button
              variant="contained"
              color="warning"
              startIcon={<StopCircleIcon />}
              disabled={actionBusy || device.pullState === 'idle'}
              onClick={() => void handleStopPull(false)}
            >
              預約下次喚醒停止
            </Button>

            {canPullDeploy && (
              <Button
                variant="outlined"
                color="error"
                startIcon={<StopCircleIcon />}
                disabled={actionBusy || !controlEnabled}
                onClick={() => void handleStopPull(true)}
              >
                立即透過 SSH 停止
              </Button>
            )}

            <Box sx={{ flexGrow: 1 }} />

            <Button
              variant="outlined"
              startIcon={<SaveIcon />}
              disabled={actionBusy}
              onClick={() => void handleSavePullSettings()}
            >
              儲存 Pull 設定
            </Button>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  );
}
