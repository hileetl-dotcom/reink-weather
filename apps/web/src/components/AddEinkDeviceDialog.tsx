import {
  Alert,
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
  getDefaultProfileForDriver,
  type CreateEinkDeviceRequest,
  type EinkDeviceDriverType,
  type EinkDeviceProfileRef,
  type EinkOrientation,
} from '@weather/shared';
import { useEffect, useState, type FormEvent } from 'react';

export interface AddEinkDeviceDialogProps {
  open: boolean;
  allowedHosts: readonly string[];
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

export function AddEinkDeviceDialog({
  open,
  allowedHosts,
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
  const [sshHost, setSshHost] = useState('');
  const [orientation, setOrientation] = useState<EinkOrientation>('landscape-right');
  const [error, setError] = useState<string | null>(null);

  const pickDefaultHost = (nextDriver: EinkDeviceDriverType): string => {
    if (nextDriver === 'kobo') {
      return allowedHosts.find((h) => h.toLowerCase().includes('kobo')) ?? allowedHosts[0] ?? 'kobo';
    }
    if (nextDriver === 'kindle') {
      return (
        allowedHosts.find((h) => h.toLowerCase().includes('kindle')) ??
        allowedHosts[0] ??
        'kindle-usb'
      );
    }
    return '';
  };

  useEffect(() => {
    if (open) {
      setDriver('kobo');
      setName(DRIVER_META.kobo.defaultName);
      setProfileId(getDefaultProfileForDriver('kobo'));
      setSshHost(pickDefaultHost('kobo'));
      setOrientation('landscape-right');
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleDriverChange = (nextDriver: EinkDeviceDriverType) => {
    setDriver(nextDriver);
    setName(DRIVER_META[nextDriver].defaultName);
    setProfileId(getDefaultProfileForDriver(nextDriver));
    setSshHost(pickDefaultHost(nextDriver));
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

    if (driver !== 'generic-pull' && !sshHost.trim()) {
      setError('請選擇或輸入白名單中的 SSH 主機');
      return;
    }

    setError(null);
    await onCreate({
      name: trimmedName,
      driver,
      deviceProfileId: profileId,
      ...(profileId === 'custom' ? { customWidth, customHeight } : {}),
      ...(driver !== 'generic-pull' ? { sshHost: sshHost.trim() } : {}),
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
              <FormControl size="small" fullWidth>
                <InputLabel id="add-device-ssh-host-label">SSH 主機（白名單）</InputLabel>
                <Select
                  labelId="add-device-ssh-host-label"
                  label="SSH 主機（白名單）"
                  value={allowedHosts.includes(sshHost) ? sshHost : ''}
                  disabled={busy}
                  onChange={(e) => setSshHost(String(e.target.value))}
                >
                  {allowedHosts.map((host) => (
                    <MenuItem key={host} value={host}>
                      {host}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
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
