import {
  Alert,
  Autocomplete,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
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
  getDefaultProfileForDriver,
  type CreateEinkDeviceRequest,
  type EinkDeviceDriverType,
  type EinkDeviceProfileRef,
  type EinkOrientation,
} from '@weather/shared';
import { useEffect, useMemo, useState, type FormEvent } from 'react';

export interface AddEinkDeviceDialogProps {
  open: boolean;
  allowedHosts: readonly string[];
  suggestedSshHosts: readonly string[];
  hostAllowlistRestricted: boolean;
  busy: boolean;
  onClose: () => void;
  onCreate: (input: CreateEinkDeviceRequest) => Promise<void>;
}

const DRIVER_META: Record<
  EinkDeviceDriverType,
  { label: string; defaultName: string; hint: string }
> = {
  kobo: {
    label: 'Kobo',
    defaultName: 'Kobo Clara 2E',
    hint: '支援 SSH 推圖、6 秒免重開機熱恢復、前光 0–100 + 色溫 0–10，與 BusyBox wget 純電池 RTC Pull。',
  },
  kindle: {
    label: 'Kindle',
    defaultName: 'Kindle Paperwhite 5',
    hint: '支援 USB / Wi-Fi SSH 推圖、Kiosk 模式、前光 0–24，與純電池 RTC Pull。',
  },
  'generic-pull': {
    label: '通用純網址拉圖',
    defaultName: '桌面電子紙',
    hint: '免 SSH，產生專屬 PNG 網址供 ESP32、樹莓派、平板或任意支援 HTTP 拉圖的電子紙使用。',
  },
};

function pickDefaultSshHosts(
  driver: EinkDeviceDriverType,
  candidates: readonly string[],
): { wifi: string; usb: string } {
  if (driver === 'kobo') {
    const wifi =
      candidates.find(
        (h) => h.toLowerCase().includes('kobo') && !h.toLowerCase().includes('usb'),
      ) ?? '';
    const usb =
      candidates.find(
        (h) => h.toLowerCase().includes('kobo') && h.toLowerCase().includes('usb'),
      ) ?? '';
    return { wifi, usb };
  }
  if (driver === 'kindle') {
    const usb =
      candidates.find(
        (h) => h.toLowerCase().includes('kindle') && h.toLowerCase().includes('usb'),
      ) ?? '';
    const wifi =
      candidates.find(
        (h) => h.toLowerCase().includes('kindle') && !h.toLowerCase().includes('usb'),
      ) ?? '';
    return { wifi, usb };
  }
  return { wifi: '', usb: '' };
}

export function AddEinkDeviceDialog({
  open,
  allowedHosts,
  suggestedSshHosts,
  hostAllowlistRestricted,
  busy,
  onClose,
  onCreate,
}: AddEinkDeviceDialogProps) {
  const [driver, setDriver] = useState<EinkDeviceDriverType>('kobo');
  const [name, setName] = useState(DRIVER_META.kobo.defaultName);
  const [profileId, setProfileId] = useState<EinkDeviceProfileRef>(
    getDefaultProfileForDriver('kobo'),
  );
  const [customWidthStr, setCustomWidthStr] = useState('1072');
  const [customHeightStr, setCustomHeightStr] = useState('1448');
  const [sshWifiHost, setSshWifiHost] = useState('');
  const [sshUsbHost, setSshUsbHost] = useState('');
  const [orientation, setOrientation] = useState<EinkOrientation>('landscape-right');
  const [error, setError] = useState<string | null>(null);

  const sshOptions = useMemo(
    () => (hostAllowlistRestricted ? [...allowedHosts] : [...suggestedSshHosts]),
    [hostAllowlistRestricted, allowedHosts, suggestedSshHosts],
  );

  useEffect(() => {
    if (open) {
      setDriver('kobo');
      setName(DRIVER_META.kobo.defaultName);
      setProfileId(getDefaultProfileForDriver('kobo'));
      const defaults = pickDefaultSshHosts('kobo', sshOptions);
      setSshWifiHost(defaults.wifi);
      setSshUsbHost(defaults.usb);
      setOrientation('landscape-right');
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleDriverChange = (nextDriver: EinkDeviceDriverType) => {
    setDriver(nextDriver);
    setName(DRIVER_META[nextDriver].defaultName);
    setProfileId(getDefaultProfileForDriver(nextDriver));
    const defaults = pickDefaultSshHosts(nextDriver, sshOptions);
    setSshWifiHost(defaults.wifi);
    setSshUsbHost(defaults.usb);
    setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('請輸入裝置名稱');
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
        setError(
          `自訂寬高必須為 ${EINK_CUSTOM_DIMENSION_MIN}–${EINK_CUSTOM_DIMENSION_MAX} 之間的整數`,
        );
        return;
      }
    }

    const trimmedWifi = sshWifiHost.trim();
    const trimmedUsb = sshUsbHost.trim();

    if (driver !== 'generic-pull') {
      if (!trimmedWifi && !trimmedUsb) {
        setError('請至少填寫一組 Wi-Fi 或 USB SSH 主機名稱（~/.ssh/config 別名或 IP）');
        return;
      }
      for (const candidate of [trimmedWifi, trimmedUsb].filter(Boolean)) {
        if (!SAFE_EINK_SSH_HOST_PATTERN.test(candidate)) {
          setError(
            `SSH 主機名稱「${candidate}」格式無效：僅允許英數字與 . _ -（純 alias 或 IP，不可含空白或特殊字元）`,
          );
          return;
        }
        if (hostAllowlistRestricted && !allowedHosts.includes(candidate)) {
          setError(`SSH 主機「${candidate}」不在白名單（EINK_ALLOWED_HOSTS）中`);
          return;
        }
      }
    }

    const activeHost =
      driver === 'kindle' ? trimmedUsb || trimmedWifi : trimmedWifi || trimmedUsb;

    setError(null);
    await onCreate({
      name: trimmedName,
      driver,
      deviceProfileId: profileId,
      ...(profileId === 'custom' ? { customWidth, customHeight } : {}),
      ...(driver !== 'generic-pull'
        ? {
            ...(activeHost ? { sshHost: activeHost } : {}),
            ...(trimmedWifi ? { sshWifiHost: trimmedWifi } : {}),
            ...(trimmedUsb ? { sshUsbHost: trimmedUsb } : {}),
          }
        : {}),
      orientation,
    });
  };

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <form onSubmit={(e) => void handleSubmit(e)} noValidate>
        <DialogTitle>新增電子紙裝置</DialogTitle>
        <DialogContent>
          <Stack spacing={2.25} sx={{ mt: 1 }}>
            <Stack spacing={0.75}>
              <Typography variant="subtitle2">裝置驅動類型</Typography>
              <ToggleButtonGroup
                exclusive
                fullWidth
                size="small"
                color="primary"
                value={driver}
                aria-label="選擇裝置驅動類型"
                onChange={(_, next: EinkDeviceDriverType | null) => {
                  if (next) {
                    handleDriverChange(next);
                  }
                }}
              >
                <ToggleButton value="kobo">Kobo</ToggleButton>
                <ToggleButton value="kindle">Kindle</ToggleButton>
                <ToggleButton value="generic-pull">通用純網址拉圖</ToggleButton>
              </ToggleButtonGroup>
              <Typography variant="caption" color="text.secondary">
                {DRIVER_META[driver].hint}
              </Typography>
            </Stack>

            <TextField
              label="裝置名稱"
              size="small"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              fullWidth
            />

            <FormControl size="small" fullWidth>
              <InputLabel id="add-device-profile-label">螢幕解析度規格</InputLabel>
              <Select
                labelId="add-device-profile-label"
                label="螢幕解析度規格"
                value={profileId}
                disabled={busy}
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

            {profileId === 'custom' && (
              <Stack direction="row" spacing={1.5}>
                <TextField
                  label="原生直式寬度 (px)"
                  type="number"
                  size="small"
                  value={customWidthStr}
                  onChange={(e) => setCustomWidthStr(e.target.value)}
                  disabled={busy}
                  fullWidth
                />
                <TextField
                  label="原生直式高度 (px)"
                  type="number"
                  size="small"
                  value={customHeightStr}
                  onChange={(e) => setCustomHeightStr(e.target.value)}
                  disabled={busy}
                  fullWidth
                />
              </Stack>
            )}

            {driver !== 'generic-pull' && (
              <Stack spacing={1.25}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
                  <Autocomplete
                    freeSolo={!hostAllowlistRestricted}
                    options={sshOptions}
                    value={sshWifiHost}
                    inputValue={sshWifiHost}
                    disabled={busy}
                    fullWidth
                    onChange={(_, next) => setSshWifiHost(typeof next === 'string' ? next : '')}
                    onInputChange={(_, next) => setSshWifiHost(next)}
                    renderInput={(params) => (
                      <TextField
                        {...params}
                        label={driver === 'kobo' ? 'Wi-Fi SSH 主機' : 'Wi-Fi SSH 主機（選填）'}
                        placeholder={driver === 'kobo' ? '例如 kobo 或 192.168.x.x' : '例如 kindle'}
                        size="small"
                      />
                    )}
                  />
                  <Autocomplete
                    freeSolo={!hostAllowlistRestricted}
                    options={sshOptions}
                    value={sshUsbHost}
                    inputValue={sshUsbHost}
                    disabled={busy}
                    fullWidth
                    onChange={(_, next) => setSshUsbHost(typeof next === 'string' ? next : '')}
                    onInputChange={(_, next) => setSshUsbHost(next)}
                    renderInput={(params) => (
                      <TextField
                        {...params}
                        label="USB SSH 主機（選填）"
                        placeholder={driver === 'kindle' ? '例如 kindle-usb' : '選填，如 kobo-usb'}
                        size="small"
                      />
                    )}
                  />
                </Stack>
                <Typography variant="caption" color="text.secondary">
                  {hostAllowlistRestricted
                    ? '已啟用白名單限制（EINK_ALLOWED_HOSTS）：請從允許清單選取，USB 與 Wi-Fi 至少填寫一項。'
                    : '可直接輸入 ~/.ssh/config 別名或裝置 IP（下拉會自動帶出 ~/.ssh/config 建議）；USB 與 Wi-Fi 至少填寫一項，兩者皆填時可於面板一鍵切換。'}
                </Typography>
              </Stack>
            )}

            <FormControl size="small" fullWidth>
              <InputLabel id="add-device-orientation-label">預設顯示方向</InputLabel>
              <Select
                labelId="add-device-orientation-label"
                label="預設顯示方向"
                value={orientation}
                disabled={busy}
                onChange={(e) => setOrientation(e.target.value as EinkOrientation)}
              >
                <MenuItem value="landscape-right">橫式（USB 在右）</MenuItem>
                <MenuItem value="landscape-left">橫式（USB 在左）</MenuItem>
                <MenuItem value="portrait">直式</MenuItem>
              </Select>
            </FormControl>

            {error && <Alert severity="warning">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button type="submit" variant="contained" disabled={busy}>
            建立裝置
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
