import AddIcon from '@mui/icons-material/Add';
import BatteryChargingFullIcon from '@mui/icons-material/BatteryChargingFull';
import BatteryStdIcon from '@mui/icons-material/BatteryStd';
import Brightness6Icon from '@mui/icons-material/Brightness6';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DeleteIcon from '@mui/icons-material/Delete';
import DevicesIcon from '@mui/icons-material/Devices';
import ErrorIcon from '@mui/icons-material/Error';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import LinkIcon from '@mui/icons-material/Link';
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
import WbIncandescentIcon from '@mui/icons-material/WbIncandescent';
import WifiIcon from '@mui/icons-material/Wifi';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  Grid,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  Slider,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import {
  EINK_CUSTOM_DIMENSION_MAX,
  EINK_CUSTOM_DIMENSION_MIN,
  EINK_DEVICE_PROFILES,
  SAFE_EINK_SSH_HOST_PATTERN,
  type CreateEinkDeviceRequest,
  type EinkDeviceDriverType,
  type EinkDeviceProfileRef,
  type EinkDeviceResponse,
  type EinkDeviceStatus,
  type EinkDevicesListResponse,
  type EinkOrientation,
  type UpdateEinkDeviceRequest,
} from '@weather/shared';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  buildEinkPreviewUrl,
  createEinkDevice,
  deleteEinkDevice,
  enterEinkDeviceKiosk,
  fetchEinkDeviceStatus,
  fetchEinkDevices,
  pushEinkDevice,
  restoreEinkDevice,
  setEinkDeviceLight,
  updateEinkDevice,
} from '../api.js';
import { AddEinkDeviceDialog } from '../components/AddEinkDeviceDialog.js';
import { EinkPullPanel } from '../components/EinkPullPanel.js';
import { EinkStandalonePanel } from '../components/EinkStandalonePanel.js';
import { formatErrorMessage, formatTaipeiDateTime } from '../utils/format.js';

export interface EinkDevicesViewProps {
  onNotify: (severity: 'success' | 'error' | 'info', message: string) => void;
  onDevicesCountChange?: (count: number) => void;
}

type DeviceStatusState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'connected'; data: EinkDeviceStatus }
  | { kind: 'error'; message: string };

const DRIVER_BADGE: Record<EinkDeviceDriverType, { label: string; color: 'primary' | 'secondary' | 'default' }> = {
  kindle: { label: 'Kindle', color: 'primary' },
  kobo: { label: 'Kobo', color: 'secondary' },
  'generic-pull': { label: '純網址拉圖', color: 'default' },
};

const ORIENTATION_LABEL: Record<EinkOrientation, { label: string; shortLabel: string }> = {
  'landscape-right': { label: '橫式（USB 在右）', shortLabel: '橫式・USB 右' },
  'landscape-left': { label: '橫式（USB 在左）', shortLabel: '橫式・USB 左' },
  portrait: { label: '直式', shortLabel: '直式' },
};

interface DeviceSshEndpoint {
  kind: 'usb' | 'wifi';
  host: string;
  label: string;
}

function getDeviceSshEndpoints(device: EinkDeviceResponse): DeviceSshEndpoint[] {
  const endpoints: DeviceSshEndpoint[] = [];
  const seen = new Set<string>();
  if (device.sshUsbHost) {
    seen.add(device.sshUsbHost);
    endpoints.push({ kind: 'usb', host: device.sshUsbHost, label: `USB · ${device.sshUsbHost}` });
  }
  if (device.sshWifiHost && !seen.has(device.sshWifiHost)) {
    seen.add(device.sshWifiHost);
    endpoints.push({
      kind: 'wifi',
      host: device.sshWifiHost,
      label: `Wi-Fi · ${device.sshWifiHost}`,
    });
  }
  if (endpoints.length === 0 && device.sshHost) {
    const kind = device.sshHost.toLowerCase().includes('usb') ? 'usb' : 'wifi';
    endpoints.push({
      kind,
      host: device.sshHost,
      label: `${kind === 'usb' ? 'USB' : 'Wi-Fi'} · ${device.sshHost}`,
    });
  }
  return endpoints;
}

function formatDeviceSshSummary(device: EinkDeviceResponse): string {
  const endpoints = getDeviceSshEndpoints(device);
  if (endpoints.length === 0) {
    return '被動拉圖';
  }
  return endpoints.map((e) => e.host).join(' / ');
}

function deriveInitialSshInputs(device: EinkDeviceResponse): { wifi: string; usb: string } {
  const wifi =
    device.sshWifiHost ??
    (!device.sshUsbHost && device.sshHost && !device.sshHost.toLowerCase().includes('usb')
      ? device.sshHost
      : '');
  const usb =
    device.sshUsbHost ??
    (!device.sshWifiHost && device.sshHost && device.sshHost.toLowerCase().includes('usb')
      ? device.sshHost
      : '');
  return { wifi, usb };
}

function buildSliderMarks(min: number, max: number): Array<{ value: number; label: string }> {
  if (max === 24) {
    return [0, 6, 12, 18, 24].map((v) => ({ value: v, label: String(v) }));
  }
  if (max === 100) {
    return [0, 25, 50, 75, 100].map((v) => ({ value: v, label: String(v) }));
  }
  if (max === 10) {
    return [
      { value: 0, label: '0 暖黃' },
      { value: 5, label: '5' },
      { value: 10, label: '10 冷白' },
    ];
  }
  return [
    { value: min, label: String(min) },
    { value: max, label: String(max) },
  ];
}

export function EinkDevicesView({ onNotify, onDevicesCountChange }: EinkDevicesViewProps) {
  const [listData, setListData] = useState<EinkDevicesListResponse | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  // Editable form state synced from selected device
  const [deviceName, setDeviceName] = useState('');
  const [profileId, setProfileId] = useState<EinkDeviceProfileRef>('kindle-pw5');
  const [customWidthStr, setCustomWidthStr] = useState('1072');
  const [customHeightStr, setCustomHeightStr] = useState('1448');
  const [selectedHost, setSelectedHost] = useState('kindle-usb');
  const [sshWifiHostInput, setSshWifiHostInput] = useState('');
  const [sshUsbHostInput, setSshUsbHostInput] = useState('');
  const [orientation, setOrientation] = useState<EinkOrientation>('landscape-right');
  const [frontlight, setFrontlight] = useState(0);
  const [warmth, setWarmth] = useState<number>(9);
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

  const selectedDevice: EinkDeviceResponse | null = useMemo(() => {
    if (!listData || listData.items.length === 0) {
      return null;
    }
    return (
      listData.items.find((item) => item.id === selectedDeviceId) ??
      listData.items.find((item) => item.id === listData.defaultDeviceId) ??
      listData.items[0] ??
      null
    );
  }, [listData, selectedDeviceId]);

  const syncFormFromDevice = useCallback((device: EinkDeviceResponse) => {
    setDeviceName(device.name);
    setProfileId(device.deviceProfileId);
    setCustomWidthStr(String(device.customWidth ?? device.effectiveDimensions.portraitWidth));
    setCustomHeightStr(String(device.customHeight ?? device.effectiveDimensions.portraitHeight));
    const endpoints = getDeviceSshEndpoints(device);
    const sshInputs = deriveInitialSshInputs(device);
    setSshWifiHostInput(sshInputs.wifi);
    setSshUsbHostInput(sshInputs.usb);
    setSelectedHost(device.sshHost ?? endpoints[0]?.host ?? '');
    setOrientation(device.orientation);
    setFrontlight(device.frontlight);
    setWarmth(device.warmth ?? 9);
    setHoursStr(String(device.hours));
    setAutoPushEnabled(device.autoPushEnabled);
    setIntervalStr(String(device.autoPushIntervalMinutes));
    setPreventSleepOnPush(device.preventSleepOnPush);
    setValidationError(null);
  }, []);

  const checkDeviceStatus = useCallback(async (deviceId: string, hostToCheck?: string) => {
    setStatusState({ kind: 'loading' });
    try {
      const data = await fetchEinkDeviceStatus(deviceId, hostToCheck);
      setStatusState({ kind: 'connected', data });
      if (data.frontlight !== undefined) {
        setFrontlight(data.frontlight);
      }
      if (data.warmth !== undefined) {
        setWarmth(data.warmth);
      }
    } catch (error) {
      setStatusState({ kind: 'error', message: formatErrorMessage(error) });
    }
  }, []);

  const loadDevices = useCallback(
    async (options?: { selectId?: string; checkStatus?: boolean }) => {
      const isInitial = listData === null;
      if (isInitial) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const loaded = await fetchEinkDevices();
        setListData(loaded);
        onDevicesCountChange?.(loaded.items.length);

        const nextId =
          options?.selectId && loaded.items.some((d) => d.id === options.selectId)
            ? options.selectId
            : selectedDeviceId && loaded.items.some((d) => d.id === selectedDeviceId)
              ? selectedDeviceId
              : loaded.defaultDeviceId;
        setSelectedDeviceId(nextId);

        const target = loaded.items.find((d) => d.id === nextId) ?? loaded.items[0];
        if (target) {
          syncFormFromDevice(target);
          if (options?.checkStatus !== false && target.capabilities.canQueryStatus) {
            if (loaded.controlEnabled) {
              void checkDeviceStatus(target.id, target.sshHost);
            } else {
              setStatusState({
                kind: 'error',
                message: '後端已透過 EINK_CONTROL_ENABLED / KINDLE_CONTROL_ENABLED 停用遠端控制。',
              });
            }
          } else if (!target.capabilities.canQueryStatus) {
            setStatusState({ kind: 'idle' });
          }
        }
      } catch (error) {
        setLoadError(formatErrorMessage(error));
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [checkDeviceStatus, onDevicesCountChange, syncFormFromDevice],
  );

  useEffect(() => {
    void loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectDevice = (device: EinkDeviceResponse) => {
    setSelectedDeviceId(device.id);
    if (listData) {
      syncFormFromDevice(device);
      if (device.capabilities.canQueryStatus) {
        if (listData.controlEnabled) {
          void checkDeviceStatus(device.id, device.sshHost);
        } else {
          setStatusState({
            kind: 'error',
            message: '後端已停用遠端控制。',
          });
        }
      } else {
        setStatusState({ kind: 'idle' });
      }
    }
    setPreviewRevision(Date.now());
  };

  const replaceDeviceInList = useCallback((updated: EinkDeviceResponse) => {
    setListData((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        items: prev.items.map((item) => (item.id === updated.id ? updated : item)),
      };
    });
  }, []);

  const refreshDevicesOnly = useCallback(async () => {
    try {
      const loaded = await fetchEinkDevices();
      setListData(loaded);
      onDevicesCountChange?.(loaded.items.length);
      setPreviewRevision(Date.now());
    } catch (error) {
      onNotify('error', `重新整理裝置清單失敗：${formatErrorMessage(error)}`);
    }
  }, [onDevicesCountChange, onNotify]);

  const parsedHours = Number(hoursStr);
  const parsedInterval = Number(intervalStr);
  const validPreviewHours =
    Number.isInteger(parsedHours) && parsedHours >= 1 && parsedHours <= 168
      ? parsedHours
      : (selectedDevice?.hours ?? 36);

  const previewDimensions = useMemo(() => {
    let pw = selectedDevice?.effectiveDimensions.portraitWidth ?? 1236;
    let ph = selectedDevice?.effectiveDimensions.portraitHeight ?? 1648;
    if (profileId === 'custom') {
      const cw = Number(customWidthStr);
      const ch = Number(customHeightStr);
      if (
        Number.isInteger(cw) &&
        cw >= EINK_CUSTOM_DIMENSION_MIN &&
        cw <= EINK_CUSTOM_DIMENSION_MAX &&
        Number.isInteger(ch) &&
        ch >= EINK_CUSTOM_DIMENSION_MIN &&
        ch <= EINK_CUSTOM_DIMENSION_MAX
      ) {
        pw = cw;
        ph = ch;
      }
    } else {
      const matched = EINK_DEVICE_PROFILES.find((p) => p.id === profileId);
      if (matched) {
        pw = matched.portraitWidth;
        ph = matched.portraitHeight;
      }
    }
    const isLandscape = orientation !== 'portrait';
    const w = isLandscape ? ph : pw;
    const h = isLandscape ? pw : ph;
    return {
      width: w,
      height: h,
      label: `${w}×${h}`,
      aspectRatio: `${w} / ${h}`,
    };
  }, [selectedDevice, profileId, customWidthStr, customHeightStr, orientation]);

  const previewUrl = useMemo(() => {
    if (!selectedDevice) {
      return '';
    }
    const profileChanged = profileId !== selectedDevice.deviceProfileId;
    return buildEinkPreviewUrl({
      deviceId: selectedDevice.id,
      ...(profileChanged && profileId !== 'custom' ? { device: profileId } : {}),
      ...(profileId === 'custom' &&
      Number.isInteger(Number(customWidthStr)) &&
      Number.isInteger(Number(customHeightStr))
        ? { width: Number(customWidthStr), height: Number(customHeightStr) }
        : {}),
      orientation,
      hours: validPreviewHours,
      cacheBuster: previewRevision,
    });
  }, [
    selectedDevice,
    profileId,
    customWidthStr,
    customHeightStr,
    orientation,
    validPreviewHours,
    previewRevision,
  ]);

  useEffect(() => {
    setPreviewLoaded(false);
    setPreviewError(false);
  }, [previewUrl]);

  const savedSshInputs = selectedDevice
    ? deriveInitialSshInputs(selectedDevice)
    : { wifi: '', usb: '' };

  const isDirty = selectedDevice
    ? deviceName.trim() !== selectedDevice.name ||
      profileId !== selectedDevice.deviceProfileId ||
      (profileId === 'custom' &&
        (customWidthStr !== String(selectedDevice.customWidth ?? '') ||
          customHeightStr !== String(selectedDevice.customHeight ?? ''))) ||
      (selectedDevice.capabilities.canSshControl &&
        (selectedHost !== (selectedDevice.sshHost ?? '') ||
          sshWifiHostInput.trim() !== savedSshInputs.wifi ||
          sshUsbHostInput.trim() !== savedSshInputs.usb)) ||
      orientation !== selectedDevice.orientation ||
      (selectedDevice.capabilities.canFrontlight && frontlight !== selectedDevice.frontlight) ||
      (selectedDevice.capabilities.canWarmth &&
        selectedDevice.warmth !== undefined &&
        warmth !== selectedDevice.warmth) ||
      hoursStr !== String(selectedDevice.hours) ||
      autoPushEnabled !== selectedDevice.autoPushEnabled ||
      intervalStr !== String(selectedDevice.autoPushIntervalMinutes) ||
      preventSleepOnPush !== selectedDevice.preventSleepOnPush
    : false;

  const handleCreateDevice = async (input: CreateEinkDeviceRequest) => {
    setActionBusy(true);
    try {
      const created = await createEinkDevice(input);
      setAddDialogOpen(false);
      onNotify('success', `已新增電子紙裝置「${created.name}」`);
      await loadDevices({ selectId: created.id, checkStatus: created.capabilities.canQueryStatus });
    } catch (error) {
      onNotify('error', `新增裝置失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteDevice = async () => {
    if (!selectedDevice) {
      return;
    }
    setActionBusy(true);
    try {
      const removedName = selectedDevice.name;
      await deleteEinkDevice(selectedDevice.id);
      setDeleteDialogOpen(false);
      onNotify('success', `已刪除裝置「${removedName}」`);
      await loadDevices({ checkStatus: true });
    } catch (error) {
      onNotify('error', `刪除裝置失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSaveSettings = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!selectedDevice || !listData) {
      return;
    }
    if (!deviceName.trim()) {
      setValidationError('裝置名稱不可為空');
      return;
    }
    if (!Number.isInteger(parsedHours) || parsedHours < 1 || parsedHours > 168) {
      setValidationError('預報時數必須為 1 到 168 之間的整數（小時）');
      return;
    }
    if (!Number.isInteger(parsedInterval) || parsedInterval < 1 || parsedInterval > 1440) {
      setValidationError('定時推圖間隔必須為 1 到 1440 之間的整數（分鐘）');
      return;
    }
    let customWidth: number | undefined;
    let customHeight: number | undefined;
    if (profileId === 'custom') {
      customWidth = Number(customWidthStr);
      customHeight = Number(customHeightStr);
      if (
        !Number.isInteger(customWidth) ||
        customWidth < EINK_CUSTOM_DIMENSION_MIN ||
        customWidth > EINK_CUSTOM_DIMENSION_MAX ||
        !Number.isInteger(customHeight) ||
        customHeight < EINK_CUSTOM_DIMENSION_MIN ||
        customHeight > EINK_CUSTOM_DIMENSION_MAX
      ) {
        setValidationError(
          `自訂解析度寬高必須為 ${EINK_CUSTOM_DIMENSION_MIN}–${EINK_CUSTOM_DIMENSION_MAX} 之間的整數`,
        );
        return;
      }
    }

    const trimmedWifi = sshWifiHostInput.trim();
    const trimmedUsb = sshUsbHostInput.trim();
    let nextActiveHost = selectedHost;
    if (selectedDevice.capabilities.canSshControl) {
      if (!trimmedWifi && !trimmedUsb) {
        setValidationError('請至少填寫一組 Wi-Fi 或 USB SSH 主機名稱（~/.ssh/config 別名或 IP）');
        return;
      }
      for (const candidate of [trimmedWifi, trimmedUsb].filter(Boolean)) {
        if (!SAFE_EINK_SSH_HOST_PATTERN.test(candidate)) {
          setValidationError(
            `SSH 主機名稱「${candidate}」格式無效：僅允許英數字與 . _ -（純 alias 或 IP）`,
          );
          return;
        }
        if (listData.hostAllowlistRestricted && !listData.allowedHosts.includes(candidate)) {
          setValidationError(`SSH 主機「${candidate}」不在白名單（EINK_ALLOWED_HOSTS）中`);
          return;
        }
      }
      const validEndpoints = [trimmedUsb, trimmedWifi].filter(Boolean);
      if (!validEndpoints.includes(nextActiveHost)) {
        nextActiveHost =
          selectedDevice.driver === 'kindle'
            ? trimmedUsb || trimmedWifi
            : trimmedWifi || trimmedUsb;
      }
    }

    setValidationError(null);
    setActionBusy(true);
    try {
      const payload: UpdateEinkDeviceRequest = {
        name: deviceName.trim(),
        deviceProfileId: profileId,
        ...(profileId === 'custom'
          ? { customWidth, customHeight }
          : { customWidth: null, customHeight: null }),
        ...(selectedDevice.capabilities.canSshControl
          ? {
              sshHost: nextActiveHost,
              sshWifiHost: trimmedWifi || null,
              sshUsbHost: trimmedUsb || null,
            }
          : {}),
        orientation,
        hours: parsedHours,
        ...(selectedDevice.capabilities.canFrontlight ? { frontlight } : {}),
        ...(selectedDevice.capabilities.canWarmth ? { warmth } : {}),
        ...(selectedDevice.capabilities.canPush
          ? {
              autoPushEnabled,
              autoPushIntervalMinutes: parsedInterval,
              preventSleepOnPush,
            }
          : {}),
      };
      const previousHost = selectedDevice.sshHost;
      const updated = await updateEinkDevice(selectedDevice.id, payload);
      replaceDeviceInList(updated);
      syncFormFromDevice(updated);
      setPreviewRevision(Date.now());
      if (
        updated.capabilities.canQueryStatus &&
        listData.controlEnabled &&
        updated.sshHost &&
        updated.sshHost !== previousHost
      ) {
        void checkDeviceStatus(updated.id, updated.sshHost);
      }
      onNotify(
        'success',
        `已儲存「${updated.name}」設定（方向：${ORIENTATION_LABEL[updated.orientation].label}）`,
      );
    } catch (error) {
      onNotify('error', `儲存設定失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handlePushDisplay = async () => {
    if (!selectedDevice) {
      return;
    }
    setActionBusy(true);
    try {
      const result = await pushEinkDevice(selectedDevice.id, {
        host: selectedHost,
        orientation,
        hours: validPreviewHours,
        refresh: refreshUpstreamOnPush,
        preventSleep: preventSleepOnPush,
      });
      await refreshDevicesOnly();
      onNotify(
        'success',
        `已推送畫面至 ${selectedDevice.name}（${result.host}，${ORIENTATION_LABEL[result.orientation].shortLabel}，${result.dimensions}）`,
      );
      void checkDeviceStatus(selectedDevice.id, selectedHost);
    } catch (error) {
      onNotify('error', `推送畫面失敗：${formatErrorMessage(error)}`);
      await refreshDevicesOnly();
    } finally {
      setActionBusy(false);
    }
  };

  const handleEnterKiosk = async () => {
    if (!selectedDevice) {
      return;
    }
    setActionBusy(true);
    try {
      const result = await enterEinkDeviceKiosk(selectedDevice.id, {
        host: selectedHost,
        light: frontlight,
        ...(selectedDevice.capabilities.canWarmth ? { warmth } : {}),
        pushAfter: pushAfterKiosk,
        orientation,
        hours: validPreviewHours,
        refresh: refreshUpstreamOnPush,
      });
      await refreshDevicesOnly();
      onNotify(
        'success',
        result.pushResult
          ? `已切換 ${selectedDevice.name} 為純顯示模式（前光 ${result.frontlight}）並完成推圖`
          : `已切換 ${selectedDevice.name} 為純顯示模式（前光 ${result.frontlight}）`,
      );
      await checkDeviceStatus(selectedDevice.id, selectedHost);
    } catch (error) {
      onNotify('error', `進入純顯示模式失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleRestoreNormal = async () => {
    if (!selectedDevice) {
      return;
    }
    setActionBusy(true);
    try {
      const result = await restoreEinkDevice(selectedDevice.id, { host: selectedHost });
      onNotify(
        'success',
        result.message ??
          `已送出恢復指令至 ${result.host}${result.hotRestored ? '（約 6 秒內免重開機熱恢復）' : '（原生介面重啟約需 30–60 秒）'}`,
      );
      await checkDeviceStatus(selectedDevice.id, selectedHost);
    } catch (error) {
      onNotify('error', `恢復正常閱讀失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  const handleApplyLight = async () => {
    if (!selectedDevice) {
      return;
    }
    setActionBusy(true);
    try {
      const result = await setEinkDeviceLight(selectedDevice.id, {
        host: selectedHost,
        light: frontlight,
        ...(selectedDevice.capabilities.canWarmth ? { warmth } : {}),
      });
      await refreshDevicesOnly();
      const warmthHint =
        selectedDevice.capabilities.canWarmth && result.warmth !== undefined
          ? `，色溫 ${result.warmth} / ${selectedDevice.capabilities.warmthMax ?? 10}`
          : '';
      onNotify(
        'success',
        `已調整 ${selectedDevice.name} 前光為 ${result.frontlight} / ${selectedDevice.capabilities.frontlightMax}${warmthHint}`,
      );
      await checkDeviceStatus(selectedDevice.id, selectedHost);
    } catch (error) {
      onNotify('error', `調整前光失敗：${formatErrorMessage(error)}`);
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) {
    return (
      <Stack spacing={2} sx={{ alignItems: 'center', py: 6 }}>
        <CircularProgress size={32} />
        <Typography variant="body2" color="text.secondary">
          正在載入電子紙裝置清單與狀態…
        </Typography>
      </Stack>
    );
  }

  if (loadError || !listData || !selectedDevice) {
    return (
      <Alert
        severity="error"
        action={
          <Button color="inherit" size="small" onClick={() => void loadDevices()}>
            重試
          </Button>
        }
      >
        無法載入電子紙裝置設定：{loadError ?? '裝置清單為空'}
      </Alert>
    );
  }

  const caps = selectedDevice.capabilities;
  const controlEnabled = listData.controlEnabled;
  const allowedHosts = listData.allowedHosts;
  const suggestedSshHosts = listData.suggestedSshHosts;
  const hostAllowlistRestricted = listData.hostAllowlistRestricted;
  const sshHostOptions = hostAllowlistRestricted ? allowedHosts : suggestedSshHosts;
  const deviceSshEndpoints = getDeviceSshEndpoints(selectedDevice);
  const liveStatus = statusState.kind === 'connected' ? statusState.data : null;
  const orientationInfo = ORIENTATION_LABEL[orientation];

  return (
    <Stack spacing={3}>
      {/* 多裝置選擇器與新增列 */}
      <Card>
        <CardContent>
          <Stack spacing={2}>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1.5}
              sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' } }}
            >
              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <DevicesIcon color="primary" />
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    電子紙裝置管理（{listData.items.length} 台）
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    支援 Kindle、Kobo（含 6 秒熱恢復與色溫控制）及免 SSH 通用純網址拉圖裝置
                  </Typography>
                </Box>
              </Stack>

              <Stack direction="row" spacing={1}>
                <Button
                  variant="contained"
                  size="small"
                  startIcon={<AddIcon />}
                  disabled={actionBusy}
                  onClick={() => setAddDialogOpen(true)}
                >
                  新增裝置
                </Button>
                {listData.items.length > 1 && (
                  <Button
                    variant="outlined"
                    size="small"
                    color="error"
                    startIcon={<DeleteIcon />}
                    disabled={actionBusy}
                    onClick={() => setDeleteDialogOpen(true)}
                  >
                    刪除目前裝置
                  </Button>
                )}
              </Stack>
            </Stack>

            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {listData.items.map((item) => {
                const isSelected = item.id === selectedDevice.id;
                const badge = DRIVER_BADGE[item.driver];
                return (
                  <Paper
                    key={item.id}
                    variant="outlined"
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    onClick={() => handleSelectDevice(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSelectDevice(item);
                      }
                    }}
                    sx={{
                      px: 1.75,
                      py: 1,
                      borderRadius: 2,
                      cursor: 'pointer',
                      borderWidth: isSelected ? 2 : 1,
                      borderColor: isSelected ? 'primary.main' : 'divider',
                      bgcolor: isSelected ? 'rgba(2, 132, 199, 0.06)' : 'background.paper',
                      transition: 'border-color 0.15s, background-color 0.15s',
                      '&:hover': {
                        borderColor: 'primary.main',
                      },
                    }}
                  >
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                      <Typography variant="subtitle2" sx={{ fontWeight: isSelected ? 700 : 600 }}>
                        {item.name}
                      </Typography>
                      <Chip
                        label={badge.label}
                        size="small"
                        color={isSelected ? badge.color : 'default'}
                        variant={isSelected ? 'filled' : 'outlined'}
                        sx={{ height: 20, fontSize: '0.7rem' }}
                      />
                      {item.pullState !== 'idle' && (
                        <Chip
                          label={item.pullState === 'active' ? 'Pull 運作中' : '待停止'}
                          size="small"
                          color={item.pullState === 'active' ? 'success' : 'warning'}
                          sx={{ height: 20, fontSize: '0.68rem' }}
                        />
                      )}
                    </Stack>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
                      {item.effectiveDimensions.portraitWidth}×{item.effectiveDimensions.portraitHeight}
                      {' · '}
                      {formatDeviceSshSummary(item)}
                    </Typography>
                  </Paper>
                );
              })}
            </Stack>
          </Stack>
        </CardContent>
      </Card>

      {/* SSH 裝置專屬：目標連線主機與即時硬體狀態 */}
      {caps.canSshControl && (
        <>
          <Card>
            <CardContent>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={2}
                sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', sm: 'center' } }}
              >
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    目標裝置連線（{selectedDevice.name}）
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {hostAllowlistRestricted ? (
                      <>
                        已啟用白名單限制（<code>EINK_ALLOWED_HOSTS</code> /{' '}
                        <code>KINDLE_ALLOWED_HOSTS</code>）；可在下方設定區調整此裝置之 Wi-Fi / USB SSH 主機
                      </>
                    ) : (
                      '此裝置專屬之 SSH 連線目標（可在下方設定區自由修改 Wi-Fi / USB SSH 主機名稱）'
                    )}
                  </Typography>
                </Box>

                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={1.5}
                  sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}
                >
                  {deviceSshEndpoints.length > 1 ? (
                    <ToggleButtonGroup
                      exclusive
                      size="small"
                      color="primary"
                      value={selectedHost}
                      aria-label="選擇裝置 SSH 連線目標"
                      onChange={(_, nextHost: string | null) => {
                        if (!nextHost) {
                          return;
                        }
                        setSelectedHost(nextHost);
                        if (controlEnabled) {
                          void checkDeviceStatus(selectedDevice.id, nextHost);
                        }
                      }}
                    >
                      {deviceSshEndpoints.map((endpoint) => (
                        <ToggleButton
                          key={`${endpoint.kind}-${endpoint.host}`}
                          value={endpoint.host}
                          disabled={actionBusy}
                        >
                          {endpoint.kind === 'usb' ? (
                            <UsbIcon fontSize="small" sx={{ mr: 0.5 }} />
                          ) : (
                            <WifiIcon fontSize="small" sx={{ mr: 0.5 }} />
                          )}
                          {endpoint.label}
                        </ToggleButton>
                      ))}
                    </ToggleButtonGroup>
                  ) : deviceSshEndpoints.length === 1 ? (
                    <Chip
                      icon={
                        deviceSshEndpoints[0]!.kind === 'usb' ? (
                          <UsbIcon fontSize="small" />
                        ) : (
                          <WifiIcon fontSize="small" />
                        )
                      }
                      label={deviceSshEndpoints[0]!.label}
                      color="primary"
                      variant="outlined"
                    />
                  ) : null}

                  <Button
                    variant="outlined"
                    startIcon={<RefreshIcon />}
                    disabled={
                      actionBusy || statusState.kind === 'loading' || !controlEnabled || !selectedHost
                    }
                    onClick={() => void checkDeviceStatus(selectedDevice.id, selectedHost)}
                  >
                    重新檢查狀態
                  </Button>
                </Stack>
              </Stack>

              {!controlEnabled && (
                <Alert severity="warning" sx={{ mt: 2 }}>
                  目前環境已停用遠端控制（<code>EINK_CONTROL_ENABLED=false</code>）。仍可預覽畫面與編輯設定。
                </Alert>
              )}
            </CardContent>
          </Card>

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
                  ) : liveStatus ? (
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
                  {liveStatus?.firmwareVersion
                    ? `韌體：${liveStatus.firmwareVersion}`
                    : '尚未取得韌體資訊'}
                </Typography>
                {selectedDevice.driver === 'kobo' && liveStatus && (
                  <Stack direction="row" spacing={0.5} sx={{ mt: 0.75, flexWrap: 'wrap' }} useFlexGap>
                    {liveStatus.fbinkAvailable !== undefined && (
                      <Chip
                        label={liveStatus.fbinkAvailable ? 'FBInk 就緒' : '缺少 FBInk'}
                        size="small"
                        color={liveStatus.fbinkAvailable ? 'success' : 'error'}
                        variant="outlined"
                        sx={{ height: 20, fontSize: '0.68rem' }}
                      />
                    )}
                    {liveStatus.ntxIoAvailable !== undefined && (
                      <Chip
                        label={liveStatus.ntxIoAvailable ? 'ntx-io 就緒' : '缺少 ntx-io'}
                        size="small"
                        color={liveStatus.ntxIoAvailable ? 'success' : 'warning'}
                        variant="outlined"
                        sx={{ height: 20, fontSize: '0.68rem' }}
                      />
                    )}
                  </Stack>
                )}
              </Paper>
            </Grid>

            <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
              <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5, height: '100%' }}>
                <Typography variant="caption" color="text.secondary">
                  電量與供電
                </Typography>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
                  {liveStatus?.isCharging ? (
                    <BatteryChargingFullIcon color="success" fontSize="small" />
                  ) : (
                    <BatteryStdIcon color="action" fontSize="small" />
                  )}
                  <Typography variant="h6">
                    {liveStatus?.batteryLevel !== undefined ? `${liveStatus.batteryLevel}%` : '—'}
                  </Typography>
                  {liveStatus?.isCharging !== undefined && (
                    <Chip
                      label={liveStatus.isCharging ? '充電中' : '電池供電'}
                      size="small"
                      color={liveStatus.isCharging ? 'success' : 'default'}
                      variant="outlined"
                    />
                  )}
                </Stack>
                <LinearProgress
                  variant="determinate"
                  value={liveStatus?.batteryLevel ?? 0}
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
                  {liveStatus?.mode === 'kiosk' ? (
                    <Chip
                      icon={<FullscreenIcon fontSize="small" />}
                      label="純顯示模式 (Kiosk)"
                      size="small"
                      color="primary"
                    />
                  ) : liveStatus?.mode === 'normal' ? (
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
                  {liveStatus?.nativeUiRunning === undefined
                    ? '—'
                    : liveStatus.nativeUiRunning
                      ? `${liveStatus.nativeUiLabel ?? '原生 UI'} 執行中`
                      : `${liveStatus.nativeUiLabel ?? '原生 UI'} 已停用`}
                </Typography>
              </Paper>
            </Grid>

            <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
              <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5, height: '100%' }}>
                <Typography variant="caption" color="text.secondary">
                  前光與系統狀態
                </Typography>
                <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap', mt: 0.75 }}>
                  {selectedDevice.driver === 'kindle' ? (
                    <>
                      <Chip
                        label={`powerd: ${liveStatus?.powerdState ?? '—'}`}
                        size="small"
                        variant="outlined"
                      />
                      {liveStatus?.preventScreenSaver !== undefined && (
                        <Chip
                          label={
                            liveStatus.preventScreenSaver && liveStatus.disableScreenOff
                              ? '防休眠開啟'
                              : '允許休眠'
                          }
                          size="small"
                          color={
                            liveStatus.preventScreenSaver && liveStatus.disableScreenOff
                              ? 'info'
                              : 'default'
                          }
                        />
                      )}
                    </>
                  ) : (
                    <>
                      <Chip
                        label={`Wi-Fi: ${liveStatus?.wifiModule ?? '—'}`}
                        size="small"
                        variant="outlined"
                      />
                      {caps.canWarmth && liveStatus?.warmth !== undefined && (
                        <Chip
                          label={`色溫 ${liveStatus.warmth} / ${caps.warmthMax ?? 10}`}
                          size="small"
                          variant="outlined"
                        />
                      )}
                    </>
                  )}
                </Stack>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                  裝置前光：
                  {liveStatus?.frontlight !== undefined
                    ? `${liveStatus.frontlight} / ${caps.frontlightMax}`
                    : '—'}
                  {liveStatus?.checkedAt ? `｜檢查：${formatTaipeiDateTime(liveStatus.checkedAt)}` : ''}
                </Typography>
              </Paper>
            </Grid>
          </Grid>
        </>
      )}

      {/* 主要控制面板 + 即時預覽 */}
      <Grid container spacing={3} sx={{ alignItems: 'flex-start' }}>
        <Grid size={{ xs: 12, lg: 6 }}>
          <Stack spacing={3}>
            {/* SSH 控制與前光／色溫卡片 */}
            {caps.canPush && (
              <Card>
                <CardContent>
                  <Stack spacing={2.5}>
                    <Box>
                      <Typography variant="h6">即時畫面推送與模式控制</Typography>
                      <Typography variant="caption" color="text.secondary">
                        操作將送出至 {selectedDevice.name}（{selectedHost}），套用{' '}
                        {orientationInfo.shortLabel}（{previewDimensions.label}）。
                        {caps.canHotRestore
                          ? ' 恢復閱讀採用無重開機熱恢復（約 6 秒）。'
                          : ''}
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
                      {caps.canKiosk && (
                        <>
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
                            {caps.canHotRestore
                              ? '恢復正常閱讀（熱恢復 ~6s）'
                              : '恢復正常閱讀（Restore）'}
                          </Button>
                        </>
                      )}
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
                      {caps.canKiosk && (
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
                      )}
                    </Stack>

                    {caps.canFrontlight && (
                      <>
                        <Divider />
                        <Box>
                          <Stack
                            direction="row"
                            spacing={1}
                            sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}
                          >
                            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                              <Brightness6Icon fontSize="small" color="action" />
                              <Typography variant="subtitle2">
                                前光亮度（{caps.frontlightMin}–{caps.frontlightMax}）
                              </Typography>
                            </Stack>
                            <Chip
                              label={`${frontlight} / ${caps.frontlightMax}`}
                              size="small"
                              variant="outlined"
                            />
                          </Stack>

                          <Stack direction="row" spacing={2} sx={{ alignItems: 'center', px: 0.5 }}>
                            <Slider
                              aria-label="前光亮度"
                              value={Math.min(caps.frontlightMax, Math.max(caps.frontlightMin, frontlight))}
                              min={caps.frontlightMin}
                              max={caps.frontlightMax}
                              step={1}
                              marks={buildSliderMarks(caps.frontlightMin, caps.frontlightMax)}
                              valueLabelDisplay="auto"
                              disabled={actionBusy}
                              onChange={(_, value) => {
                                if (typeof value === 'number') {
                                  setFrontlight(value);
                                }
                              }}
                            />
                            {!caps.canWarmth && (
                              <Button
                                variant="outlined"
                                size="small"
                                disabled={actionBusy || !controlEnabled}
                                onClick={() => void handleApplyLight()}
                                sx={{ flexShrink: 0 }}
                              >
                                套用前光
                              </Button>
                            )}
                          </Stack>
                        </Box>

                        {caps.canWarmth && (
                          <Box>
                            <Stack
                              direction="row"
                              spacing={1}
                              sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}
                            >
                              <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                                <WbIncandescentIcon fontSize="small" color="action" />
                                <Typography variant="subtitle2">
                                  ComfortLight 色溫（{caps.warmthMin ?? 0} 最暖黃 ↔{' '}
                                  {caps.warmthMax ?? 10} 最冷白）
                                </Typography>
                              </Stack>
                              <Chip
                                label={`${warmth} / ${caps.warmthMax ?? 10}`}
                                size="small"
                                variant="outlined"
                              />
                            </Stack>

                            <Stack direction="row" spacing={2} sx={{ alignItems: 'center', px: 0.5 }}>
                              <Slider
                                aria-label="色溫"
                                value={warmth}
                                min={caps.warmthMin ?? 0}
                                max={caps.warmthMax ?? 10}
                                step={1}
                                marks={buildSliderMarks(caps.warmthMin ?? 0, caps.warmthMax ?? 10)}
                                valueLabelDisplay="auto"
                                disabled={actionBusy}
                                onChange={(_, value) => {
                                  if (typeof value === 'number') {
                                    setWarmth(value);
                                  }
                                }}
                              />
                              <Button
                                variant="outlined"
                                size="small"
                                disabled={actionBusy || !controlEnabled}
                                onClick={() => void handleApplyLight()}
                                sx={{ flexShrink: 0 }}
                              >
                                套用前光
                              </Button>
                            </Stack>
                          </Box>
                        )}
                      </>
                    )}
                  </Stack>
                </CardContent>
              </Card>
            )}

            {/* 通用純網址提示卡片（無 SSH 時置於上方） */}
            {!caps.canSshControl && (
              <Alert severity="info" icon={<LinkIcon fontSize="small" />}>
                「{selectedDevice.name}」為<strong>通用純網址拉圖裝置</strong>，不需 SSH 連線。請直接使用下方專屬拉圖網址供您的電子紙裝置定時抓取。
              </Alert>
            )}

            {/* 顯示規格、方向與自動排程設定 */}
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
                        <Typography variant="h6">顯示規格、方向與排程設定</Typography>
                      </Stack>
                      {isDirty && <Chip label="有未儲存變更" size="small" color="warning" />}
                    </Stack>

                    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                      <TextField
                        label="裝置顯示名稱"
                        size="small"
                        value={deviceName}
                        onChange={(e) => setDeviceName(e.target.value)}
                        disabled={actionBusy}
                        fullWidth
                      />
                      <FormControl size="small" fullWidth>
                        <InputLabel id="device-profile-select-label">螢幕解析度規格</InputLabel>
                        <Select
                          labelId="device-profile-select-label"
                          label="螢幕解析度規格"
                          value={profileId}
                          disabled={actionBusy}
                          onChange={(e) => setProfileId(e.target.value as EinkDeviceProfileRef)}
                        >
                          {EINK_DEVICE_PROFILES.map((profile) => (
                            <MenuItem key={profile.id} value={profile.id}>
                              {profile.label}（{profile.portraitWidth}×{profile.portraitHeight}）
                            </MenuItem>
                          ))}
                          <MenuItem value="custom">自訂解析度（Custom）</MenuItem>
                        </Select>
                      </FormControl>
                    </Stack>

                    {profileId === 'custom' && (
                      <Stack direction="row" spacing={2}>
                        <TextField
                          label="原生直式寬度 (px)"
                          type="number"
                          size="small"
                          value={customWidthStr}
                          onChange={(e) => setCustomWidthStr(e.target.value)}
                          disabled={actionBusy}
                          fullWidth
                        />
                        <TextField
                          label="原生直式高度 (px)"
                          type="number"
                          size="small"
                          value={customHeightStr}
                          onChange={(e) => setCustomHeightStr(e.target.value)}
                          disabled={actionBusy}
                          fullWidth
                        />
                      </Stack>
                    )}

                    {caps.canSshControl && (
                      <Stack spacing={1}>
                        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                          <Autocomplete
                            freeSolo={!hostAllowlistRestricted}
                            options={sshHostOptions}
                            value={sshWifiHostInput}
                            inputValue={sshWifiHostInput}
                            disabled={actionBusy}
                            fullWidth
                            onChange={(_, next) =>
                              setSshWifiHostInput(typeof next === 'string' ? next : '')
                            }
                            onInputChange={(_, next) => setSshWifiHostInput(next)}
                            renderInput={(params) => (
                              <TextField
                                {...params}
                                label="Wi-Fi SSH 主機（選填）"
                                placeholder={
                                  selectedDevice.driver === 'kobo'
                                    ? '例如 kobo 或 192.168.x.x'
                                    : '例如 kindle'
                                }
                                size="small"
                              />
                            )}
                          />
                          <Autocomplete
                            freeSolo={!hostAllowlistRestricted}
                            options={sshHostOptions}
                            value={sshUsbHostInput}
                            inputValue={sshUsbHostInput}
                            disabled={actionBusy}
                            fullWidth
                            onChange={(_, next) =>
                              setSshUsbHostInput(typeof next === 'string' ? next : '')
                            }
                            onInputChange={(_, next) => setSshUsbHostInput(next)}
                            renderInput={(params) => (
                              <TextField
                                {...params}
                                label="USB SSH 主機（選填）"
                                placeholder={
                                  selectedDevice.driver === 'kindle'
                                    ? '例如 kindle-usb'
                                    : '選填，如 kobo-usb'
                                }
                                size="small"
                              />
                            )}
                          />
                        </Stack>
                        <Typography variant="caption" color="text.secondary">
                          {hostAllowlistRestricted
                            ? '已啟用白名單限制（EINK_ALLOWED_HOSTS）：至少保留一組允許的 SSH 主機。'
                            : '可填寫 ~/.ssh/config 別名或裝置 IP（純 alias / IP，至少填寫一項）；同時填寫 Wi-Fi 與 USB 時上方會顯示專屬切換鈕。'}
                        </Typography>
                      </Stack>
                    )}

                    <Box>
                      <Typography variant="subtitle2" sx={{ mb: 1 }}>
                        螢幕擺放方向（持久化至 SQLite，預覽／推圖／被動拉圖預設共用）
                      </Typography>
                      <ToggleButtonGroup
                        exclusive
                        fullWidth
                        size="small"
                        color="primary"
                        value={orientation}
                        aria-label="選擇顯示方向"
                        onChange={(_, next: EinkOrientation | null) => {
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
                        目前選擇：{orientationInfo.label}（預覽解析度 {previewDimensions.label}）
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
                      {caps.canPush && (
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
                      )}
                    </Stack>

                    {caps.canPush && (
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
                        {selectedDevice.driver === 'kindle' && (
                          <FormControlLabel
                            control={
                              <Switch
                                checked={preventSleepOnPush}
                                disabled={actionBusy}
                                onChange={(_, checked) => setPreventSleepOnPush(checked)}
                              />
                            }
                            label="推圖時維持防休眠（preventScreenSaver + disableScreenOff）"
                          />
                        )}
                      </Stack>
                    )}

                    {validationError && <Alert severity="warning">{validationError}</Alert>}

                    {selectedDevice.lastPushError && (
                      <Alert severity="error">最近推圖錯誤：{selectedDevice.lastPushError}</Alert>
                    )}

                    {selectedDevice.lastPushedAt && (
                      <Typography variant="caption" color="text.secondary">
                        上次成功推圖：{formatTaipeiDateTime(selectedDevice.lastPushedAt)}
                      </Typography>
                    )}

                    <Stack direction="row" spacing={1.25}>
                      <Button
                        type="submit"
                        variant="contained"
                        startIcon={<SaveIcon />}
                        disabled={actionBusy}
                      >
                        儲存顯示設定
                      </Button>
                      <Button
                        variant="outlined"
                        startIcon={<RestoreIcon />}
                        disabled={actionBusy || !isDirty}
                        onClick={() => syncFormFromDevice(selectedDevice)}
                      >
                        還原未儲存變更
                      </Button>
                    </Stack>
                  </Stack>
                </Box>
              </CardContent>
            </Card>
          </Stack>
        </Grid>

        {/* 右欄：電子紙即時預覽 */}
        <Grid size={{ xs: 12, lg: 6 }}>
          <Card>
            <CardContent>
              <Stack spacing={2}>
                <Stack
                  direction="row"
                  spacing={1}
                  sx={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}
                >
                  <Box>
                    <Typography variant="h6">電子紙即時預覽</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {selectedDevice.name} · {orientationInfo.label}（{previewDimensions.label}）
                    </Typography>
                  </Box>
                  <Stack direction="row" spacing={1}>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<RefreshIcon />}
                      onClick={() => setPreviewRevision(Date.now())}
                    >
                      重新產生預覽
                    </Button>
                    <Button
                      size="small"
                      variant="text"
                      endIcon={<OpenInNewIcon fontSize="small" />}
                      href={previewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      另開原圖
                    </Button>
                  </Stack>
                </Stack>

                <Paper
                  variant="outlined"
                  sx={{
                    p: 2,
                    bgcolor: '#e5e7eb',
                    borderRadius: 3,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    position: 'relative',
                    minHeight: 320,
                  }}
                >
                  {!previewLoaded && !previewError && (
                    <Stack spacing={1} sx={{ alignItems: 'center', position: 'absolute' }}>
                      <CircularProgress size={28} />
                      <Typography variant="caption" color="text.secondary">
                        正在渲染預覽 PNG…
                      </Typography>
                    </Stack>
                  )}

                  {previewError ? (
                    <Alert severity="warning">
                      無法載入預覽圖，請確認已設定預設地區且後端 API 正常運作。
                    </Alert>
                  ) : (
                    <Box
                      component="img"
                      src={previewUrl}
                      alt={`${selectedDevice.name} 電子紙畫面預覽（${orientationInfo.label}）`}
                      onLoad={() => setPreviewLoaded(true)}
                      onError={() => setPreviewError(true)}
                      sx={{
                        width: '100%',
                        maxWidth: orientation === 'portrait' ? 420 : '100%',
                        aspectRatio: previewDimensions.aspectRatio,
                        objectFit: 'contain',
                        bgcolor: '#ffffff',
                        borderRadius: 1.5,
                        border: '8px solid #1f2937',
                        boxShadow: '0 8px 24px rgba(15, 23, 42, 0.18)',
                        opacity: previewLoaded ? 1 : 0,
                        transition: 'opacity 0.2s ease',
                      }}
                    />
                  )}
                </Paper>
              </Stack>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* 無線 Pull / 專屬被動拉圖面板 */}
      <EinkPullPanel
        device={selectedDevice}
        selectedHost={selectedHost}
        frontlight={frontlight}
        warmth={caps.canWarmth ? warmth : undefined}
        suggestedServerUrls={listData.suggestedServerUrls}
        controlEnabled={controlEnabled}
        actionBusy={actionBusy}
        onBusyChange={setActionBusy}
        onDeviceUpdated={(next) => {
          replaceDeviceInList(next);
          syncFormFromDevice(next);
        }}
        onRefreshDevices={refreshDevicesOnly}
        onNotify={onNotify}
      />

      {/* Standalone 無伺服器獨立運作模式面板（Kobo / Kindle 支援） */}
      <EinkStandalonePanel
        device={selectedDevice}
        selectedHost={selectedHost}
        orientation={orientation}
        hours={validPreviewHours}
        frontlight={frontlight}
        warmth={caps.canWarmth ? warmth : undefined}
        controlEnabled={controlEnabled}
        actionBusy={actionBusy}
        onBusyChange={setActionBusy}
        onRefreshDevices={refreshDevicesOnly}
        onNotify={onNotify}
      />

      {/* 新增裝置對話框 */}
      <AddEinkDeviceDialog
        open={addDialogOpen}
        allowedHosts={allowedHosts}
        suggestedSshHosts={suggestedSshHosts}
        hostAllowlistRestricted={hostAllowlistRestricted}
        busy={actionBusy}
        onClose={() => setAddDialogOpen(false)}
        onCreate={handleCreateDevice}
      />

      {/* 刪除確認對話框 */}
      <Dialog
        open={deleteDialogOpen}
        onClose={actionBusy ? undefined : () => setDeleteDialogOpen(false)}
      >
        <DialogTitle>確認刪除裝置</DialogTitle>
        <DialogContent>
          <DialogContentText>
            確定要刪除電子紙裝置「{selectedDevice.name}」（{selectedDevice.id}）嗎？此動作會移除該裝置的設定與 Pull 心跳紀錄，且無法復原。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteDialogOpen(false)} disabled={actionBusy}>
            取消
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={actionBusy}
            onClick={() => void handleDeleteDevice()}
          >
            確認刪除
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
