import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CloudOffIcon from '@mui/icons-material/CloudOff';
import ErrorIcon from '@mui/icons-material/Error';
import EventRepeatIcon from '@mui/icons-material/EventRepeat';
import FactCheckIcon from '@mui/icons-material/FactCheck';
import KeyIcon from '@mui/icons-material/Key';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestoreIcon from '@mui/icons-material/Restore';
import RocketLaunchIcon from '@mui/icons-material/RocketLaunch';
import ScienceIcon from '@mui/icons-material/Science';
import SecurityIcon from '@mui/icons-material/Security';
import VerifiedUserIcon from '@mui/icons-material/VerifiedUser';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControlLabel,
  Grid,
  Paper,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import {
  TAIWAN_COUNTIES,
  findTaiwanLocationById,
  findTaiwanTownshipsByCounty,
  type EinkDeviceResponse,
  type EinkOrientation,
  type LocationRef,
  type StandaloneDeployMode,
  type StandaloneDeployResponse,
  type StandaloneDeviceStateResponse,
  type StandalonePreflightCheck,
  type StandalonePreflightResponse,
  type StandaloneSyncScheduleResponse,
  type StandaloneTrialReport,
} from '@weather/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ApiClientError,
  deployEinkDeviceStandalone,
  fetchEinkDeviceStandaloneStatus,
  restoreEinkDeviceStandalone,
  runEinkDeviceStandalonePreflight,
  syncEinkDeviceStandaloneSchedule,
} from '../api.js';
import { formatErrorMessage, formatTaipeiDateTime } from '../utils/format.js';

export interface EinkStandalonePanelProps {
  device: EinkDeviceResponse;
  selectedHost: string;
  orientation: EinkOrientation;
  hours: number;
  frontlight: number;
  warmth?: number;
  controlEnabled: boolean;
  actionBusy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefreshDevices: () => Promise<void>;
  onNotify: (severity: 'success' | 'error' | 'info', message: string) => void;
}

type LocationPickerMode = 'default' | 'taiwan' | 'custom';

const CHECK_STATUS_META: Record<
  StandalonePreflightCheck['status'],
  { label: string; color: 'success' | 'warning' | 'error' }
> = {
  pass: { label: '通過', color: 'success' },
  warn: { label: '提醒', color: 'warning' },
  fail: { label: '未通過', color: 'error' },
};

const PROD_INTERVAL_PRESETS = [
  { label: '15 分鐘', seconds: 900 },
  { label: '30 分鐘', seconds: 1800 },
  { label: '60 分鐘', seconds: 3600 },
] as const;

const SYNC_HORIZON_PRESETS = [7, 14, 30] as const;

function renderCheckIcon(status: StandalonePreflightCheck['status']) {
  if (status === 'pass') {
    return <CheckCircleIcon fontSize="small" color="success" />;
  }
  if (status === 'warn') {
    return <WarningAmberIcon fontSize="small" color="warning" />;
  }
  return <ErrorIcon fontSize="small" color="error" />;
}

function renderTrialSummaryBanner(trial: StandaloneTrialReport) {
  if (trial.passed) {
    return (
      <Alert severity="success" icon={<VerifiedUserIcon />}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          安全試驗已通過（可安心切換正式常駐模式）
        </Typography>
        <Typography variant="caption" component="div">
          完成 {trial.cyclesSucceeded}/{trial.cyclesCompleted} 輪、RTC 深度休眠喚醒{' '}
          {trial.rtcMemSleepCount} 次
          {trial.wifiReconnectSeconds.length > 0
            ? `、Wi-Fi 重連 ${trial.wifiReconnectSeconds.join('s / ')}s`
            : ''}
          {trial.peakRssKb ? `、峰值記憶體 ${(trial.peakRssKb / 1024).toFixed(1)} MiB` : ''}
          ，並已自動熱恢復原廠閱讀介面
          {trial.finishedAt ? `（${formatTaipeiDateTime(trial.finishedAt)}）` : ''}。
        </Typography>
      </Alert>
    );
  }
  if (trial.status === 'running') {
    return (
      <Alert severity="info" icon={<ScienceIcon />}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          安全試驗進行中（目前已完成 {trial.cyclesSucceeded}/{trial.cyclesTarget ?? '?'} 輪）
        </Typography>
        <Typography variant="caption" component="div">
          試驗結束或到達牆上時間上限後，裝置將自動熱恢復原廠介面並重新連回 Wi-Fi，屆時點擊「查詢裝置狀態」即可查看完整報告。
        </Typography>
      </Alert>
    );
  }
  return (
    <Alert severity="warning" icon={<WarningAmberIcon />}>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>
        最近一次試驗未通過（狀態：{trial.status}，原因：{trial.lastError ?? trial.exitReason}）
      </Typography>
      <Typography variant="caption" component="div">
        已完成 {trial.cyclesSucceeded}/{trial.cyclesCompleted} 輪，裝置
        {trial.restored ? '已安全熱恢復原廠介面' : '尚未回報恢復'}。建議先排查原因並再次通過安全試驗，再啟用開機自啟。
      </Typography>
    </Alert>
  );
}

export function EinkStandalonePanel({
  device,
  selectedHost,
  orientation,
  hours,
  frontlight,
  warmth,
  controlEnabled,
  actionBusy,
  onBusyChange,
  onRefreshDevices,
  onNotify,
}: EinkStandalonePanelProps) {
  const canAutostart = device.capabilities.canStandaloneAutostart;
  const isKindle = device.driver === 'kindle';
  const platformLabel = isKindle ? 'Kindle' : 'Kobo';

  const [deployMode, setDeployMode] = useState<StandaloneDeployMode>('production');
  const [locationMode, setLocationMode] = useState<LocationPickerMode>(() =>
    device.locationId ? 'taiwan' : 'default',
  );
  const [selectedCounty, setSelectedCounty] = useState<LocationRef | null>(() => {
    if (!device.locationId) return null;
    const found = findTaiwanLocationById(device.locationId);
    if (!found) return null;
    return TAIWAN_COUNTIES.find((c) => c.county === found.county) ?? null;
  });
  const [selectedTownship, setSelectedTownship] = useState<LocationRef | null>(() => {
    if (!device.locationId) return null;
    const found = findTaiwanLocationById(device.locationId);
    return found?.township ? found : null;
  });
  const [customLocName, setCustomLocName] = useState('');
  const [customLatStr, setCustomLatStr] = useState('');
  const [customLonStr, setCustomLonStr] = useState('');

  // Trial mode parameters (safe bounded defaults)
  const [trialCyclesStr, setTrialCyclesStr] = useState('2');
  const [trialMinutesStr, setTrialMinutesStr] = useState('10');
  const [trialIntervalStr, setTrialIntervalStr] = useState('30');

  // Production mode parameters
  const [prodIntervalSecStr, setProdIntervalSecStr] = useState(
    String(Math.max(device.pullIntervalSeconds, 60)),
  );
  const [nightSleepEnabled, setNightSleepEnabled] = useState(device.pullNightSleepEnabled);
  const [nightStartStr, setNightStartStr] = useState(String(device.pullNightStartHour));
  const [nightEndStr, setNightEndStr] = useState(String(device.pullNightEndHour));
  const [installAutostart, setInstallAutostart] = useState(false);
  const [showBootGuardOnStart, setShowBootGuardOnStart] = useState(false);
  const [confirmUntestedProd, setConfirmUntestedProd] = useState(false);

  // CWA API Key options
  const [includeCwaApiKey, setIncludeCwaApiKey] = useState(false);
  const [explicitCwaKey, setExplicitCwaKey] = useState('');

  // Live state, preflight, schedule sync, and deploy result
  const [remoteState, setRemoteState] = useState<StandaloneDeviceStateResponse | null>(null);
  const [remoteStateLoading, setRemoteStateLoading] = useState(false);
  const [preflight, setPreflight] = useState<StandalonePreflightResponse | null>(null);
  const [lastDeploy, setLastDeploy] = useState<StandaloneDeployResponse | null>(null);
  const [syncHorizonDays, setSyncHorizonDays] = useState<number>(14);
  const [lastSync, setLastSync] = useState<StandaloneSyncScheduleResponse | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);

  // Restore confirmation dialog
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [wipeConfigOnRestore, setWipeConfigOnRestore] = useState(false);

  useEffect(() => {
    setPreflight(null);
    setLastDeploy(null);
    setLastSync(null);
    setRemoteState(null);
    setLocalError(null);
    setInstallAutostart(false);
    setShowBootGuardOnStart(false);
    setConfirmUntestedProd(false);
  }, [device.id, selectedHost]);

  const townshipsForCounty = useMemo(
    () => (selectedCounty ? findTaiwanTownshipsByCounty(selectedCounty.id) : []),
    [selectedCounty],
  );

  const effectiveLocationParams = useMemo(() => {
    if (locationMode === 'taiwan') {
      const id = selectedTownship?.id ?? selectedCounty?.id;
      return id ? { locationId: id } : {};
    }
    if (locationMode === 'custom') {
      const lat = Number(customLatStr);
      const lon = Number(customLonStr);
      if (customLocName.trim() && Number.isFinite(lat) && Number.isFinite(lon)) {
        return {
          customLocation: {
            name: customLocName.trim(),
            lat,
            lon,
          },
        };
      }
    }
    return {};
  }, [locationMode, selectedCounty, selectedTownship, customLocName, customLatStr, customLonStr]);

  const latestTrialReport: StandaloneTrialReport | undefined =
    remoteState?.trialReport ?? preflight?.deviceInfo.trialReport;
  const hasPassedTrial = latestTrialReport?.passed === true;

  const refreshRemoteState = useCallback(async () => {
    if (!controlEnabled || !selectedHost) {
      return;
    }
    setRemoteStateLoading(true);
    setLocalError(null);
    try {
      const state = await fetchEinkDeviceStandaloneStatus(device.id, selectedHost);
      setRemoteState(state);
    } catch (error) {
      onNotify('error', `查詢 Standalone 裝置狀態失敗：${formatErrorMessage(error)}`);
    } finally {
      setRemoteStateLoading(false);
    }
  }, [controlEnabled, device.id, onNotify, selectedHost]);

  const validateLocationInputs = (): string | null => {
    if (locationMode === 'taiwan' && !selectedCounty) {
      return '請選擇台灣縣市（或切換回「沿用系統主要預設地區」）';
    }
    if (locationMode === 'custom') {
      const lat = Number(customLatStr);
      const lon = Number(customLonStr);
      if (!customLocName.trim()) {
        return '自訂經緯度模式請填寫地區顯示名稱';
      }
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return '緯度必須介於 -90 與 90 之間';
      }
      if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
        return '經度必須介於 -180 與 180 之間';
      }
    }
    return null;
  };

  const handleRunPreflight = async () => {
    const locErr = validateLocationInputs();
    if (locErr) {
      setLocalError(locErr);
      return;
    }
    setLocalError(null);
    onBusyChange(true);
    try {
      const report = await runEinkDeviceStandalonePreflight(device.id, {
        host: selectedHost,
        mode: deployMode,
        ...effectiveLocationParams,
        includeCwaApiKey,
        ...(explicitCwaKey.trim() ? { cwaApiKey: explicitCwaKey.trim() } : {}),
        installAutostart: canAutostart && deployMode === 'production' ? installAutostart : false,
      });
      setPreflight(report);
      if (report.ready) {
        onNotify(
          'success',
          `環境檢測通過（${report.summary.passCount} 項通過、${report.summary.warnCount} 項提醒），可安全佈署`,
        );
      } else {
        onNotify(
          'error',
          `環境檢測發現 ${report.summary.failCount} 項必要條件未通過，請依清單修正後再佈署`,
        );
      }
    } catch (error) {
      const msg = formatErrorMessage(error);
      setLocalError(msg);
      onNotify('error', `環境檢測失敗：${msg}`);
    } finally {
      onBusyChange(false);
    }
  };

  const handleDeploy = async () => {
    const locErr = validateLocationInputs();
    if (locErr) {
      setLocalError(locErr);
      return;
    }

    const trialCycles = Number(trialCyclesStr);
    const trialMinutes = Number(trialMinutesStr);
    const trialInterval = Number(trialIntervalStr);
    const prodInterval = Number(prodIntervalSecStr);
    const nightStart = Number(nightStartStr);
    const nightEnd = Number(nightEndStr);

    if (deployMode === 'trial') {
      if (!Number.isInteger(trialCycles) || trialCycles < 1 || trialCycles > 20) {
        setLocalError('安全試驗輪數必須為 1–20 之間的整數');
        return;
      }
      if (!Number.isFinite(trialMinutes) || trialMinutes < 1 || trialMinutes > 60) {
        setLocalError('安全試驗時間上限必須介於 1–60 分鐘');
        return;
      }
      if (!Number.isInteger(trialInterval) || trialInterval < 15 || trialInterval > 1800) {
        setLocalError('安全試驗輪間休眠秒數必須為 15–1800 之間的整數');
        return;
      }
    } else {
      if (!Number.isInteger(prodInterval) || prodInterval < 60 || prodInterval > 86400) {
        setLocalError('正式模式更新間隔必須為 60–86400 秒之間的整數');
        return;
      }
      if (
        !Number.isInteger(nightStart) ||
        nightStart < 0 ||
        nightStart > 23 ||
        !Number.isInteger(nightEnd) ||
        nightEnd < 0 ||
        nightEnd > 23
      ) {
        setLocalError('夜間長休眠起訖小時必須為 0–23 之間的整數');
        return;
      }
      if (canAutostart && installAutostart && !hasPassedTrial && !confirmUntestedProd) {
        setLocalError(
          '已勾選冷開機自動接管（udev），請先勾選「我了解此裝置尚未跑過安全試驗，仍要啟用冷開機自動接管」，或取消冷開機自啟改用安全常駐模式。',
        );
        return;
      }
    }

    setLocalError(null);
    onBusyChange(true);
    try {
      const effectiveInstallAutostart =
        canAutostart && deployMode === 'production' ? installAutostart : false;
      const result = await deployEinkDeviceStandalone(device.id, {
        host: selectedHost,
        mode: deployMode,
        ...effectiveLocationParams,
        orientation,
        hours: Math.min(hours, 72),
        refreshIntervalSeconds: prodInterval,
        nightSleepEnabled,
        nightStartHour: nightStart,
        nightEndHour: nightEnd,
        frontlight,
        ...(warmth !== undefined ? { warmth } : {}),
        includeCwaApiKey,
        ...(explicitCwaKey.trim() ? { cwaApiKey: explicitCwaKey.trim() } : {}),
        installAutostart: effectiveInstallAutostart,
        startImmediately: true,
        showBootGuardOnStart: canAutostart ? showBootGuardOnStart : false,
        trialMaxCycles: trialCycles,
        trialMaxDurationSeconds: Math.round(trialMinutes * 60),
        trialIntervalSeconds: trialInterval,
        syncScheduleOnDeploy: true,
        scheduleHorizonDays: syncHorizonDays,
      });
      setLastDeploy(result);
      if (result.preflight) {
        setPreflight(result.preflight);
      }
      onNotify('success', result.message);
      await onRefreshDevices();
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        error.code === 'EINK_PREFLIGHT_FAILED' &&
        error.details &&
        typeof error.details === 'object' &&
        'preflight' in error.details
      ) {
        setPreflight(
          (error.details as { preflight: StandalonePreflightResponse }).preflight,
        );
      }
      const msg = formatErrorMessage(error);
      setLocalError(msg);
      onNotify('error', `Standalone 佈署失敗：${msg}`);
    } finally {
      onBusyChange(false);
    }
  };

  const handleSyncSchedule = async () => {
    setLocalError(null);
    setSyncLoading(true);
    onBusyChange(true);
    try {
      const result = await syncEinkDeviceStandaloneSchedule(device.id, {
        host: selectedHost,
        horizonDays: syncHorizonDays,
        triggerReload: true,
      });
      setLastSync(result);
      setRemoteState((prev) =>
        prev
          ? {
              ...prev,
              scheduleSynced: true,
              scheduleSyncedAt: result.syncedAt,
              scheduleOverrideLocationName: result.overrideLocation.name,
              scheduleEventCount: result.syncedEventCount,
              scheduleUpcomingEventCount: result.syncedEventCount,
            }
          : prev,
      );
      onNotify('success', result.message);
    } catch (error) {
      const msg = formatErrorMessage(error);
      setLocalError(msg);
      onNotify('error', `同步地點與行程失敗：${msg}`);
    } finally {
      setSyncLoading(false);
      onBusyChange(false);
    }
  };

  const handleConfirmRestore = async () => {
    setRestoreDialogOpen(false);
    setLocalError(null);
    onBusyChange(true);
    try {
      const result = await restoreEinkDeviceStandalone(device.id, {
        host: selectedHost,
        wipeConfig: wipeConfigOnRestore,
        reason: 'dashboard_restore',
      });
      setLastDeploy(null);
      setLastSync(null);
      onNotify('success', result.message);
      await onRefreshDevices();
    } catch (error) {
      const msg = formatErrorMessage(error);
      setLocalError(msg);
      onNotify('error', `安全還原失敗：${msg}`);
    } finally {
      onBusyChange(false);
    }
  };

  if (!device.capabilities.canStandaloneDeploy) {
    return null;
  }

  const hostChecks = preflight?.checks.filter((c) => c.scope === 'host') ?? [];
  const deviceChecks = preflight?.checks.filter((c) => c.scope === 'device') ?? [];

  return (
    <Card variant="outlined" sx={{ borderColor: 'primary.light', borderWidth: 1.5 }}>
      <CardContent>
        <Stack spacing={2.5}>
          {/* 標題列與裝置狀態按鈕 */}
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1.5}
            sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' } }}
          >
            <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
              <CloudOffIcon color="primary" />
              <Box>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography variant="h6">Standalone 無伺服器獨立模式（ADR-012）</Typography>
                  {device.operationMode === 'standalone' && (
                    <Chip size="small" color="success" label="獨立模式已佈署" />
                  )}
                  {hasPassedTrial && (
                    <Chip
                      size="small"
                      color="success"
                      variant="outlined"
                      icon={<VerifiedUserIcon />}
                      label="已通過防變磚試驗"
                    />
                  )}
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  將統一純 Rust 靜態執行檔與繁體字型寫入 {platformLabel}，拔線、關掉電腦後僅需 Wi-Fi 即可獨立更新天氣並進入 RTC 深度休眠。
                </Typography>
              </Box>
            </Stack>

            <Stack direction="row" spacing={1}>
              <Button
                size="small"
                variant="outlined"
                startIcon={
                  remoteStateLoading ? <CircularProgress size={14} /> : <RefreshIcon />
                }
                disabled={!controlEnabled || !selectedHost || actionBusy || remoteStateLoading}
                onClick={() => void refreshRemoteState()}
              >
                查詢裝置狀態
              </Button>
              <Button
                size="small"
                variant="contained"
                color="secondary"
                startIcon={<FactCheckIcon />}
                disabled={!controlEnabled || !selectedHost || actionBusy}
                onClick={() => void handleRunPreflight()}
              >
                執行環境檢測
              </Button>
            </Stack>
          </Stack>

          {/* 裝置端即時 Standalone 狀態卡片 */}
          {remoteState && (
            <Paper variant="outlined" sx={{ p: 1.75, bgcolor: 'background.default', borderRadius: 2 }}>
              <Stack spacing={1.25}>
                <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
                  <Chip
                    size="small"
                    color={remoteState.installed ? 'success' : 'default'}
                    label={remoteState.installed ? '執行檔已安裝' : '尚未安裝執行檔'}
                  />
                  <Chip
                    size="small"
                    color={remoteState.running ? 'primary' : 'default'}
                    label={
                      remoteState.running
                        ? `背景運作中 (PID ${remoteState.pid ?? '?'})`
                        : '目前未在背景運行'
                    }
                  />
                  {canAutostart ? (
                    <Chip
                      size="small"
                      color={remoteState.autostartInstalled ? 'warning' : 'default'}
                      variant="outlined"
                      label={
                        remoteState.autostartInstalled
                          ? 'udev 開機自啟：已啟用'
                          : 'udev 開機自啟：未啟用（安全常駐）'
                      }
                    />
                  ) : (
                    <Chip
                      size="small"
                      color="success"
                      variant="outlined"
                      label="安全常駐（零改動系統・重開即回原廠）"
                    />
                  )}
                  {remoteState.hasConfig && (
                    <Chip
                      size="small"
                      variant="outlined"
                      label={`設定地區：${remoteState.configuredLocationName ?? '已設定'}`}
                    />
                  )}
                  {remoteState.hasConfig && (
                    <Chip
                      size="small"
                      variant="outlined"
                      icon={<KeyIcon />}
                      label={remoteState.hasCwaApiKey ? '裝置含 CWA Key' : '零金鑰（純 Open-Meteo）'}
                    />
                  )}
                  {remoteState.scheduleSynced && (
                    <Chip
                      size="small"
                      color="info"
                      variant="outlined"
                      icon={<EventRepeatIcon />}
                      label={`行程同步：${remoteState.scheduleOverrideLocationName ?? '預設'}（未來 ${remoteState.scheduleUpcomingEventCount ?? 0} 筆）`}
                    />
                  )}
                  <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
                    查詢時間：{formatTaipeiDateTime(remoteState.checkedAt)}
                  </Typography>
                </Stack>

                {remoteState.recentLogs.length > 0 && (
                  <Box>
                    <Button size="small" onClick={() => setShowLogs((prev) => !prev)}>
                      {showLogs ? '隱藏最近日誌' : `檢視最近日誌（${remoteState.recentLogs.length} 行）`}
                    </Button>
                    <Collapse in={showLogs}>
                      <Box
                        component="pre"
                        sx={{
                          mt: 1,
                          p: 1.25,
                          bgcolor: '#0f172a',
                          color: '#e2e8f0',
                          borderRadius: 1.5,
                          fontSize: '0.72rem',
                          overflowX: 'auto',
                          maxHeight: 200,
                        }}
                      >
                        {remoteState.recentLogs.join('\n')}
                      </Box>
                    </Collapse>
                  </Box>
                )}
              </Stack>
            </Paper>
          )}

          {/* 最近一次安全試驗結果橫幅 */}
          {latestTrialReport && renderTrialSummaryBanner(latestTrialReport)}

          {/* 離線地點與行程同步操作區（ADR-013） */}
          <Paper
            variant="outlined"
            sx={{ p: 2, borderRadius: 2, borderColor: 'info.light', bgcolor: 'background.default' }}
          >
            <Stack spacing={1.5}>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1.25}
                sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
              >
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <EventRepeatIcon color="info" />
                  <Box>
                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                      同步地點與行程（Schedule Sync · ADR-013）
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      將後台最新「主要預設地區」與未來跨區行程推送至裝置獨立 <code>schedule.json</code>，並通知即時熱重載（絕不觸碰含 CWA_API_KEY 之 <code>config.json</code>）。
                    </Typography>
                  </Box>
                </Stack>

                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <ToggleButtonGroup
                    exclusive
                    size="small"
                    value={syncHorizonDays}
                    disabled={actionBusy || syncLoading}
                    aria-label="選擇行程同步天數"
                    onChange={(_, next: number | null) => {
                      if (next !== null) setSyncHorizonDays(next);
                    }}
                  >
                    {SYNC_HORIZON_PRESETS.map((days) => (
                      <ToggleButton key={days} value={days}>
                        {days} 天
                      </ToggleButton>
                    ))}
                  </ToggleButtonGroup>

                  <Button
                    size="small"
                    variant="contained"
                    color="info"
                    startIcon={
                      syncLoading ? (
                        <CircularProgress size={14} color="inherit" />
                      ) : (
                        <EventRepeatIcon />
                      )
                    }
                    disabled={!controlEnabled || !selectedHost || actionBusy || syncLoading}
                    onClick={() => void handleSyncSchedule()}
                  >
                    同步最新地點與行程
                  </Button>
                </Stack>
              </Stack>

              {/* 上次同步狀態摘要 */}
              <Typography variant="caption" color="text.secondary" component="div">
                {lastSync ? (
                  <>
                    本次同步：預設地區 <strong>{lastSync.overrideLocation.name}</strong>｜未來{' '}
                    {lastSync.horizonDays} 天共 <strong>{lastSync.syncedEventCount}</strong> 筆行程｜時間：
                    {formatTaipeiDateTime(lastSync.syncedAt)}
                  </>
                ) : remoteState ? (
                  remoteState.scheduleSynced ? (
                    <>
                      上次同步：預設地區{' '}
                      <strong>{remoteState.scheduleOverrideLocationName ?? '未覆寫'}</strong>｜未來有效{' '}
                      <strong>{remoteState.scheduleUpcomingEventCount ?? 0}</strong> / 共{' '}
                      {remoteState.scheduleEventCount ?? 0} 筆行程
                      {remoteState.scheduleSyncedAt
                        ? `｜時間：${formatTaipeiDateTime(remoteState.scheduleSyncedAt)}`
                        : ''}
                    </>
                  ) : (
                    '裝置尚未同步 schedule.json（目前沿用 config.json 靜態地區）'
                  )
                ) : (
                  '點擊上方「查詢裝置狀態」可檢視裝置內上次同步紀錄，或直接點擊右側按鈕立即推送最新地點與行程。'
                )}
              </Typography>

              <Alert severity="info" variant="outlined" sx={{ py: 0.5 }}>
                <Typography variant="caption" component="div">
                  純電池休眠時請先插上 USB 等待約 10 秒自動連回 Wi-Fi，再按下同步；確認畫面更新後拔線即可恢復省電休眠。
                </Typography>
              </Alert>

              {lastSync && (
                <Stack spacing={1}>
                  <Alert severity={lastSync.sighupSent ? 'success' : 'info'}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {lastSync.message}
                    </Typography>
                    {lastSync.syncedEvents.length > 0 && (
                      <Stack spacing={0.25} sx={{ mt: 0.75 }}>
                        {lastSync.syncedEvents.slice(0, 5).map((evt) => (
                          <Typography key={evt.id} variant="caption" component="div">
                            • <strong>{evt.title}</strong>（{evt.locationName}｜
                            {formatTaipeiDateTime(evt.startTime)}）
                          </Typography>
                        ))}
                        {lastSync.syncedEvents.length > 5 && (
                          <Typography variant="caption" color="text.secondary">
                            …另有 {lastSync.syncedEvents.length - 5} 筆行程已同步
                          </Typography>
                        )}
                      </Stack>
                    )}
                  </Alert>

                  {lastSync.skippedEvents.length > 0 && (
                    <Alert severity="warning">
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        有 {lastSync.skippedEvents.length} 筆行程因無法解析地點或座標而被略過：
                      </Typography>
                      <Stack spacing={0.25} sx={{ mt: 0.5 }}>
                        {lastSync.skippedEvents.map((skipped) => (
                          <Typography key={skipped.eventId} variant="caption" component="div">
                            • <strong>{skipped.title}</strong>：{skipped.reason}
                          </Typography>
                        ))}
                      </Stack>
                    </Alert>
                  )}
                </Stack>
              )}
            </Stack>
          </Paper>

          {/* 雙端環境檢測結果（Host + Device） */}
          {preflight && (
            <Paper
              variant="outlined"
              sx={{
                p: 2,
                borderRadius: 2,
                borderColor: preflight.ready ? 'success.main' : 'error.main',
              }}
            >
              <Stack spacing={1.5}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={1}
                  sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
                >
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <FactCheckIcon color={preflight.ready ? 'success' : 'error'} />
                    <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                      雙端環境檢測報告（{preflight.host} ·{' '}
                      {preflight.mode === 'trial'
                        ? '安全試驗模式'
                        : canAutostart && installAutostart
                          ? '正式常駐（含冷開機自啟）'
                          : '安全常駐模式'}
                      ）
                    </Typography>
                  </Stack>
                  <Stack direction="row" spacing={0.75}>
                    <Chip size="small" color="success" label={`通過 ${preflight.summary.passCount}`} />
                    {preflight.summary.warnCount > 0 && (
                      <Chip size="small" color="warning" label={`提醒 ${preflight.summary.warnCount}`} />
                    )}
                    {preflight.summary.failCount > 0 && (
                      <Chip size="small" color="error" label={`未通過 ${preflight.summary.failCount}`} />
                    )}
                  </Stack>
                </Stack>

                <Grid container spacing={1.5}>
                  {[
                    { title: '本機端（Host）', items: hostChecks },
                    { title: `裝置端（${platformLabel}）`, items: deviceChecks },
                  ].map((group) => (
                    <Grid key={group.title} size={{ xs: 12, md: 6 }}>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ fontWeight: 700, display: 'block', mb: 0.75 }}
                      >
                        {group.title}
                      </Typography>
                      <Stack spacing={0.75}>
                        {group.items.map((item) => (
                          <Paper
                            key={item.id}
                            variant="outlined"
                            sx={{ p: 1, borderRadius: 1.5, bgcolor: 'background.default' }}
                          >
                            <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                              <Box sx={{ mt: 0.2 }}>{renderCheckIcon(item.status)}</Box>
                              <Box sx={{ flex: 1, minWidth: 0 }}>
                                <Stack
                                  direction="row"
                                  spacing={0.75}
                                  sx={{ alignItems: 'center', flexWrap: 'wrap' }}
                                >
                                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                    {item.label}
                                  </Typography>
                                  <Chip
                                    size="small"
                                    color={CHECK_STATUS_META[item.status].color}
                                    variant="outlined"
                                    label={CHECK_STATUS_META[item.status].label}
                                    sx={{ height: 20, fontSize: '0.68rem' }}
                                  />
                                </Stack>
                                <Typography variant="caption" color="text.secondary" component="div">
                                  {item.detail}
                                </Typography>
                                {item.remediation && (
                                  <Typography
                                    variant="caption"
                                    color={item.status === 'fail' ? 'error.main' : 'warning.dark'}
                                    component="div"
                                    sx={{ mt: 0.25, fontWeight: 500 }}
                                  >
                                    建議：{item.remediation}
                                  </Typography>
                                )}
                              </Box>
                            </Stack>
                          </Paper>
                        ))}
                      </Stack>
                    </Grid>
                  ))}
                </Grid>
              </Stack>
            </Paper>
          )}

          <Divider />

          {/* Step 1: 佈署模式選擇（安全常駐預設 + 選用安全試驗） */}
          <Stack spacing={1.25}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              1. 選擇佈署模式（預設安全常駐・重開即回原廠）
            </Typography>
            <ToggleButtonGroup
              exclusive
              fullWidth
              size="small"
              color="primary"
              value={deployMode}
              disabled={actionBusy}
              aria-label="選擇 Standalone 佈署模式"
              onChange={(_, next: StandaloneDeployMode | null) => {
                if (next) {
                  setDeployMode(next);
                  setLocalError(null);
                }
              }}
            >
              <ToggleButton value="production">
                <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                  <RocketLaunchIcon fontSize="small" />
                  <span>安全常駐模式（推薦・重開即回原廠）</span>
                </Stack>
              </ToggleButton>
              <ToggleButton value="trial">
                <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                  <ScienceIcon fontSize="small" />
                  <span>安全試驗模式（可選・2 輪自動還原驗測）</span>
                </Stack>
              </ToggleButton>
            </ToggleButtonGroup>

            {deployMode === 'trial' ? (
              <Alert severity="info" icon={<ScienceIcon />}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  安全試驗模式（快速驗測工具）：不安裝開機自啟，跑完固定輪數或到期後會自動嘗試恢復原廠介面
                </Typography>
                <Typography variant="caption" component="div">
                  適合首次驗測純電池 RTC 深度休眠喚醒、Wi-Fi 重連與 FBInk 刷屏，結束後自動寫入{' '}
                  <code>trial-result.json</code> 並恢復 {platformLabel} 原廠閱讀介面。
                </Typography>
              </Alert>
            ) : !canAutostart ? (
              <Alert severity="success" icon={<SecurityIcon />}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  安全常駐模式（不改動唯讀系統）：不安裝開機自啟，重開機即可回到原廠 Kindle 介面
                </Typography>
                <Typography variant="caption" component="div">
                  執行檔與設定隔離寫入 <code>/var/local/reink-weather</code>（不寫入唯讀 rootfs、不安裝開機自啟）。拔除 USB 後自動進入純電池 RTC 深度休眠長期獨立運作；插上 USB 充電約 10 秒自動喚醒並可透過後台一鍵還原。
                </Typography>
              </Alert>
            ) : !installAutostart ? (
              <Alert severity="success" icon={<SecurityIcon />}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  安全常駐模式（預設・不修改開機流程）：不安裝開機自啟以降低系統風險，重開機即可回到原廠 Kobo 介面
                </Typography>
                <Typography variant="caption" component="div">
                  拔線後自動透過 RTC 深度休眠長期獨立運作，插上 USB 充電約 10 秒即自動喚醒並可一鍵還原。若需斷電重開機後仍自動接管，可於下方開啟進階「冷開機自動接管（udev）」。
                </Typography>
              </Alert>
            ) : (
              <Alert severity={hasPassedTrial ? 'success' : 'warning'}>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {hasPassedTrial
                    ? '已啟用進階冷開機自動接管（此裝置已通過安全試驗）'
                    : '已勾選冷開機自動接管（udev），但尚未偵測到安全試驗通過紀錄！'}
                </Typography>
                <Typography variant="caption" component="div">
                  冷開機自動接管會安裝非侵入式 udev 開機規則（含 30 秒倒數與長按 3 秒還原鈕）。若為首次於此機型啟用開機自啟，強烈建議先切換「安全試驗模式」跑完 2 輪確認穩定，或維持預設安全常駐模式。
                </Typography>
              </Alert>
            )}
          </Stack>

          {/* Step 2: 地區與獨立運作設定 */}
          <Stack spacing={2}>
            <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
              2. 獨立運作地區與排程設定
            </Typography>

            <Stack spacing={1.25}>
              <ToggleButtonGroup
                exclusive
                size="small"
                value={locationMode}
                disabled={actionBusy}
                onChange={(_, next: LocationPickerMode | null) => {
                  if (next) setLocationMode(next);
                }}
              >
                <ToggleButton value="default">沿用系統主要預設地區</ToggleButton>
                <ToggleButton value="taiwan">指定台灣縣市／鄉鎮</ToggleButton>
                <ToggleButton value="custom">自訂經緯度（海外）</ToggleButton>
              </ToggleButtonGroup>

              {locationMode === 'taiwan' && (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                  <Autocomplete
                    size="small"
                    fullWidth
                    options={[...TAIWAN_COUNTIES]}
                    value={selectedCounty}
                    disabled={actionBusy}
                    getOptionLabel={(opt) => opt.name}
                    isOptionEqualToValue={(a, b) => a.id === b.id}
                    onChange={(_, next) => {
                      setSelectedCounty(next);
                      setSelectedTownship(null);
                    }}
                    renderInput={(params) => <TextField {...params} label="台灣縣市" />}
                  />
                  <Autocomplete
                    size="small"
                    fullWidth
                    options={[...townshipsForCounty]}
                    value={selectedTownship}
                    disabled={actionBusy || !selectedCounty}
                    getOptionLabel={(opt) => opt.township ?? opt.name}
                    isOptionEqualToValue={(a, b) => a.id === b.id}
                    onChange={(_, next) => setSelectedTownship(next)}
                    renderInput={(params) => (
                      <TextField {...params} label="鄉鎮市區（選填，推薦精細預報）" />
                    )}
                  />
                </Stack>
              )}

              {locationMode === 'custom' && (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                  <TextField
                    size="small"
                    label="顯示名稱"
                    placeholder="例：東京澀谷"
                    value={customLocName}
                    onChange={(e) => setCustomLocName(e.target.value)}
                    disabled={actionBusy}
                    fullWidth
                  />
                  <TextField
                    size="small"
                    label="緯度 (lat)"
                    type="number"
                    placeholder="35.6595"
                    value={customLatStr}
                    onChange={(e) => setCustomLatStr(e.target.value)}
                    disabled={actionBusy}
                    sx={{ minWidth: 140 }}
                  />
                  <TextField
                    size="small"
                    label="經度 (lon)"
                    type="number"
                    placeholder="139.7004"
                    value={customLonStr}
                    onChange={(e) => setCustomLonStr(e.target.value)}
                    disabled={actionBusy}
                    sx={{ minWidth: 140 }}
                  />
                </Stack>
              )}
            </Stack>

            {/* 試驗模式 vs 正式模式專屬參數 */}
            {deployMode === 'trial' ? (
              <Grid container spacing={1.5}>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <TextField
                    size="small"
                    fullWidth
                    type="number"
                    label="試驗輪數上限（輪）"
                    helperText="預設 2 輪：完整驗證刷屏 → RTC 休眠 → 冷重連 → 自動還原"
                    value={trialCyclesStr}
                    onChange={(e) => setTrialCyclesStr(e.target.value)}
                    disabled={actionBusy}
                  />
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <TextField
                    size="small"
                    fullWidth
                    type="number"
                    label="最長試驗時間（分鐘）"
                    helperText="以牆上時間計算（含休眠），時間到必定強制還原"
                    value={trialMinutesStr}
                    onChange={(e) => setTrialMinutesStr(e.target.value)}
                    disabled={actionBusy}
                  />
                </Grid>
                <Grid size={{ xs: 12, sm: 4 }}>
                  <TextField
                    size="small"
                    fullWidth
                    type="number"
                    label="試驗輪間休眠（秒）"
                    helperText="建議 30 秒，約 1–2 分鐘內即可驗收完畢"
                    value={trialIntervalStr}
                    onChange={(e) => setTrialIntervalStr(e.target.value)}
                    disabled={actionBusy}
                  />
                </Grid>
              </Grid>
            ) : (
              <Stack spacing={1.5}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: 'center' }}>
                  <TextField
                    size="small"
                    type="number"
                    label="更新間隔（秒）"
                    value={prodIntervalSecStr}
                    onChange={(e) => setProdIntervalSecStr(e.target.value)}
                    disabled={actionBusy}
                    sx={{ width: { xs: '100%', sm: 180 } }}
                  />
                  <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                    {PROD_INTERVAL_PRESETS.map((p) => (
                      <Chip
                        key={p.seconds}
                        size="small"
                        variant={Number(prodIntervalSecStr) === p.seconds ? 'filled' : 'outlined'}
                        color={Number(prodIntervalSecStr) === p.seconds ? 'primary' : 'default'}
                        label={p.label}
                        onClick={() => setProdIntervalSecStr(String(p.seconds))}
                        disabled={actionBusy}
                      />
                    ))}
                  </Stack>
                </Stack>

                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: 'center' }}>
                  <FormControlLabel
                    control={
                      <Switch
                        checked={nightSleepEnabled}
                        disabled={actionBusy}
                        onChange={(_, checked) => setNightSleepEnabled(checked)}
                      />
                    }
                    label="啟用夜間長休眠"
                  />
                  {nightSleepEnabled && (
                    <>
                      <TextField
                        size="small"
                        type="number"
                        label="夜間開始（時）"
                        value={nightStartStr}
                        onChange={(e) => setNightStartStr(e.target.value)}
                        disabled={actionBusy}
                        sx={{ width: 130 }}
                      />
                      <TextField
                        size="small"
                        type="number"
                        label="早晨喚醒（時）"
                        value={nightEndStr}
                        onChange={(e) => setNightEndStr(e.target.value)}
                        disabled={actionBusy}
                        sx={{ width: 130 }}
                      />
                    </>
                  )}
                </Stack>

                {canAutostart && (
                  <FormControlLabel
                    control={
                      <Switch
                        checked={installAutostart}
                        disabled={actionBusy}
                        onChange={(_, checked) => setInstallAutostart(checked)}
                      />
                    }
                    label="進階：啟用冷開機自動接管（udev，斷電重開機自動進入 30 秒倒數與長按 3 秒還原緩衝頁）"
                  />
                )}
              </Stack>
            )}

            {/* 氣象金鑰與冷開機測試選項 */}
            <Stack spacing={1}>
              <FormControlLabel
                control={
                  <Switch
                    checked={includeCwaApiKey}
                    disabled={actionBusy}
                    onChange={(_, checked) => setIncludeCwaApiKey(checked)}
                  />
                }
                label="將 CWA_API_KEY 寫入裝置（開啟＝台灣 CWA + Open-Meteo 雙來源融合；關閉＝免金鑰純 Open-Meteo）"
              />
              <Collapse in={includeCwaApiKey}>
                <TextField
                  size="small"
                  fullWidth
                  type="password"
                  label="CWA_API_KEY（留空則自動沿用後台「氣象來源」或 .env 設定）"
                  helperText={
                    isKindle
                      ? '金鑰將隔離存放於 /var/local/reink-weather/config.json（不會出現在 USB 隨身碟 /mnt/us），執行安全還原時會自動抹除。'
                      : '金鑰將存放於 /mnt/onboard/.adds/reink-weather/config.json，執行安全還原或長按退出鈕時會自動抹除。'
                  }
                  value={explicitCwaKey}
                  onChange={(e) => setExplicitCwaKey(e.target.value)}
                  disabled={actionBusy}
                />
              </Collapse>

              {canAutostart && (
                <FormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      checked={showBootGuardOnStart}
                      disabled={actionBusy}
                      onChange={(_, checked) => setShowBootGuardOnStart(checked)}
                    />
                  }
                  label="啟動時立即顯示 30 秒防誤觸緩衝頁（方便現場實測長按 3 秒退出鈕與立即進入鈕）"
                />
              )}

              {canAutostart && deployMode === 'production' && installAutostart && !hasPassedTrial && (
                <FormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      color="warning"
                      checked={confirmUntestedProd}
                      disabled={actionBusy}
                      onChange={(_, checked) => setConfirmUntestedProd(checked)}
                    />
                  }
                  label={
                    <Typography variant="body2" color="warning.dark" sx={{ fontWeight: 600 }}>
                      我了解此裝置尚未跑過安全試驗，仍要啟用冷開機自動接管（udev）
                    </Typography>
                  }
                />
              )}
            </Stack>
          </Stack>

          {/* 逃生門與實機操作提示 */}
          <Alert severity="info" variant="outlined">
            {isKindle ? (
              <Typography variant="caption" component="div">
                <strong>Kindle 安全常駐與還原說明：</strong>
                1）<strong>物理逃生門</strong>：Standalone 不修改唯讀系統亦不安裝開機自啟，正常情況下長按電源鍵重開機即可回到原廠 Kindle 介面；
                2）<strong>插線自動喚醒與遠端還原</strong>：純電池深度休眠期間插上 USB 充電約 10 秒將自動喚醒並維持可 SSH（不會進入深度休眠），可直接點擊本頁「安全還原並清除金鑰」或執行 <code>pnpm standalone:restore -- --driver kindle --host {selectedHost}</code>（約 30–60 秒恢復 <code>lab126_gui</code> 並抹除金鑰）。
              </Typography>
            ) : (
              <Typography variant="caption" component="div">
                <strong>Kobo 安全還原與實機操作說明：</strong>
                1）<strong>預設安全常駐</strong>：未勾選冷開機自啟時，正常情況下長按電源鍵重開機即可回到原廠 Kobo 介面；
                2）<strong>插線喚醒與遠端還原</strong>：Standalone 停用 <code>nickel</code> 期間插上 USB <strong>不會</strong>自動出現電腦磁碟機，但插上 USB 充電約 10 秒將自動喚醒不進深度休眠——可直接點擊本頁「安全還原並清除金鑰」、執行 <code>pnpm standalone:restore</code>，或經 SSH 建立 <code>/mnt/onboard/.kobo/reink-restore</code> 觸發還原；
                3）若已啟用進階 udev 冷開機自啟，重開機後可於 30 秒緩衝畫面<strong>長按左側退出鈕滿 3 秒</strong>安全還原。
              </Typography>
            )}
          </Alert>

          {localError && <Alert severity="error">{localError}</Alert>}

          {/* 最近一次佈署步驟摘要 */}
          {lastDeploy && (
            <Paper variant="outlined" sx={{ p: 1.75, borderRadius: 2, borderColor: 'success.main' }}>
              <Stack spacing={1}>
                <Typography variant="subtitle2" color="success.dark" sx={{ fontWeight: 700 }}>
                  {lastDeploy.mode === 'trial'
                    ? '安全試驗模式佈署完成'
                    : lastDeploy.autostartInstalled
                      ? '正式常駐模式（含冷開機自啟）佈署完成'
                      : '安全常駐模式佈署完成'}
                  （{formatTaipeiDateTime(lastDeploy.deployedAt)}）
                </Typography>
                <Stack spacing={0.5}>
                  {lastDeploy.steps.map((step) => (
                    <Typography key={step.id} variant="caption" color="text.secondary">
                      • <strong>[{step.status === 'ok' ? 'OK' : '略過'}]</strong> {step.label}：
                      {step.detail}
                    </Typography>
                  ))}
                </Stack>
              </Stack>
            </Paper>
          )}

          {/* 行動按鈕列 */}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <Button
              variant="contained"
              color={
                deployMode === 'production' && canAutostart && installAutostart
                  ? 'warning'
                  : 'primary'
              }
              startIcon={deployMode === 'trial' ? <ScienceIcon /> : <RocketLaunchIcon />}
              disabled={!controlEnabled || !selectedHost || actionBusy}
              onClick={() => void handleDeploy()}
            >
              {deployMode === 'trial'
                ? '一鍵啟動安全試驗（2 輪自動還原）'
                : canAutostart && installAutostart
                  ? '一鍵佈署正式 Standalone（含冷開機自啟）'
                  : '一鍵佈署安全常駐模式（重開即回原廠）'}
            </Button>
            <Button
              variant="outlined"
              color="error"
              startIcon={<RestoreIcon />}
              disabled={!controlEnabled || !selectedHost || actionBusy}
              onClick={() => setRestoreDialogOpen(true)}
            >
              安全還原並清除金鑰
            </Button>
          </Stack>
        </Stack>
      </CardContent>

      {/* 安全還原確認對話框 */}
      <Dialog
        open={restoreDialogOpen}
        onClose={actionBusy ? undefined : () => setRestoreDialogOpen(false)}
      >
        <DialogTitle>確認安全還原 Standalone 並清除金鑰</DialogTitle>
        <DialogContent>
          <Stack spacing={1.5}>
            <DialogContentText>
              將透過 SSH 對 <strong>{device.name}</strong>（{selectedHost}）執行安全還原：
              {isKindle
                ? '停止背景 Standalone 代理程式、抹除裝置內儲存的 CWA_API_KEY，並於約 30–60 秒內恢復 Kindle 原生介面（lab126_gui）與 Wi-Fi。'
                : '停用非侵入式 udev 開機自啟、抹除裝置內儲存的 CWA_API_KEY，並於約 6–18 秒內熱恢復 Kobo 原生閱讀介面與 Wi-Fi。'}
            </DialogContentText>
            <FormControlLabel
              control={
                <Checkbox
                  checked={wipeConfigOnRestore}
                  onChange={(_, checked) => setWipeConfigOnRestore(checked)}
                />
              }
              label="同時刪除整份 config.json（預設僅抹除 CWA_API_KEY 並保留地區與顯示設定）"
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRestoreDialogOpen(false)} disabled={actionBusy}>
            取消
          </Button>
          <Button
            variant="contained"
            color="error"
            disabled={actionBusy}
            onClick={() => void handleConfirmRestore()}
          >
            確認安全還原
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
