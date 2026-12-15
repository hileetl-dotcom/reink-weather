import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  Grid,
  LinearProgress,
  Paper,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import CloudSyncIcon from '@mui/icons-material/CloudSync';
import EventNoteIcon from '@mui/icons-material/EventNote';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import RefreshIcon from '@mui/icons-material/Refresh';
import TableRowsIcon from '@mui/icons-material/TableRows';
import UmbrellaIcon from '@mui/icons-material/Umbrella';
import ViewAgendaIcon from '@mui/icons-material/ViewAgenda';
import WbSunnyIcon from '@mui/icons-material/WbSunny';
import type {
  DefaultLocation,
  LocationRef,
  SynthesizedForecastResponse,
  SynthesizedForecastSegment,
  SynthesizedForecastSummaryFocus,
} from '@weather/shared';
import { useState } from 'react';
import { LocationSelector } from '../components/LocationSelector.js';
import { WeatherConditionIcon } from '../components/WeatherConditionIcon.js';
import {
  CONDITION_LABELS,
  CONFIDENCE_META,
  RESOLVED_BY_LABELS,
  createPresetDateRange,
  dateTimeLocalToTaipeiIso,
  formatFocusTimeSpan,
  formatShortTaipeiRange,
  formatSourceRainComparison,
  formatSourceTempComparison,
  formatTaipeiDateTime,
  getProviderShortName,
  splitLocationId,
  toTaipeiDateTimeLocalValue,
} from '../utils/format.js';

export type ForecastState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'loaded'; data: SynthesizedForecastResponse }
  | { kind: 'empty'; message: string }
  | { kind: 'error'; message: string };

export interface ForecastQueryFilter {
  countyId: string;
  townshipId: string;
  startLocal: string;
  endLocal: string;
}

export interface ForecastDashboardViewProps {
  counties: readonly LocationRef[];
  townshipsByCounty: Record<string, LocationRef[]>;
  ensureCountyTownships: (countyId: string) => Promise<void>;
  defaultLocations: readonly DefaultLocation[];
  forecast: ForecastState;
  filter: ForecastQueryFilter;
  onFilterChange: (next: ForecastQueryFilter, triggerLoad?: boolean) => void;
  onLoadForecast: (options?: { refresh?: boolean; filter?: ForecastQueryFilter }) => Promise<void>;
  onNavigateLocations: () => void;
  cwaNeedsApiKey?: boolean;
  onNavigateProviders?: () => void;
}

function getRainBarColor(probability: number): 'primary' | 'info' | 'warning' | 'error' {
  if (probability >= 70) return 'error';
  if (probability >= 40) return 'warning';
  if (probability >= 20) return 'info';
  return 'primary';
}

function formatTempRange(minC: number, maxC: number): string {
  return minC === maxC ? `${minC}°C` : `${minC}–${maxC}°C`;
}

function formatApparentTempRange(minC?: number, maxC?: number): string | null {
  if (minC === undefined || maxC === undefined) {
    return null;
  }
  return `體感 ${formatTempRange(minC, maxC)}`;
}

function isDefaultOvernightSegment(seg: SynthesizedForecastSegment): boolean {
  if (seg.sourceType !== 'default') {
    return false;
  }
  const startDate = new Date(seg.startTime);
  const endDate = new Date(seg.endTime);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return false;
  }
  const startLocal = toTaipeiDateTimeLocalValue(startDate);
  const endLocal = toTaipeiDateTimeLocalValue(endDate);
  const startDay = startLocal.slice(0, 10);
  const endDay = endLocal.slice(0, 10);
  const startHour = Number(startLocal.slice(11, 13));
  const endHour = Number(endLocal.slice(11, 13));
  const endMin = Number(endLocal.slice(14, 16));
  return (
    startDay === endDay &&
    startHour >= 0 &&
    startHour < 6 &&
    (endHour < 6 || (endHour === 6 && endMin === 0))
  );
}

function isSegmentInSmartFocus(
  seg: SynthesizedForecastSegment,
  focus?: SynthesizedForecastSummaryFocus,
): boolean {
  if (!focus || focus.mode !== 'smart_day') {
    return true;
  }
  if (isDefaultOvernightSegment(seg)) {
    return false;
  }
  const focusStartMs = Date.parse(focus.startTime);
  const focusEndMs = Date.parse(focus.endTime);
  const segStartMs = Date.parse(seg.startTime);
  const segEndMs = Date.parse(seg.endTime);
  if (
    Number.isNaN(focusStartMs) ||
    Number.isNaN(focusEndMs) ||
    Number.isNaN(segStartMs) ||
    Number.isNaN(segEndMs)
  ) {
    return true;
  }
  return segEndMs > focusStartMs && segStartMs < focusEndMs;
}

function SegmentTimelineCards({
  segments,
  summaryFocus,
}: {
  segments: readonly SynthesizedForecastSegment[];
  summaryFocus?: SynthesizedForecastSummaryFocus;
}) {
  return (
    <Stack spacing={1.5}>
      {segments.map((seg) => {
        const conf = CONFIDENCE_META[seg.confidence];
        const inSummary = isSegmentInSmartFocus(seg, summaryFocus);
        return (
          <Paper
            key={`${seg.location.id}-${seg.startTime}-${seg.endTime}-${seg.sourceType}`}
            variant="outlined"
            sx={{
              p: 2,
              borderRadius: 2.5,
              borderLeftWidth: 4,
              borderLeftColor: seg.sourceType === 'schedule' ? 'secondary.main' : 'primary.main',
              ...(inSummary ? {} : { opacity: 0.78 }),
            }}
          >
            <Grid container spacing={2} sx={{ alignItems: 'center' }}>
              <Grid size={{ xs: 12, md: 4 }}>
                <Typography variant="subtitle2" color="text.secondary">
                  {formatShortTaipeiRange(seg.startTime, seg.endTime)}
                </Typography>
                <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.5 }}>
                  <Typography variant="subtitle1">{seg.location.name}</Typography>
                  {seg.sourceType === 'schedule' ? (
                    <Chip
                      icon={<EventNoteIcon />}
                      label={seg.matchedEventTitle ? `行程：${seg.matchedEventTitle}` : '行程地區'}
                      size="small"
                      color="secondary"
                      variant="outlined"
                    />
                  ) : (
                    <Chip
                      icon={<LocationOnIcon />}
                      label="預設地區"
                      size="small"
                      variant="outlined"
                    />
                  )}
                  {!inSummary && (
                    <Chip label="未計入主摘要" size="small" variant="outlined" color="default" />
                  )}
                </Stack>
              </Grid>

              <Grid size={{ xs: 6, sm: 4, md: 3 }}>
                <Stack direction="row" spacing={1.25} sx={{ alignItems: 'center' }}>
                  <WeatherConditionIcon condition={seg.condition} sx={{ fontSize: 30 }} />
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 700 }}>
                      {CONDITION_LABELS[seg.condition]}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {seg.weatherText}
                    </Typography>
                  </Box>
                </Stack>
              </Grid>

              <Grid size={{ xs: 6, sm: 4, md: 2 }}>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  溫度
                </Typography>
                <Typography variant="h6" sx={{ lineHeight: 1.2 }}>
                  {formatTempRange(seg.temperature.minC, seg.temperature.maxC)}
                </Typography>
                {seg.temperature.apparentC !== undefined && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    體感 {seg.temperature.apparentC}°C
                  </Typography>
                )}
                {seg.temperature.spreadMinMaxC && (
                  <Typography
                    variant="caption"
                    color={seg.confidence === 'low' ? 'error.main' : 'warning.dark'}
                    sx={{ display: 'block' }}
                  >
                    {seg.sourceDetails && seg.sourceDetails.length > 1
                      ? formatSourceTempComparison(seg.sourceDetails)
                      : `分歧 ${seg.temperature.spreadMinMaxC[0]}–${seg.temperature.spreadMinMaxC[1]}°C`}
                  </Typography>
                )}
              </Grid>

              <Grid size={{ xs: 12, sm: 4, md: 3 }}>
                <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary">
                    降雨機率
                  </Typography>
                  <Typography variant="body2" sx={{ fontWeight: 700 }}>
                    {seg.precipitation.probability}%
                  </Typography>
                </Stack>
                <LinearProgress
                  variant="determinate"
                  value={seg.precipitation.probability}
                  color={getRainBarColor(seg.precipitation.probability)}
                  sx={{ height: 6, borderRadius: 3, my: 0.75 }}
                />
                {seg.sourceDetails && seg.sourceDetails.length > 1 ? (
                  <Typography
                    variant="caption"
                    color={
                      seg.confidence === 'low'
                        ? 'error.main'
                        : seg.confidence === 'medium'
                          ? 'warning.dark'
                          : 'text.secondary'
                    }
                    sx={{ display: 'block', mb: 0.5, fontWeight: seg.confidence === 'low' ? 600 : 400 }}
                  >
                    {formatSourceRainComparison(seg.sourceDetails)}
                  </Typography>
                ) : (
                  seg.precipitation.probabilitySpread && (
                    <Typography variant="caption" color="warning.dark" sx={{ display: 'block', mb: 0.5 }}>
                      來源分歧：{seg.precipitation.probabilitySpread[0]}–
                      {seg.precipitation.probabilitySpread[1]}%
                    </Typography>
                  )
                )}
                <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                  <Chip
                    label={seg.sources.map(getProviderShortName).join(' · ')}
                    size="small"
                    variant="outlined"
                  />
                  <Chip label={conf.label} size="small" color={conf.color} variant="outlined" />
                </Stack>
              </Grid>
            </Grid>
          </Paper>
        );
      })}
    </Stack>
  );
}

export function ForecastDashboardView({
  counties,
  townshipsByCounty,
  ensureCountyTownships,
  defaultLocations,
  forecast,
  filter,
  onFilterChange,
  onLoadForecast,
  onNavigateLocations,
  cwaNeedsApiKey = false,
  onNavigateProviders,
}: ForecastDashboardViewProps) {
  const [viewMode, setViewMode] = useState<'timeline' | 'table'>('timeline');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [cwaBannerDismissed, setCwaBannerDismissed] = useState(false);

  const activeOverrideId = filter.townshipId || filter.countyId;

  const validateAndApply = (nextFilter: ForecastQueryFilter, refresh = false) => {
    if (nextFilter.startLocal && nextFilter.endLocal) {
      const startIso = dateTimeLocalToTaipeiIso(nextFilter.startLocal);
      const endIso = dateTimeLocalToTaipeiIso(nextFilter.endLocal);
      if (new Date(startIso).getTime() >= new Date(endIso).getTime()) {
        setRangeError('結束時間必須晚於開始時間');
        return;
      }
    }
    setRangeError(null);
    onFilterChange(nextFilter, false);
    void onLoadForecast({ refresh, filter: nextFilter });
  };

  const applyPresetRange = (preset: 'today' | '36h' | '3d' | 'clear') => {
    if (preset === 'clear') {
      validateAndApply({ ...filter, startLocal: '', endLocal: '' });
      return;
    }
    const { startLocal, endLocal } = createPresetDateRange(preset);
    validateAndApply({ ...filter, startLocal, endLocal });
  };

  const handleQuickLocationSelect = (locationId: string) => {
    const split = splitLocationId(locationId);
    if (split.countyId) {
      void ensureCountyTownships(split.countyId);
    }
    const nextFilter: ForecastQueryFilter = {
      ...filter,
      countyId: split.countyId,
      townshipId: split.townshipId,
    };
    validateAndApply(nextFilter);
  };

  const isLoading = forecast.kind === 'loading';

  return (
    <Stack spacing={3}>
      {cwaNeedsApiKey && !cwaBannerDismissed && (
        <Alert
          severity="info"
          onClose={() => setCwaBannerDismissed(true)}
          action={
            onNavigateProviders ? (
              <Button color="inherit" size="small" variant="outlined" onClick={onNavigateProviders}>
                前往設定 CWA 授權碼
              </Button>
            ) : undefined
          }
        >
          目前為 <strong>Open-Meteo 免金鑰模式</strong>
          。若要啟用台灣中央氣象署（CWA）官方預報與雙來源背書融合，可至「氣象來源」直接貼上免費授權碼（免重啟）。
        </Alert>
      )}

      {/* 查詢控制列 */}
      <Card>
        <CardContent>
          <Stack spacing={2}>
            <Stack
              direction={{ xs: 'column', md: 'row' }}
              spacing={1.5}
              sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', md: 'center' } }}
            >
              <Box>
                <Typography variant="subtitle1">查詢條件與區域覆寫</Typography>
                <Typography variant="body2" color="text.secondary">
                  預設依作息聚焦今日預報（21:00 後切換明日，並排除無行程深夜 00:00–06:00）；下方保留完整分時段。
                </Typography>
              </Box>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Button
                  variant="outlined"
                  startIcon={<RefreshIcon />}
                  disabled={isLoading}
                  onClick={() => validateAndApply(filter, false)}
                >
                  重新查詢
                </Button>
                <Button
                  variant="contained"
                  startIcon={<CloudSyncIcon />}
                  disabled={isLoading}
                  onClick={() => validateAndApply(filter, true)}
                >
                  強制更新來源
                </Button>
              </Stack>
            </Stack>

            <Grid container spacing={2} sx={{ alignItems: 'center' }}>
              <Grid size={{ xs: 12, lg: 6 }}>
                <LocationSelector
                  counties={counties}
                  townshipsByCounty={townshipsByCounty}
                  ensureCountyTownships={ensureCountyTownships}
                  countyId={filter.countyId}
                  townshipId={filter.townshipId}
                  allowEmptyCounty
                  countyLabel="覆寫縣市（選填）"
                  townshipLabel="覆寫鄉鎮市區（選填）"
                  countyPlaceholder="自動（主預設＋行程解析）"
                  townshipPlaceholder="全縣市（36h）"
                  fullWidth
                  onChange={({ countyId, townshipId }) => {
                    validateAndApply({ ...filter, countyId, townshipId });
                  }}
                />
              </Grid>

              <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
                <TextField
                  label="開始時間 (+08:00)"
                  type="datetime-local"
                  size="small"
                  fullWidth
                  slotProps={{ inputLabel: { shrink: true } }}
                  value={filter.startLocal}
                  onChange={(e) => onFilterChange({ ...filter, startLocal: e.target.value }, false)}
                />
              </Grid>

              <Grid size={{ xs: 12, sm: 6, lg: 3 }}>
                <TextField
                  label="結束時間 (+08:00)"
                  type="datetime-local"
                  size="small"
                  fullWidth
                  slotProps={{ inputLabel: { shrink: true } }}
                  value={filter.endLocal}
                  onChange={(e) => onFilterChange({ ...filter, endLocal: e.target.value }, false)}
                />
              </Grid>
            </Grid>

            {rangeError && <Alert severity="warning">{rangeError}</Alert>}

            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <CalendarMonthIcon fontSize="small" color="action" />
              <Typography variant="caption" color="text.secondary">
                快速時間區間：
              </Typography>
              <Chip label="預設（自動聚焦）" size="small" variant={!filter.startLocal && !filter.endLocal ? 'filled' : 'outlined'} color={!filter.startLocal && !filter.endLocal ? 'primary' : 'default'} onClick={() => applyPresetRange('clear')} />
              <Chip label="今日" size="small" variant="outlined" onClick={() => applyPresetRange('today')} />
              <Chip label="未來 36 小時" size="small" variant="outlined" onClick={() => applyPresetRange('36h')} />
              <Chip label="未來 3 天" size="small" variant="outlined" onClick={() => applyPresetRange('3d')} />

              {defaultLocations.length > 0 && (
                <>
                  <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
                  <Typography variant="caption" color="text.secondary">
                    快速對比常用地區：
                  </Typography>
                  <Chip
                    label="自動解析"
                    size="small"
                    color={activeOverrideId === '' ? 'primary' : 'default'}
                    variant={activeOverrideId === '' ? 'filled' : 'outlined'}
                    onClick={() => handleQuickLocationSelect('')}
                  />
                  {defaultLocations.map((item) => (
                    <Chip
                      key={item.id}
                      label={item.location.name}
                      size="small"
                      color={activeOverrideId === item.location.id ? 'primary' : 'default'}
                      variant={activeOverrideId === item.location.id ? 'filled' : 'outlined'}
                      onClick={() => handleQuickLocationSelect(item.location.id)}
                    />
                  ))}
                </>
              )}
            </Stack>
          </Stack>
        </CardContent>
      </Card>

      {/* 載入／空值／錯誤狀態 */}
      {forecast.kind === 'loading' && (
        <Card>
          <CardContent>
            <Stack spacing={2}>
              <Skeleton variant="text" width="55%" height={36} />
              <Grid container spacing={2}>
                {[0, 1, 2, 3].map((idx) => (
                  <Grid key={idx} size={{ xs: 6, md: 3 }}>
                    <Skeleton variant="rounded" height={88} />
                  </Grid>
                ))}
              </Grid>
              <Skeleton variant="rounded" height={160} />
            </Stack>
          </CardContent>
        </Card>
      )}

      {forecast.kind === 'empty' && (
        <Alert
          severity="info"
          action={
            <Button color="inherit" size="small" onClick={onNavigateLocations}>
              前往預設地區管理
            </Button>
          }
        >
          {forecast.message}
        </Alert>
      )}

      {forecast.kind === 'error' && (
        <Alert severity="error">無法取得綜合預報：{forecast.message}</Alert>
      )}

      {/* 綜合摘要與分時段明細 */}
      {forecast.kind === 'loaded' && (
        <>
          <Card
            sx={{
              background:
                'linear-gradient(135deg, rgba(224,242,254,0.65) 0%, rgba(255,255,255,1) 60%, rgba(240,253,250,0.65) 100%)',
            }}
          >
            <CardContent sx={{ p: { xs: 2.5, sm: 3 } }}>
              <Stack spacing={2.5}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={2}
                  sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}
                >
                  <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                    <WeatherConditionIcon
                      condition={forecast.data.summary.primaryCondition}
                      sx={{ fontSize: 44 }}
                    />
                    <Box>
                      <Typography variant="overline" color="primary.dark" sx={{ fontWeight: 700 }}>
                        {forecast.data.summary.focus?.mode === 'smart_day'
                          ? `${forecast.data.summary.focus.label} · ${formatFocusTimeSpan(
                              forecast.data.summary.focus.startTime,
                              forecast.data.summary.focus.endTime,
                            )}`
                          : 'API-first 綜合摘要'}
                      </Typography>
                      <Typography variant="h5">{forecast.data.summary.headline}</Typography>
                    </Box>
                  </Stack>

                  <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                    {forecast.data.summary.focus?.mode === 'smart_day' && (
                      <Chip
                        label={`${forecast.data.summary.focus.label}（${formatFocusTimeSpan(
                          forecast.data.summary.focus.startTime,
                          forecast.data.summary.focus.endTime,
                        )}）`}
                        color={
                          forecast.data.summary.focus.targetDay === 'tomorrow'
                            ? 'secondary'
                            : 'primary'
                        }
                      />
                    )}
                    {forecast.data.summary.focus?.excludedOvernight && (
                      <Chip label="已排除無行程深夜 00–06" size="small" variant="outlined" />
                    )}
                    <Chip
                      label={`解析模式：${RESOLVED_BY_LABELS[forecast.data.resolvedBy]}`}
                      color={forecast.data.resolvedBy === 'default' ? 'primary' : 'secondary'}
                      variant="outlined"
                    />
                    {forecast.data.summary.confidence && (
                      <Chip
                        label={CONFIDENCE_META[forecast.data.summary.confidence].label}
                        color={CONFIDENCE_META[forecast.data.summary.confidence].color}
                        variant="outlined"
                      />
                    )}
                    {forecast.data.summary.hasDivergence && (
                      <Chip label="來源分歧" color="warning" />
                    )}
                  </Stack>
                </Stack>

                <Grid container spacing={2}>
                  <Grid size={{ xs: 6, md: 3 }}>
                    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, height: '100%' }}>
                      <Typography variant="caption" color="text.secondary">
                        溫度區間
                      </Typography>
                      <Typography variant="h5" sx={{ mt: 0.5 }}>
                        {formatTempRange(
                          forecast.data.summary.tempMinC,
                          forecast.data.summary.tempMaxC,
                        )}
                      </Typography>
                      {(() => {
                        const apparentLabel = formatApparentTempRange(
                          forecast.data.summary.apparentTempMinC,
                          forecast.data.summary.apparentTempMaxC,
                        );
                        return apparentLabel ? (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: 'block', mt: 0.25 }}
                          >
                            {apparentLabel}
                          </Typography>
                        ) : null;
                      })()}
                    </Paper>
                  </Grid>

                  <Grid size={{ xs: 6, md: 3 }}>
                    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, height: '100%' }}>
                      <Typography variant="caption" color="text.secondary">
                        最高降雨機率
                      </Typography>
                      <Typography variant="h5" sx={{ mt: 0.5 }}>
                        {forecast.data.summary.maxRainProbability}%
                      </Typography>
                      <LinearProgress
                        variant="determinate"
                        value={forecast.data.summary.maxRainProbability}
                        color={getRainBarColor(forecast.data.summary.maxRainProbability)}
                        sx={{ mt: 1, height: 6, borderRadius: 3 }}
                      />
                    </Paper>
                  </Grid>

                  <Grid size={{ xs: 6, md: 3 }}>
                    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, height: '100%' }}>
                      <Typography variant="caption" color="text.secondary">
                        主要天氣現象
                      </Typography>
                      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 0.5 }}>
                        <WeatherConditionIcon
                          condition={forecast.data.summary.primaryCondition}
                          fontSize="small"
                        />
                        <Typography variant="h6">
                          {CONDITION_LABELS[forecast.data.summary.primaryCondition]}
                        </Typography>
                      </Stack>
                    </Paper>
                  </Grid>

                  <Grid size={{ xs: 6, md: 3 }}>
                    <Paper variant="outlined" sx={{ p: 2, borderRadius: 2, height: '100%' }}>
                      <Typography variant="caption" color="text.secondary">
                        涵蓋地區
                      </Typography>
                      <Typography variant="h6" sx={{ mt: 0.5 }}>
                        {forecast.data.summary.locationLabel}
                      </Typography>
                    </Paper>
                  </Grid>
                </Grid>

                <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                  <Chip
                    icon={
                      forecast.data.summary.umbrellaRecommended ? <UmbrellaIcon /> : <WbSunnyIcon />
                    }
                    label={
                      forecast.data.summary.umbrellaRecommended ? '建議攜帶雨具' : '暫不需帶傘'
                    }
                    color={forecast.data.summary.umbrellaRecommended ? 'info' : 'success'}
                  />
                  {forecast.data.summary.advisories.map((advisory) => (
                    <Chip
                      key={advisory}
                      label={advisory}
                      color="warning"
                      variant="outlined"
                    />
                  ))}
                </Stack>

                <Typography variant="caption" color="text.secondary">
                  {forecast.data.summary.focus?.mode === 'smart_day'
                    ? `摘要聚焦：${forecast.data.summary.focus.label}（${formatFocusTimeSpan(
                        forecast.data.summary.focus.startTime,
                        forecast.data.summary.focus.endTime,
                      )}） ｜ 明細區間：`
                    : '預報區間：'}
                  {formatShortTaipeiRange(
                    forecast.data.dateRange.start,
                    forecast.data.dateRange.end,
                  )}
                  {' ｜ '}產生時間：{formatTaipeiDateTime(forecast.data.generatedAt)}
                </Typography>
              </Stack>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <Stack
                direction={{ xs: 'column', sm: 'row' }}
                spacing={1.5}
                sx={{ justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'center' }, mb: 2 }}
              >
                <Box>
                  <Typography variant="subtitle1">
                    分時段明細（共 {forecast.data.segments.length} 個區段）
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    標示各時段解析來源（行程／預設）、多來源分歧區間與綜合信心度。
                  </Typography>
                </Box>

                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={viewMode}
                  onChange={(_, next: 'timeline' | 'table' | null) => {
                    if (next) setViewMode(next);
                  }}
                  aria-label="明細顯示模式"
                >
                  <ToggleButton value="timeline" aria-label="時間軸卡片">
                    <ViewAgendaIcon fontSize="small" sx={{ mr: 0.5 }} />
                    時間軸
                  </ToggleButton>
                  <ToggleButton value="table" aria-label="明細表格">
                    <TableRowsIcon fontSize="small" sx={{ mr: 0.5 }} />
                    表格
                  </ToggleButton>
                </ToggleButtonGroup>
              </Stack>

              {viewMode === 'timeline' ? (
                <SegmentTimelineCards
                  segments={forecast.data.segments}
                  summaryFocus={forecast.data.summary.focus}
                />
              ) : (
                <TableContainer component={Paper} variant="outlined">
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>時段</TableCell>
                        <TableCell>地區與解析來源</TableCell>
                        <TableCell>天氣</TableCell>
                        <TableCell>溫度</TableCell>
                        <TableCell>降雨機率</TableCell>
                        <TableCell>資料源與信心度</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {forecast.data.segments.map((seg) => {
                        const conf = CONFIDENCE_META[seg.confidence];
                        return (
                          <TableRow
                            key={`${seg.location.id}-${seg.startTime}-${seg.endTime}-${seg.sourceType}`}
                            hover
                          >
                            <TableCell sx={{ whiteSpace: 'nowrap' }}>
                              {formatShortTaipeiRange(seg.startTime, seg.endTime)}
                            </TableCell>
                            <TableCell>
                              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                                {seg.location.name}
                              </Typography>
                              <Box sx={{ mt: 0.5 }}>
                                {seg.sourceType === 'schedule' ? (
                                  <Chip
                                    label={
                                      seg.matchedEventTitle
                                        ? `行程：${seg.matchedEventTitle}`
                                        : '行程地區'
                                    }
                                    size="small"
                                    color="secondary"
                                    variant="outlined"
                                  />
                                ) : (
                                  <Chip label="預設地區" size="small" variant="outlined" />
                                )}
                              </Box>
                            </TableCell>
                            <TableCell>
                              <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                                <WeatherConditionIcon condition={seg.condition} fontSize="small" />
                                <Box>
                                  <Typography variant="body2">
                                    {CONDITION_LABELS[seg.condition]}
                                  </Typography>
                                  <Typography variant="caption" color="text.secondary">
                                    {seg.weatherText}
                                  </Typography>
                                </Box>
                              </Stack>
                            </TableCell>
                            <TableCell sx={{ whiteSpace: 'nowrap' }}>
                              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                                {formatTempRange(seg.temperature.minC, seg.temperature.maxC)}
                              </Typography>
                              {seg.temperature.apparentC !== undefined && (
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{ display: 'block' }}
                                >
                                  體感 {seg.temperature.apparentC}°C
                                </Typography>
                              )}
                              {seg.temperature.spreadMinMaxC && (
                                <Typography
                                  variant="caption"
                                  color={seg.confidence === 'low' ? 'error.main' : 'warning.dark'}
                                  sx={{ display: 'block' }}
                                >
                                  {seg.sourceDetails && seg.sourceDetails.length > 1
                                    ? formatSourceTempComparison(seg.sourceDetails)
                                    : `分歧 ${seg.temperature.spreadMinMaxC[0]}–${seg.temperature.spreadMinMaxC[1]}°C`}
                                </Typography>
                              )}
                            </TableCell>
                            <TableCell sx={{ minWidth: 160 }}>
                              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                                {seg.precipitation.probability}%
                              </Typography>
                              <LinearProgress
                                variant="determinate"
                                value={seg.precipitation.probability}
                                color={getRainBarColor(seg.precipitation.probability)}
                                sx={{ height: 5, borderRadius: 2, mt: 0.5 }}
                              />
                              {seg.sourceDetails && seg.sourceDetails.length > 1 ? (
                                <Typography
                                  variant="caption"
                                  color={
                                    seg.confidence === 'low'
                                      ? 'error.main'
                                      : seg.confidence === 'medium'
                                        ? 'warning.dark'
                                        : 'text.secondary'
                                  }
                                  sx={{ display: 'block', mt: 0.25 }}
                                >
                                  {formatSourceRainComparison(seg.sourceDetails)}
                                </Typography>
                              ) : (
                                seg.precipitation.probabilitySpread && (
                                  <Typography variant="caption" color="warning.dark" sx={{ display: 'block' }}>
                                    分歧 {seg.precipitation.probabilitySpread[0]}–
                                    {seg.precipitation.probabilitySpread[1]}%
                                  </Typography>
                                )
                              )}
                            </TableCell>
                            <TableCell>
                              <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
                                <Chip
                                  label={seg.sources.map(getProviderShortName).join(' · ')}
                                  size="small"
                                  variant="outlined"
                                />
                                <Chip
                                  label={conf.label}
                                  size="small"
                                  color={conf.color}
                                  variant="outlined"
                                />
                              </Stack>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </Stack>
  );
}
