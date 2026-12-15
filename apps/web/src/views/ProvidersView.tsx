import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DeleteIcon from '@mui/icons-material/Delete';
import ErrorIcon from '@mui/icons-material/Error';
import KeyIcon from '@mui/icons-material/Key';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import RestoreIcon from '@mui/icons-material/Restore';
import SaveIcon from '@mui/icons-material/Save';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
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
  InputAdornment,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import type { ProviderConfig, UpdateProviderConfigRequest } from '@weather/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { formatTaipeiDateTime, getProviderDisplayName } from '../utils/format.js';

const CWA_OPENDATA_URL = 'https://opendata.cwa.gov.tw/';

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

function getApiKeySourceLabel(provider: ProviderConfig): string | null {
  if (!provider.requiresApiKey) {
    return null;
  }
  if (!provider.apiKeyConfigured) {
    return '尚未設定授權碼';
  }
  const sourceText = provider.apiKeySource === 'database' ? '網頁後台' : '.env 環境變數';
  return provider.apiKeyHint
    ? `授權碼已設定（${sourceText} · ${provider.apiKeyHint}）`
    : `授權碼已設定（${sourceText}）`;
}

function ProviderConfigCard({ provider, busy, onUpdate }: ProviderCardProps) {
  const [intervalStr, setIntervalStr] = useState(String(provider.fetchIntervalMinutes));
  const [weightStr, setWeightStr] = useState(String(provider.weight));
  const [validationError, setValidationError] = useState<string | null>(null);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);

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

  const needsApiKeySetup = Boolean(provider.requiresApiKey && !provider.apiKeyConfigured);
  const apiKeyBadgeLabel = getApiKeySourceLabel(provider);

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

  const handleSaveApiKey = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      return;
    }
    await onUpdate(provider.providerId, { apiKey: trimmed });
    setApiKeyInput('');
    setShowApiKey(false);
  };

  const handleClearStoredApiKey = async () => {
    await onUpdate(provider.providerId, { apiKey: null });
    setApiKeyInput('');
  };

  const apiKeyHelperText =
    provider.apiKeySource === 'database'
      ? `目前使用網頁後台儲存之授權碼（${provider.apiKeyHint ?? '已遮罩'}），僅存於本機 SQLite，絕不明文回傳。${
          provider.envApiKeyConfigured ? '清除後將自動回退至 .env 設定。' : ''
        }`
      : provider.apiKeySource === 'env'
        ? `目前使用伺服器 .env／環境變數之授權碼（${provider.apiKeyHint ?? '已遮罩'}）。於此貼上新授權碼儲存將優先覆蓋 .env。`
        : '儲存後免重啟立即生效，且 Kindle / Kobo Standalone 佈署也會自動沿用此授權碼。';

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
                {apiKeyBadgeLabel && (
                  <Chip
                    icon={<KeyIcon />}
                    label={apiKeyBadgeLabel}
                    size="small"
                    variant="outlined"
                    color={provider.apiKeyConfigured ? 'info' : 'warning'}
                  />
                )}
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

          {needsApiKeySetup ? (
            <Alert severity="warning">
              尚未設定中央氣象署（CWA）授權碼，目前系統僅以 Open-Meteo 單一來源提供預報。請於下方貼上免費授權碼即可立即啟用台灣官方預報與雙來源融合（免重啟）。
            </Alert>
          ) : provider.lastError ? (
            <Alert severity="error" icon={<ErrorIcon fontSize="small" />}>
              最近錯誤：{provider.lastError}
            </Alert>
          ) : (
            <Alert severity="success" icon={<CheckCircleIcon fontSize="small" />}>
              目前無錯誤紀錄，來源運作狀態正常。
            </Alert>
          )}

          {provider.requiresApiKey && (
            <>
              <Divider />
              <Paper
                variant="outlined"
                sx={{ p: 2, borderRadius: 2, bgcolor: 'action.hover' }}
              >
                <Stack spacing={1.5}>
                  <Stack
                    direction={{ xs: 'column', sm: 'row' }}
                    spacing={1}
                    sx={{
                      justifyContent: 'space-between',
                      alignItems: { xs: 'flex-start', sm: 'center' },
                    }}
                  >
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                      <KeyIcon fontSize="small" color="primary" />
                      <Typography variant="subtitle2">API 授權碼設定（免重啟即生效）</Typography>
                    </Stack>
                    <Button
                      component="a"
                      href={CWA_OPENDATA_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      size="small"
                      variant="text"
                      endIcon={<OpenInNewIcon fontSize="small" />}
                    >
                      前往氣象資料開放平臺免費申請
                    </Button>
                  </Stack>

                  {!provider.apiKeyConfigured && (
                    <Typography variant="caption" color="text.secondary">
                      取得步驟：① 至氣象資料開放平臺免費註冊並登入 → ② 點選「取得授權碼」複製（通常以{' '}
                      <code>CWA-</code> 開頭）→ ③ 貼到下方欄位並按下「儲存金鑰」。
                    </Typography>
                  )}

                  <Box component="form" noValidate onSubmit={(e) => void handleSaveApiKey(e)}>
                    <Stack
                      direction={{ xs: 'column', sm: 'row' }}
                      spacing={1.5}
                      sx={{ alignItems: { xs: 'stretch', sm: 'flex-start' } }}
                    >
                      <TextField
                        label="中央氣象署授權碼 (CWA_API_KEY)"
                        type={showApiKey ? 'text' : 'password'}
                        size="small"
                        fullWidth
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        placeholder={
                          provider.apiKeyConfigured
                            ? '輸入新授權碼即可覆蓋目前設定（例如 CWA-XXXXXXXX-...）'
                            : '貼上您的授權碼（例如 CWA-XXXXXXXX-...）'
                        }
                        helperText={apiKeyHelperText}
                        disabled={busy}
                        slotProps={{
                          input: {
                            endAdornment: (
                              <InputAdornment position="end">
                                <IconButton
                                  aria-label={showApiKey ? '隱藏授權碼' : '顯示授權碼'}
                                  onClick={() => setShowApiKey((prev) => !prev)}
                                  edge="end"
                                  size="small"
                                >
                                  {showApiKey ? (
                                    <VisibilityOffIcon fontSize="small" />
                                  ) : (
                                    <VisibilityIcon fontSize="small" />
                                  )}
                                </IconButton>
                              </InputAdornment>
                            ),
                          },
                        }}
                      />

                      <Stack direction="row" spacing={1} sx={{ pt: { sm: 0.25 }, flexShrink: 0 }}>
                        <Button
                          type="submit"
                          variant="contained"
                          startIcon={<SaveIcon />}
                          disabled={busy || apiKeyInput.trim() === ''}
                        >
                          儲存金鑰
                        </Button>
                        {provider.hasStoredApiKey && (
                          <Button
                            type="button"
                            variant="outlined"
                            color="warning"
                            startIcon={<DeleteIcon />}
                            disabled={busy}
                            onClick={() => void handleClearStoredApiKey()}
                          >
                            清除金鑰
                          </Button>
                        )}
                      </Stack>
                    </Stack>
                  </Box>
                </Stack>
              </Paper>
            </>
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
  const errorCount = providers.filter(
    (item) => Boolean(item.lastError) && !(item.requiresApiKey && !item.apiKeyConfigured),
  ).length;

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
