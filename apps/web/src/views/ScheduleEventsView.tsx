import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import EventIcon from '@mui/icons-material/Event';
import SearchIcon from '@mui/icons-material/Search';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Grid,
  IconButton,
  InputAdornment,
  Paper,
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
  Tooltip,
  Typography,
} from '@mui/material';
import type {
  CreateScheduleEventRequest,
  EventSource,
  LocationRef,
  ScheduleEvent,
  UpdateScheduleEventRequest,
} from '@weather/shared';
import { useMemo, useState, type FormEvent } from 'react';
import { LocationSelector } from '../components/LocationSelector.js';
import {
  EVENT_SOURCE_LABELS,
  createInitialEventTimes,
  dateTimeLocalToTaipeiIso,
  formatShortTaipeiRange,
  formatTaipeiDateTime,
  isoToTaipeiDateTimeLocal,
  splitLocationId,
  toTaipeiDateTimeLocalValue,
} from '../utils/format.js';

export type EventSourceFilter = 'all' | EventSource;

export interface ScheduleEventsViewProps {
  counties: readonly LocationRef[];
  townshipsByCounty: Record<string, LocationRef[]>;
  ensureCountyTownships: (countyId: string) => Promise<void>;
  scheduleEvents: readonly ScheduleEvent[];
  sourceFilter: EventSourceFilter;
  onSourceFilterChange: (next: EventSourceFilter) => Promise<void>;
  resolveDisplayLocationName: (locationId: string) => string;
  busy: boolean;
  onCreate: (input: CreateScheduleEventRequest) => Promise<void>;
  onUpdate: (id: string, input: UpdateScheduleEventRequest) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

interface EventFormState {
  mode: 'create' | 'edit';
  editingId?: string;
  title: string;
  countyId: string;
  townshipId: string;
  rawLocationText: string;
  startLocal: string;
  endLocal: string;
}

function buildCreateFormState(): EventFormState {
  const { start, end } = createInitialEventTimes();
  return {
    mode: 'create',
    title: '',
    countyId: 'tw-taichung',
    townshipId: '',
    rawLocationText: '',
    startLocal: start,
    endLocal: end,
  };
}

function buildEditFormState(ev: ScheduleEvent): EventFormState {
  const split = splitLocationId(ev.locationId);
  return {
    mode: 'edit',
    editingId: ev.id,
    title: ev.title,
    countyId: split.countyId,
    townshipId: split.townshipId,
    rawLocationText: ev.rawLocationText ?? '',
    startLocal: isoToTaipeiDateTimeLocal(ev.startTime),
    endLocal: isoToTaipeiDateTimeLocal(ev.endTime),
  };
}

export function ScheduleEventsView({
  counties,
  townshipsByCounty,
  ensureCountyTownships,
  scheduleEvents,
  sourceFilter,
  onSourceFilterChange,
  resolveDisplayLocationName,
  busy,
  onCreate,
  onUpdate,
  onDelete,
}: ScheduleEventsViewProps) {
  const [keyword, setKeyword] = useState('');
  const [formState, setFormState] = useState<EventFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScheduleEvent | null>(null);

  const filteredEvents = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return scheduleEvents;
    return scheduleEvents.filter((ev) => {
      const locName = ev.locationId ? resolveDisplayLocationName(ev.locationId).toLowerCase() : '';
      return (
        ev.title.toLowerCase().includes(q) ||
        locName.includes(q) ||
        (ev.rawLocationText?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [keyword, resolveDisplayLocationName, scheduleEvents]);

  const openCreateDialog = () => {
    const initial = buildCreateFormState();
    if (initial.countyId) {
      void ensureCountyTownships(initial.countyId);
    }
    setFormError(null);
    setFormState(initial);
  };

  const openEditDialog = (ev: ScheduleEvent) => {
    const initial = buildEditFormState(ev);
    if (initial.countyId) {
      void ensureCountyTownships(initial.countyId);
    }
    setFormError(null);
    setFormState(initial);
  };

  const applyQuickDuration = (hours: number | 'all_day') => {
    if (!formState || !formState.startLocal) return;
    const startIso = dateTimeLocalToTaipeiIso(formState.startLocal);
    const startDate = new Date(startIso);
    if (Number.isNaN(startDate.getTime())) return;

    if (hours === 'all_day') {
      const datePart = formState.startLocal.slice(0, 10);
      setFormState({
        ...formState,
        startLocal: `${datePart}T08:00`,
        endLocal: `${datePart}T21:00`,
      });
      return;
    }

    const endDate = new Date(startDate.getTime() + hours * 60 * 60 * 1000);
    setFormState({
      ...formState,
      endLocal: toTaipeiDateTimeLocalValue(endDate),
    });
  };

  const handleSubmitForm = async (event: FormEvent) => {
    event.preventDefault();
    if (!formState) return;

    const title = formState.title.trim();
    if (!title) {
      setFormError('請輸入行程標題');
      return;
    }

    const startTime = dateTimeLocalToTaipeiIso(formState.startLocal);
    const endTime = dateTimeLocalToTaipeiIso(formState.endLocal);
    if (!startTime || !endTime) {
      setFormError('請選擇行程起訖時間');
      return;
    }
    if (new Date(startTime).getTime() >= new Date(endTime).getTime()) {
      setFormError('結束時間必須晚於開始時間');
      return;
    }

    const targetLocationId = formState.townshipId || formState.countyId;
    const trimmedRaw = formState.rawLocationText.trim();

    if (formState.mode === 'create') {
      await onCreate({
        title,
        startTime,
        endTime,
        ...(targetLocationId ? { locationId: targetLocationId } : {}),
        ...(trimmedRaw ? { rawLocationText: trimmedRaw } : {}),
      });
    } else if (formState.editingId) {
      await onUpdate(formState.editingId, {
        title,
        startTime,
        endTime,
        locationId: targetLocationId || null,
        rawLocationText: trimmedRaw || null,
      });
    }

    setFormState(null);
    setFormError(null);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    setDeleteTarget(null);
    await onDelete(id);
  };

  return (
    <Stack spacing={3}>
      <Card>
        <CardContent>
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={2}
            sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', md: 'center' } }}
          >
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1.5}
              sx={{ flex: 1, alignItems: { xs: 'stretch', sm: 'center' } }}
            >
              <ToggleButtonGroup
                size="small"
                exclusive
                value={sourceFilter}
                onChange={(_, next: EventSourceFilter | null) => {
                  if (next) {
                    void onSourceFilterChange(next);
                  }
                }}
                aria-label="依行程來源篩選"
              >
                <ToggleButton value="all">全部來源</ToggleButton>
                <ToggleButton value="manual">手動建立</ToggleButton>
                <ToggleButton value="google_calendar">Google Calendar</ToggleButton>
              </ToggleButtonGroup>

              <TextField
                size="small"
                placeholder="搜尋標題或地點…"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <SearchIcon fontSize="small" />
                      </InputAdornment>
                    ),
                  },
                }}
                sx={{ minWidth: 220 }}
              />
            </Stack>

            <Button
              variant="contained"
              startIcon={<AddIcon />}
              disabled={busy}
              onClick={openCreateDialog}
            >
              新增行程
            </Button>
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
            <Box>
              <Typography variant="subtitle1">行程清單（優先於預設地區）</Typography>
              <Typography variant="body2" color="text.secondary">
                查詢預報時若時段與行程重疊，將自動優先切換為該行程所對應的縣市或鄉鎮市區。
              </Typography>
            </Box>
            <Chip
              label={`顯示 ${filteredEvents.length} / ${scheduleEvents.length} 筆`}
              size="small"
              color="secondary"
              variant="outlined"
            />
          </Stack>

          {filteredEvents.length === 0 ? (
            <Alert severity="info" icon={<EventIcon fontSize="small" />}>
              {scheduleEvents.length === 0
                ? '目前沒有行程，預報將依主要預設地區顯示。點擊「新增行程」建立個人行程。'
                : '沒有符合目前篩選條件的行程。'}
            </Alert>
          ) : (
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>行程標題</TableCell>
                    <TableCell>時間區間 (+08:00)</TableCell>
                    <TableCell>指定地區 / 地點文字</TableCell>
                    <TableCell>來源</TableCell>
                    <TableCell>最後更新</TableCell>
                    <TableCell align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {filteredEvents.map((ev) => (
                    <TableRow key={ev.id} hover>
                      <TableCell>
                        <Typography variant="body2" sx={{ fontWeight: 700 }}>
                          {ev.title}
                        </Typography>
                      </TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>
                        {formatShortTaipeiRange(ev.startTime, ev.endTime)}
                      </TableCell>
                      <TableCell>
                        <Stack spacing={0.5}>
                          {ev.locationId ? (
                            <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                              <Chip
                                label={resolveDisplayLocationName(ev.locationId)}
                                size="small"
                                color="primary"
                                variant="outlined"
                              />
                            </Stack>
                          ) : (
                            <Typography variant="caption" color="text.secondary">
                              未指定標準地區（由地點文字自動解析）
                            </Typography>
                          )}
                          {ev.rawLocationText && (
                            <Typography variant="caption" color="text.secondary">
                              地點文字：{ev.rawLocationText}
                            </Typography>
                          )}
                        </Stack>
                      </TableCell>
                      <TableCell>
                        <Chip
                          label={EVENT_SOURCE_LABELS[ev.source]}
                          size="small"
                          color={ev.source === 'google_calendar' ? 'info' : 'default'}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>
                        <Typography variant="caption" color="text.secondary">
                          {formatTaipeiDateTime(ev.updatedAt)}
                        </Typography>
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Stack direction="row" spacing={0.5} sx={{ justifyContent: 'flex-end' }}>
                          <Tooltip title="編輯行程">
                            <span>
                              <IconButton
                                size="small"
                                aria-label={`編輯行程 ${ev.title}`}
                                disabled={busy}
                                onClick={() => openEditDialog(ev)}
                              >
                                <EditIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title="刪除行程">
                            <span>
                              <IconButton
                                size="small"
                                color="error"
                                aria-label={`刪除行程 ${ev.title}`}
                                disabled={busy}
                                onClick={() => setDeleteTarget(ev)}
                              >
                                <DeleteIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      {/* 新增 / 編輯行程 Dialog */}
      <Dialog
        open={formState !== null}
        onClose={() => {
          setFormState(null);
          setFormError(null);
        }}
        maxWidth="sm"
        fullWidth
      >
        {formState && (
          <Box component="form" noValidate onSubmit={(e) => void handleSubmitForm(e)}>
            <DialogTitle>
              {formState.mode === 'create' ? '新增日曆行程' : '編輯日曆行程'}
            </DialogTitle>
            <DialogContent dividers>
              <Stack spacing={2.25} sx={{ pt: 0.5 }}>
                {formError && <Alert severity="warning">{formError}</Alert>}

                <TextField
                  label="行程標題"
                  placeholder="例如：北投客戶會議、台中出差"
                  value={formState.title}
                  onChange={(e) => setFormState({ ...formState, title: e.target.value })}
                  required
                  fullWidth
                  autoFocus
                />

                <LocationSelector
                  counties={counties}
                  townshipsByCounty={townshipsByCounty}
                  ensureCountyTownships={ensureCountyTownships}
                  countyId={formState.countyId}
                  townshipId={formState.townshipId}
                  allowEmptyCounty
                  countyLabel="指定縣市（選填）"
                  townshipLabel="指定鄉鎮市區（選填）"
                  countyPlaceholder="不指定（改由地點文字解析）"
                  townshipPlaceholder="全縣市"
                  fullWidth
                  onChange={({ countyId, townshipId }) =>
                    setFormState({ ...formState, countyId, townshipId })
                  }
                />

                <TextField
                  label="自由地點文字（選填）"
                  placeholder="例如：台北市大安區信義路 或 板橋高鐵站"
                  helperText="若未指定上方縣市／鄉鎮，系統會嘗試由此文字自動解析 22 縣市與 368 鄉鎮市區。"
                  value={formState.rawLocationText}
                  onChange={(e) =>
                    setFormState({ ...formState, rawLocationText: e.target.value })
                  }
                  fullWidth
                />

                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      label="開始時間 (+08:00)"
                      type="datetime-local"
                      value={formState.startLocal}
                      onChange={(e) =>
                        setFormState({ ...formState, startLocal: e.target.value })
                      }
                      slotProps={{ inputLabel: { shrink: true } }}
                      required
                      fullWidth
                    />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      label="結束時間 (+08:00)"
                      type="datetime-local"
                      value={formState.endLocal}
                      onChange={(e) => setFormState({ ...formState, endLocal: e.target.value })}
                      slotProps={{ inputLabel: { shrink: true } }}
                      required
                      fullWidth
                    />
                  </Grid>
                </Grid>

                <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography variant="caption" color="text.secondary">
                    快速時長：
                  </Typography>
                  <Chip label="+2 小時" size="small" variant="outlined" onClick={() => applyQuickDuration(2)} />
                  <Chip label="+4 小時" size="small" variant="outlined" onClick={() => applyQuickDuration(4)} />
                  <Chip label="整日 (08:00–21:00)" size="small" variant="outlined" onClick={() => applyQuickDuration('all_day')} />
                </Stack>
              </Stack>
            </DialogContent>
            <DialogActions>
              <Button
                onClick={() => {
                  setFormState(null);
                  setFormError(null);
                }}
              >
                取消
              </Button>
              <Button type="submit" variant="contained" disabled={busy}>
                {formState.mode === 'create' ? '建立行程' : '儲存變更'}
              </Button>
            </DialogActions>
          </Box>
        )}
      </Dialog>

      {/* 刪除確認 Dialog */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>確認刪除行程</DialogTitle>
        <DialogContent>
          <DialogContentText>
            確定要刪除行程「<strong>{deleteTarget?.title}</strong>」嗎？刪除後綜合預報將不再套用此行程地區。
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>取消</Button>
          <Button
            color="error"
            variant="contained"
            disabled={busy}
            onClick={() => void handleConfirmDelete()}
          >
            確認刪除
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
