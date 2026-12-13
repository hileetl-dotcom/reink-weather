import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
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
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import type { ProviderConfig, UpdateProviderConfigRequest } from '@weather/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { formatTaipeiDateTime, getProviderDisplayName } from '../utils/format.js';

export interface ProvidersViewProps {
  providers: readonly ProviderConfig[];
  busy: boolean;
  onUpdateProvider: (providerId: string, input: UpdateProviderConfigRequest) => Promise<void>;
}

interface ProviderCardProps {
  provider: ProviderConfig;
  busy: boolean;
  onUpdate: (providerId: string, input: UpdateProviderConfigRequest) => Promise<void>;
}

function ProviderConfigCard({ provider, busy, onUpdate }: ProviderCardProps) {
  const [intervalStr, setIntervalStr] = useState(String(provider.fetchIntervalMinutes));
  const [weightStr, setWeightStr] = useState(String(provider.weight));
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setIntervalStr(String(provider.fetchIntervalMinutes));
    setWeightStr(String(provider.weight));
    setValidationError(null);
  }, [provider.fetchIntervalMinutes, provider.weight]);

  const parsedInterval = Number(intervalStr);
  const parsedWeight = Number(weightStr);
  const isDirty =
    intervalStr !== String(provider.fetchIntervalMinutes) ||
    weightStr !== String(provider.weight);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!Number.isInteger(parsedInterval) || parsedInterval <= 0) {
      setValidationError('快取更新頻率必須為大於 0 的整數（分鐘）');
      return;
    }
    if (!Number.isFinite(parsedWeight) || parsedWeight < 0) {
      setValidationError('綜合權重必須為大於或等於 0 的數值');
      return;
    }
    setValidationError(null);
    await onUpdate(provider.providerId, {
      fetchIntervalMinutes: parsedInterval,
      weight: parsedWeight,
    });
  };

  return (
    <Card>
      <CardContent>
        <Stack spacing={2}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1}
            sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' } }}
          >
            <Box>
              <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography variant="h6">{getProviderDisplayName(provider.providerId)}</Typography>
                <Chip
                  label={provider.providerId}
                  size="small"
                  variant="outlined"
                  sx={{ fontFamily: 'monospace' }}
                />
                <Chip
                  label={provider.enabled ? '已啟用' : '已停用'}
                  size="small"
                  color={provider.enabled ? 'success' : 'default'}
                />
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                上次成功抓取：
                {provider.lastFetchedAt ? formatTaipeiDateTime(provider.lastFetchedAt) : '尚未抓取'}
              </Typography>
            </Box>

            <FormControlLabel
              control={
                <Switch
                  checked={provider.enabled}
                  disabled={busy}
                  onChange={(_, checked) => {
                    void onUpdate(provider.providerId, { enabled: checked });
                  }}
                />
              }
              label={provider.enabled ? '啟用中' : '已停用'}
            />
          </Stack>

          {provider.lastError ? (
            <Alert severity="error" icon={<ErrorIcon fontSize="small" />}>
              最近錯誤：{provider.lastError}
            </Alert>
          ) : (
            <Alert severity="success" icon={<CheckCircleIcon fontSize="small" />}>
              目前無錯誤紀錄，來源運作狀態正常。
            </Alert>
          )}

          <Divider />

          <Box component="form" noValidate onSubmit={(e) => void handleSubmit(e)}>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={2}
              sx={{ alignItems: { xs: 'stretch', sm: 'flex-start' } }}
            >
              <TextField
                label="快取更新頻率（分鐘）"
                type="number"
                size="small"
                value={intervalStr}
                onChange={(e) => setIntervalStr(e.target.value)}
                slotProps={{ htmlInput: { min: 1, step: 1 } }}
                helperText="查詢超過此間隔才重抓來源"
                disabled={busy}
                sx={{ minWidth: 190 }}
              />
              <TextField
                label="綜合評估權重 (weight)"
                type="number"
                size="small"
                value={weightStr}
                onChange={(e) => setWeightStr(e.target.value)}
                slotProps={{ htmlInput: { min: 0, step: 0.1 } }}
                helperText="多來源加權融合比重（預設 1.0）"
                disabled={busy}
                sx={{ minWidth: 190 }}
              />

              <Stack direction="row" spacing={1} sx={{ pt: { sm: 0.25 } }}>
                <Button
                  type="submit"
                  variant="contained"
                  startIcon={<SaveIcon />}
                  disabled={busy || !isDirty}
                >
                  儲存設定
                </Button>
                <Button
                  type="button"
                  variant="outlined"
                  startIcon={<RestoreIcon />}
                  disabled={busy || !isDirty}
                  onClick={() => {
                    setIntervalStr(String(provider.fetchIntervalMinutes));
                    setWeightStr(String(provider.weight));
                    setValidationError(null);
                  }}
                >
                  重設
                </Button>
              </Stack>
            </Stack>

            {validationError && (
              <Alert severity="warning" sx={{ mt: 1.5 }}>
                {validationError}
              </Alert>
            )}
          </Box>
        </Stack>
      </CardContent>
    </Card>
  );
}

export function ProvidersView({ providers, busy, onUpdateProvider }: ProvidersViewProps) {
  const enabledCount = providers.filter((item) => item.enabled).length;
  const errorCount = providers.filter((item) => Boolean(item.lastError)).length;

  return (
    <Stack spacing={3}>
      <Grid container spacing={2}>
        <Grid size={{ xs: 4 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5 }}>
            <Typography variant="caption" color="text.secondary">
              已註冊來源
            </Typography>
            <Typography variant="h5" sx={{ mt: 0.5 }}>
              {providers.length}
            </Typography>
          </Paper>
        </Grid>
        <Grid size={{ xs: 4 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5 }}>
            <Typography variant="caption" color="text.secondary">
              啟用中
            </Typography>
            <Typography variant="h5" color="success.main" sx={{ mt: 0.5 }}>
              {enabledCount}
            </Typography>
          </Paper>
        </Grid>
        <Grid size={{ xs: 4 }}>
          <Paper variant="outlined" sx={{ p: 2, borderRadius: 2.5 }}>
            <Typography variant="caption" color="text.secondary">
              異常紀錄
            </Typography>
            <Typography
              variant="h5"
              color={errorCount > 0 ? 'error.main' : 'text.primary'}
              sx={{ mt: 0.5 }}
            >
              {errorCount}
            </Typography>
          </Paper>
        </Grid>
      </Grid>

      {providers.length === 0 ? (
        <Alert severity="info">目前尚未註冊任何氣象資料來源。</Alert>
      ) : (
        <Stack spacing={2}>
          {providers.map((provider) => (
            <ProviderConfigCard
              key={provider.providerId}
              provider={provider}
              busy={busy}
              onUpdate={onUpdateProvider}
            />
          ))}
        </Stack>
      )}
    </Stack>
  );
}
