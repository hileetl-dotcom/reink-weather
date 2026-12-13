import BatteryChargingFullIcon from '@mui/icons-material/BatteryChargingFull';
import BatteryStdIcon from '@mui/icons-material/BatteryStd';
import Brightness6Icon from '@mui/icons-material/Brightness6';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import MenuBookIcon from '@mui/icons-material/MenuBook';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
import ScreenRotationIcon from '@mui/icons-material/ScreenRotation';
import SendIcon from '@mui/icons-material/Send';
import StayCurrentLandscapeIcon from '@mui/icons-material/StayCurrentLandscape';
import StayCurrentPortraitIcon from '@mui/icons-material/StayCurrentPortrait';
import UsbIcon from '@mui/icons-material/Usb';
import WifiIcon from '@mui/icons-material/Wifi';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  FormControlLabel,
  Grid,
  LinearProgress,
  Paper,
  Slider,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import type {
  KindleDeviceStatus,
  KindleOrientation,
  KindleSettingsResponse,
  UpdateKindleSettingsRequest,
} from '@weather/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  buildKindlePreviewUrl,
  enterKindleKiosk,
  fetchKindleSettings,
  fetchKindleStatus,
  pushKindleDisplay,
  restoreKindleNormal,
  setKindleFrontlight,
  updateKindleSettings,
} from '../api.js';
import { KindlePullPanel } from '../components/KindlePullPanel.js';
import { formatErrorMessage, formatTaipeiDateTime } from '../utils/format.js';

export interface KindleDisplayViewProps {
  onNotify: (severity: 'success' | 'error' | 'info', message: string) => void;
}

type DeviceStatusState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'connected'; data: KindleDeviceStatus }
  | { kind: 'error'; message: string };

const ORIENTATION_META: Record<
  KindleOrientation,
  { label: string; shortLabel: string; dimensions: string; aspectRatio: string }
> = {
  'landscape-right': {
    label: '橫式（USB 在右）',
    shortLabel: '橫式・USB 右',
    dimensions: '1648×1236',
    aspectRatio: '4 / 3',
  },
  'landscape-left': {
    label: '橫式（USB 在左）',
    shortLabel: '橫式・USB 左',
    dimensions: '1648×1236',
    aspectRatio: '4 / 3',
  },
  portrait: {
    label: '直式',
    shortLabel: '直式',
    dimensions: '1236×1648',
    aspectRatio: '3 / 4',
  },
};

const FRONTLIGHT_MARKS = [
  { value: 0, label: '0' },
  { value: 6, label: '6' },
  { value: 12, label: '12' },
  { value: 18, label: '18' },
  { value: 24, label: '24' },
];

function formatHostLabel(host: string): string {
  if (host === 'kindle-usb') {
    return 'kindle-usb（USB SSH）';
  }
  if (host === 'kindle') {
    return 'kindle（Wi-Fi SSH）';
  }
  return host;
}

export function KindleDisplayView({ onNotify }: KindleDisplayViewProps) {
  const [settings, setSettings] = useState<KindleSettingsResponse | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const [selectedHost, setSelectedHost] = useState('kindle-usb');
  const [orientation, setOrientation] = useState<KindleOrientation>('landscape-right');
  const [frontlight, setFrontlight] = useState(0);
  const [hoursStr, setHoursStr] = useState('36');
  const [autoPushEnabled, setAutoPushEnabled] = useState(false);
  const [intervalStr, setIntervalStr] = useState('15');
  const [preventSleepOnPush, setPreventSleepOnPush] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const [refreshUpstreamOnPush, setRefreshUpstreamOnPush] = useState(false);
  const [pushAfterKiosk, setPushAfterKiosk] = useState(true);

  const [statusState, setStatusState] = useState<DeviceStatusState>({ kind: 'idle' });
  const [actionBusy, setActionBusy] = useState(false);

  const [previewRevision, setPreviewRevision] = useState(() => Date.now());
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [previewError, setPreviewError] = useState(false);

  const syncFormFromSettings = useCallback((next: KindleSettingsResponse) => {
    setSelectedHost(next.host);
    setOrientation(next.orientation);
    setFrontlight(next.frontlight);
    setHoursStr(String(next.hours));
    setAutoPushEnabled(next.autoPushEnabled);
    setIntervalStr(String(next.autoPushIntervalMinutes));
    setPreventSleepOnPush(next.preventSleepOnPush);
    setValidationError(null);
  }, []);

  const checkDeviceStatus = useCallback(async (hostToCheck: string) => {
    setStatusState({ kind: 'loading' });
    try {
      const data = await fetchKindleStatus(hostToCheck);
      setStatusState({ kind: 'connected', data });
      if (data.frontlight !== undefined) {
        setFrontlight(data.frontlight);
      }
    } catch (error) {
      setStatusState({ kind: 'error', message: formatErrorMessage(error) });
    }
  }, []);

  const loadInitial = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      const loaded = await fetchKindleSettings();
      setSettings(loaded);
      syncFormFromSettings(loaded);
      if (loaded.controlEnabled) {
        void checkDeviceStatus(loaded.host);
      } else {
        setStatusState({
          kind: 'error',
          message: '後端已透過 KINDLE_CONTROL_ENABLED 停用 Kindle 遠端控制。',
        });
      }
    } catch (error) {
      setSettingsError(formatErrorMessage(error));
    } finally {
      setSettingsLoading(false);
    }
  }, [checkDeviceStatus, syncFormFromSettings]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const parsedHours = Number(hoursStr);
  const parsedInterval = Number(intervalStr);
  const validPreviewHours =
    Number.isInteger(parsedHours) && parsedHours >= 1 && parsedHours <= 168
      ? parsedHours
      : (settings?.hours ?? 36);

  const previewUrl = buildKindlePreviewUrl({
    orientation,
    hours: validPreviewHours,
    cacheBuster: previewRevision,
  });

  useEffect(() => {
    setPreviewLoaded(false);
    setPreviewError(false);
  }, [previewUrl]);

  const isDirty = settings
    ? selectedHost !== settings.host ||
      orientation !== settings.orientation ||
      frontlight !== settings.frontlight ||
      hoursStr !== String(settings.hours) ||
      autoPushEnabled !== settings.autoPushEnabled ||
      intervalStr !== String(settings.autoPushIntervalMinutes) ||
      preventSleepOnPush !== settings.preventSleepOnPush
    : false;

  const controlEnabled = settings?.controlEnabled ?? true;
  const allowedHosts = settings?.allowedHosts ?? ['kindle-usb', 'kindle'];
  const orientationInfo = ORIENTATION_META[orientation];

  const handleSaveSettings = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 168) {
      setValidationError('預報時數必須為 1 到 168 之間的整數（小時）');
      return;
    }
    if (!Number.isInteger(parsedInterval) || parsedInterval < 1 || parsedInterval > 1440) {
      setValidationError('定時推圖間隔必須為 1 到 1440 之間的整數（分鐘）');
      return;
    }
    setValidationError(null);
    setActionBusy(true);
    try {
      const payload: UpdateKindleSettingsRequest = {
        host: selectedHost,
        orientation,
        frontlight,
        hours: parsedHours,
        autoPushEnabled,
        autoPushIntervalMinutes: parsedInterval,
        preventSleepOnPush,
      };
      const updated = await updateKindleSettings(payload);
      setSettings(updated);
      syncFormFromSettings(updated);
      setPreviewRevision(Date.now());
      onNotify('success', `已儲存 Kindle 顯示設定（方向：${ORIENTATION_META[updated.orientation].label}）`);
    } catch (error) {
      onNotify('error', `儲存 Kindle 設定失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handlePushDisplay = async () => {
    setActionBusy(true);
    try {
      const result = await pushKindleDisplay({
        host: selectedHost,
        orientation,
        hours: validPreviewHours,
        refresh: refreshUpstreamOnPush,
        preventSleep: preventSleepOnPush,
      });
      const refreshedSettings = await fetchKindleSettings();
      setSettings(refreshedSettings);
      setPreviewRevision(Date.now());
      onNotify(
        'success',
        `已推送畫面至 ${result.host}（${ORIENTATION_META[result.orientation].shortLabel}，${result.dimensions}）`,
      );
      void checkDeviceStatus(selectedHost);
    } catch (error) {
      onNotify('error', `推送畫面失敗：${formatErrorMessage(error)}`);
      try {
        setSettings(await fetchKindleSettings());
      } catch {
        // ignore secondary settings refresh error
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleEnterKiosk = async () => {
    setActionBusy(true);
    try {
      const result = await enterKindleKiosk({
        host: selectedHost,
        light: frontlight,
        pushAfter: pushAfterKiosk,
        orientation,
        hours: validPreviewHours,
        refresh: refreshUpstreamOnPush,
      });
      const refreshedSettings = await fetchKindleSettings();
      setSettings(refreshedSettings);
      onNotify(
        'success',
        result.pushResult
          ? `已切換 ${result.host} 為純顯示模式（前光 ${result.frontlight}）並完成推圖`
          : `已切換 ${result.host} 為純顯示模式（前光 ${result.frontlight}）`,
      );
      await checkDeviceStatus(selectedHost);
    } catch (error) {
      onNotify('error', `進入純顯示模式失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleRestoreNormal = async () => {
    setActionBusy(true);
    try {
      const result = await restoreKindleNormal({ host: selectedHost });
      onNotify(
        'success',
        `已送出恢復指令至 ${result.host}，Kindle 原生介面重啟約需 30–60 秒`,
      );
      await checkDeviceStatus(selectedHost);
    } catch (error) {
      onNotify('error', `恢復正常閱讀失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const refreshSettingsOnly = useCallback(async () => {
    try {
      const refreshed = await fetchKindleSettings();
      setSettings(refreshed);
      setPreviewRevision(Date.now());
    } catch (error) {
      onNotify('error', `重新整理 Kindle 設定失敗：${formatErrorMessage(error)}`);
    }
  }, [onNotify]);

  const handleApplyFrontlight = async () => {
    setActionBusy(true);
    try {
      const result = await setKindleFrontlight({ host: selectedHost, light: frontlight });
      const refreshedSettings = await fetchKindleSettings();
      setSettings(refreshedSettings);
      onNotify('success', `已調整 ${result.host} 前光亮度為 ${result.frontlight} / 24`);
      await checkDeviceStatus(selectedHost);
    } catch (error) {
      onNotify('error', `調整前光亮度失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  if (settingsLoading) {
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress size={32} />
        <Typography variant="body2" color="text.secondary">
          正在載入 Kindle 顯示設定與裝置狀態…
        </Typography>
      </Stack>
    );
  }

  if (settingsError) {
    return (
      <Alert
        severity="error"
        action={
          <Button color="inherit" size="small" onClick={() => void loadInitial()}>
            重試
          </Button>
        }
      >
        無法載入 Kindle 設定：{settingsError}
      </Alert>
    );
  }

  const device = statusState.kind === 'connected' ? statusState.data : null;

  return (
    <Stack spacing={3}>
      {/* 連線目標與狀態檢查列 */}
      <Card>
        <CardContent>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={2}
            sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' } }}
          >
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                目標裝置連線
              </Typography>
              <Typography variant="caption" color="text.secondary">
                僅允許透過白名單 SSH 主機進行控制（支援 USB SSH 與 Wi-Fi SSH）
              </Typography>
            </Box>

            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1.5}
              sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
            >
              <ToggleButtonGroup
                exclusive
                size="small"
                color="primary"
                value={selectedHost}
                aria-label="選擇 Kindle 連線目標"
                onChange={(_, nextHost: string | null) => {
                  if (!nextHost) {
                    return;
                  }
                  setSelectedHost(nextHost);
                  if (controlEnabled) {
                    void checkDeviceStatus(nextHost);
                  }
                }}
              >
                {allowedHosts.map((host) => (
                  <ToggleButton key={host} value={host} disabled={actionBusy}>
                    {host === 'kindle-usb' ? (
                      <UsbIcon fontSize="small" sx={{ mr: 0.5 }} />
                    ) : (
                      <WifiIcon fontSize="small" sx={{ mr: 0.5 }} />
                    )}
                    {formatHostLabel(host)}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>

              <Button
                variant="outlined"
                startIcon={<RefreshIcon />}
                disabled={actionBusy || statusState.kind === 'loading' || !controlEnabled}
                onClick={() => void checkDeviceStatus(selectedHost)}
              >
                重新檢查狀態
              </Button>
            </Stack>
          </Stack>

          {!controlEnabled && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              目前環境已停用 Kindle 遠端控制（<code>KINDLE_CONTROL_ENABLED=false</code>）。仍可預覽畫面與編輯設定。
            </Alert>
          )}
        </CardContent>
      </Card>

      {/* 即時裝置狀態卡片 */}
      {statusState.kind === 'error' && (
        <Alert severity="warning" icon={<ErrorIcon fontSize="small" />}>
          無法連線至 <strong>{selectedHost}</strong>：{statusState.message}
        </Alert>
      )}

      <Grid container spacing={2}>
        <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5, height: '100%' }}>
            <Typography variant="caption" color="text.secondary">
              連線狀態
            </Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.75 }}>
              {statusState.kind === 'loading' ? (
                <Chip label="檢查中…" size="small" variant="outlined" />
              ) : device ? (
                <Chip
                  icon={<CheckCircleIcon fontSize="small" />}
                  label="已連線"
                  size="small"
                  color="success"
                />
              ) : (
                <Chip
                  icon={<ErrorIcon fontSize="small" />}
                  label="未連線"
                  size="small"
                  color="warning"
                />
              )}
              <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>
                {selectedHost}
              </Typography>
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              {device?.firmwareVersion ? `韌體：${device.firmwareVersion}` : '尚未取得韌體資訊'}
            </Typography>
          </Paper>
        </Grid>

        <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5, height: '100%' }}>
            <Typography variant="caption" color="text.secondary">
              電量與供電
            </Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
              {device?.isCharging ? (
                <BatteryChargingFullIcon color="success" fontSize="small" />
              ) : (
                <BatteryStdIcon color="action" fontSize="small" />
              )}
              <Typography variant="h6">
                {device?.batteryLevel !== undefined ? `${device.batteryLevel}%` : '—'}
              </Typography>
              {device?.isCharging !== undefined && (
                <Chip
                  label={device.isCharging ? '充電中' : '電池供電'}
                  size="small"
                  color={device.isCharging ? 'success' : 'default'}
                  variant="outlined"
                />
              )}
            </Stack>
            <LinearProgress
              variant="determinate"
              value={device?.batteryLevel ?? 0}
              sx={{ mt: 1, height: 6, borderRadius: 3 }}
            />
          </Paper>
        </Grid>

        <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5, height: '100%' }}>
            <Typography variant="caption" color="text.secondary">
              目前顯示模式
            </Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.75 }}>
              {device?.mode === 'kiosk' ? (
                <Chip
                  icon={<FullscreenIcon fontSize="small" />}
                  label="純顯示模式 (Kiosk)"
                  size="small"
                  color="primary"
                />
              ) : device?.mode === 'normal' ? (
                <Chip
                  icon={<MenuBookIcon fontSize="small" />}
                  label="正常閱讀模式"
                  size="small"
                  variant="outlined"
                />
              ) : (
                <Chip label="未知" size="small" variant="outlined" />
              )}
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              UI 服務：
              {device?.lab126GuiRunning === undefined
                ? '—'
                : device.lab126GuiRunning
                  ? 'lab126_gui 執行中'
                  : 'lab126_gui 已停用'}
            </Typography>
          </Paper>
        </Grid>

        <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5, height: '100%' }}>
            <Typography variant="caption" color="text.secondary">
              電源與防休眠
            </Typography>
            <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.75 }}>
              <Chip
                label={`powerd: ${device?.powerdState ?? '—'}`}
                size="small"
                variant="outlined"
              />
              {device?.preventScreenSaver !== undefined && (
                <Chip
                  label={
                    device.preventScreenSaver && device.disableScreenOff
                      ? '防休眠開啟'
                      : '允許休眠'
                  }
                  size="small"
                  color={device.preventScreenSaver && device.disableScreenOff ? 'info' : 'default'}
                />
              )}
            </Stack>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              裝置前光：{device?.frontlight !== undefined ? `${device.frontlight} / 24` : '—'}
              {device?.checkedAt ? `｜檢查：${formatTaipeiDateTime(device.checkedAt)}` : ''}
            </Typography>
          </Paper>
        </Grid>
      </Grid>

      {/* 主要控制面板 + 即時預覽 */}
      <Grid container spacing={3} sx={{ alignItems: 'flex-start' }}>
        <Grid size={{ xs: 12, lg: 6 }}>
          <Stack spacing={3}>
            {/* 裝置控制與前光調整 */}
            <Card>
              <CardContent>
                <Stack spacing={2.5}>
                  <Box>
                    <Typography variant="h6">即時畫面推送與模式控制</Typography>
                    <Typography variant="caption" color="text.secondary">
                      操作會立即送出至所選主機（{selectedHost}），並套用下方所選顯示方向（
                      {orientationInfo.shortLabel}）。
                    </Typography>
                  </Box>

                  <Stack direction="row" spacing={1.25} useFlexGap sx={{ flexWrap: 'wrap' }}>
                    <Button
                      variant="contained"
                      startIcon={<SendIcon />}
                      disabled={actionBusy || !controlEnabled}
                      onClick={() => void handlePushDisplay()}
                    >
                      立即推送畫面
                    </Button>
                    <Button
                      variant="outlined"
                      color="primary"
                      startIcon={<FullscreenIcon />}
                      disabled={actionBusy || !controlEnabled}
                      onClick={() => void handleEnterKiosk()}
                    >
                      進入純顯示模式（Kiosk）
                    </Button>
                    <Button
                      variant="outlined"
                      color="secondary"
                      startIcon={<MenuBookIcon />}
                      disabled={actionBusy || !controlEnabled}
                      onClick={() => void handleRestoreNormal()}
                    >
                      恢復正常閱讀（Restore）
                    </Button>
                  </Stack>

                  <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                    <FormControlLabel
                      control={
                        <Switch
                          size="small"
                          checked={refreshUpstreamOnPush}
                          disabled={actionBusy}
                          onChange={(_, checked) => setRefreshUpstreamOnPush(checked)}
                        />
                      }
                      label="推圖時強制重抓氣象來源"
                    />
                    <FormControlLabel
                      control={
                        <Switch
                          size="small"
                          checked={pushAfterKiosk}
                          disabled={actionBusy}
                          onChange={(_, checked) => setPushAfterKiosk(checked)}
                        />
                      }
                      label="進入 Kiosk 後立即推圖"
                    />
                  </Stack>

                  <Divider />

                  {/* 前光亮度獨立調整 */}
                  <Box>
                    <Stack
                      direction="row"
                      spacing={1}
                      sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}
                    >
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                        <Brightness6Icon fontSize="small" color="action" />
                        <Typography variant="subtitle2">前光亮度（0–24）</Typography>
                      </Stack>
                      <Chip label={`${frontlight} / 24`} size="small" variant="outlined" />
                    </Stack>

                    <Stack direction="row" spacing={2} sx={{ alignItems: 'center', px: 0.5 }}>
                      <Slider
                        aria-label="前光亮度"
                        value={frontlight}
                        min={0}
                        max={24}
                        step={1}
                        marks={FRONTLIGHT_MARKS}
                        valueLabelDisplay="auto"
                        disabled={actionBusy}
                        onChange={(_, value) => {
                          if (typeof value === 'number') {
                            setFrontlight(value);
                          }
                        }}
                      />
                      <Button
                        variant="outlined"
                        size="small"
                        disabled={actionBusy || !controlEnabled}
                        onClick={() => void handleApplyFrontlight()}
                        sx={{ flexShrink: 0 }}
                      >
                        套用前光
                      </Button>
                    </Stack>
                  </Box>
                </Stack>
              </CardContent>
            </Card>

            {/* 顯示方向與自動排程持久化設定 */}
            <Card>
              <CardContent>
                <Box component="form" noValidate onSubmit={(e) => void handleSaveSettings(e)}>
                  <Stack spacing={2.5}>
                    <Stack
                      direction="row"
                      spacing={1}
                      sx={{ justifyContent: 'space-between', alignItems: 'center' }}
                    >
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                        <ScreenRotationIcon fontSize="small" color="primary" />
                        <Typography variant="h6">顯示方向與自動排程設定</Typography>
                      </Stack>
                      {isDirty && <Chip label="有未儲存變更" size="small" color="warning" />}
                    </Stack>

                    <Box>
                      <Typography variant="subtitle2" sx={{ mb: 1 }}>
                        螢幕擺放方向（持久化至 SQLite，預覽／推圖／API 渲染預設共用）
                      </Typography>
                      <ToggleButtonGroup
                        exclusive
                        fullWidth
                        size="small"
                        color="primary"
                        value={orientation}
                        aria-label="選擇顯示方向"
                        onChange={(_, next: KindleOrientation | null) => {
                          if (next) {
                            setOrientation(next);
                          }
                        }}
                      >
                        <ToggleButton value="landscape-right" disabled={actionBusy}>
                          <StayCurrentLandscapeIcon fontSize="small" sx={{ mr: 0.5 }} />
                          橫式（USB 在右）
                        </ToggleButton>
                        <ToggleButton value="landscape-left" disabled={actionBusy}>
                          <StayCurrentLandscapeIcon
                            fontSize="small"
                            sx={{ mr: 0.5, transform: 'rotate(180deg)' }}
                          />
                          橫式（USB 在左）
                        </ToggleButton>
                        <ToggleButton value="portrait" disabled={actionBusy}>
                          <StayCurrentPortraitIcon fontSize="small" sx={{ mr: 0.5 }} />
                          直式
                        </ToggleButton>
                      </ToggleButtonGroup>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ display: 'block', mt: 0.75 }}
                      >
                        目前選擇：{orientationInfo.label}（預覽解析度 {orientationInfo.dimensions}）
                      </Typography>
                    </Box>

                    <Divider />

                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                      <TextField
                        label="預報時數（小時）"
                        type="number"
                        size="small"
                        value={hoursStr}
                        onChange={(e) => setHoursStr(e.target.value)}
                        slotProps={{ htmlInput: { min: 1, max: 168, step: 1 } }}
                        helperText="1–168 小時（預設 36）"
                        disabled={actionBusy}
                        fullWidth
                      />
                      <TextField
                        label="定時推圖間隔（分鐘）"
                        type="number"
                        size="small"
                        value={intervalStr}
                        onChange={(e) => setIntervalStr(e.target.value)}
                        slotProps={{ htmlInput: { min: 1, max: 1440, step: 1 } }}
                        helperText="1–1440 分鐘（建議 15）"
                        disabled={actionBusy}
                        fullWidth
                      />
                    </Stack>

                    <Stack spacing={0.5}>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={autoPushEnabled}
                            disabled={actionBusy}
                            onChange={(_, checked) => setAutoPushEnabled(checked)}
                          />
                        }
                        label="啟用後端背景定時自動推圖"
                      />
                      <FormControlLabel
                        control={
                          <Switch
                            checked={preventSleepOnPush}
                            disabled={actionBusy}
                            onChange={(_, checked) => setPreventSleepOnPush(checked)}
                          />
                        }
                        label="每次推圖自動確保開啟防休眠（preventScreenSaver / disableScreenOff）"
                      />
                    </Stack>

                    {settings?.lastPushedAt && (
                      <Typography variant="caption" color="text.secondary">
                        上次成功推圖：{formatTaipeiDateTime(settings.lastPushedAt)}
                      </Typography>
                    )}

                    {settings?.lastPushError && (
                      <Alert severity="error">最近推圖錯誤：{settings.lastPushError}</Alert>
                    )}

                    {validationError && <Alert severity="warning">{validationError}</Alert>}

                    <Stack direction="row" spacing={1.25}>
                      <Button
                        type="submit"
                        variant="contained"
                        startIcon={<SaveIcon />}
                        disabled={actionBusy || !isDirty}
                      >
                        儲存顯示設定
                      </Button>
                      <Button
                        type="button"
                        variant="outlined"
                        startIcon={<RestoreIcon />}
                        disabled={actionBusy || !isDirty}
                        onClick={() => {
                          if (settings) {
                            syncFormFromSettings(settings);
                          }
                        }}
                      >
                        重設
                      </Button>
                    </Stack>
                  </Stack>
                </Box>
              </CardContent>
            </Card>
          </Stack>
        </Grid>

        {/* 右側：所見即所得電子紙畫面預覽 */}
        <Grid size={{ xs: 12, lg: 6 }}>
          <Card>
            <CardContent>
              <Stack spacing={2}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={1}
                  sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
                >
                  <Box>
                    <Typography variant="h6">電子紙畫面預覽</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {orientationInfo.label}｜{orientationInfo.dimensions}｜預報 {validPreviewHours}{' '}
                      小時
                    </Typography>
                  </Box>
                  <Stack direction="row" spacing={1}>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<RefreshIcon />}
                      onClick={() => setPreviewRevision(Date.now())}
                    >
                      重新整理預覽
                    </Button>
                    <Button
                      size="small"
                      variant="text"
                      endIcon={<OpenInNewIcon fontSize="small" />}
                      component="a"
                      href={previewUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      原圖
                    </Button>
                  </Stack>
                </Stack>

                <Box
                  sx={{
                    p: 2,
                    borderRadius: 3,
                    bgcolor: '#1e293b',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                  }}
                >
                  <Box
                    sx={{
                      width: '100%',
                      maxWidth: orientation === 'portrait' ? 380 : 560,
                      aspectRatio: orientationInfo.aspectRatio,
                      bgcolor: '#ffffff',
                      borderRadius: 1.5,
                      overflow: 'hidden',
                      position: 'relative',
                      border: '2px solid #334155',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {!previewLoaded && !previewError && (
                      <Stack
                        spacing={1}
                        sx={{
                          position: 'absolute',
                          inset: 0,
                          alignItems: 'center',
                          justifyContent: 'center',
                          bgcolor: 'rgba(255,255,255,0.88)',
                          zIndex: 1,
                        }}
                      >
                        <CircularProgress size={28} />
                        <Typography variant="caption" color="text.secondary">
                          正在渲染電子紙預覽圖…
                        </Typography>
                      </Stack>
                    )}

                    {previewError ? (
                      <Alert severity="error" sx={{ m: 2 }}>
                        無法載入預覽圖片，請確認已設定預設地區且後端 API 運作正常。
                      </Alert>
                    ) : (
                      <Box
                        component="img"
                        src={previewUrl}
                        alt={`Kindle 電子紙畫面預覽（${orientationInfo.label}）`}
                        onLoad={() => setPreviewLoaded(true)}
                        onError={() => {
                          setPreviewLoaded(true);
                          setPreviewError(true);
                        }}
                        sx={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'contain',
                          display: 'block',
                        }}
                      />
                    )}
                  </Box>
                </Box>
              </Stack>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {settings && (
        <KindlePullPanel
          settings={settings}
          selectedHost={selectedHost}
          frontlight={frontlight}
          controlEnabled={controlEnabled}
          actionBusy={actionBusy}
          onBusyChange={setActionBusy}
          onSettingsUpdated={(updated) => {
            setSettings(updated);
            setPreviewRevision(Date.now());
          }}
          onRefreshSettings={refreshSettingsOnly}
          onNotify={onNotify}
        />
      )}
    </Stack>
  );
}
