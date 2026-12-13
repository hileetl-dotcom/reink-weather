import AddLocationAltIcon from '@mui/icons-material/AddLocationAlt';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import VisibilityIcon from '@mui/icons-material/Visibility';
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
  FormControlLabel,
  IconButton,
  Paper,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import type {
  CreateDefaultLocationRequest,
  DefaultLocation,
  LocationRef,
  UpdateDefaultLocationRequest,
} from '@weather/shared';
import { useState, type FormEvent } from 'react';
import { LocationSelector } from '../components/LocationSelector.js';
import { formatTaipeiDateTime } from '../utils/format.js';

export interface DefaultLocationsViewProps {
  counties: readonly LocationRef[];
  townshipsByCounty: Record<string, LocationRef[]>;
  ensureCountyTownships: (countyId: string) => Promise<void>;
  defaultLocations: readonly DefaultLocation[];
  busy: boolean;
  onCreate: (input: CreateDefaultLocationRequest) => Promise<void>;
  onUpdate: (id: string, input: UpdateDefaultLocationRequest) => Promise<void>;
  onReorder: (orderedIds: Array<{ id: string; sortOrder: number }>) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onInspectForecast: (locationId: string) => void;
}

export function DefaultLocationsView({
  counties,
  townshipsByCounty,
  ensureCountyTownships,
  defaultLocations,
  busy,
  onCreate,
  onUpdate,
  onReorder,
  onDelete,
  onInspectForecast,
}: DefaultLocationsViewProps) {
  const [countyId, setCountyId] = useState('tw-taipei');
  const [townshipId, setTownshipId] = useState('');
  const [isPrimary, setIsPrimary] = useState(true);
  const [sortOrderInput, setSortOrderInput] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<DefaultLocation | null>(null);
  const [editOrderTarget, setEditOrderTarget] = useState<DefaultLocation | null>(null);
  const [editOrderValue, setEditOrderValue] = useState('0');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const targetLocationId = townshipId || countyId;
    if (!targetLocationId) {
      return;
    }

    const parsedOrder = sortOrderInput.trim() === '' ? undefined : Number(sortOrderInput);
    const validSortOrder =
      parsedOrder !== undefined && Number.isInteger(parsedOrder) && parsedOrder >= 0
        ? parsedOrder
        : undefined;

    await onCreate({
      locationId: targetLocationId,
      isPrimary,
      ...(validSortOrder !== undefined ? { sortOrder: validSortOrder } : {}),
    });
    setSortOrderInput('');
  };

  const handleMove = async (index: number, direction: -1 | 1) => {
    const swapIndex = index + direction;
    if (swapIndex < 0 || swapIndex >= defaultLocations.length) {
      return;
    }
    const nextOrder = [...defaultLocations];
    const current = nextOrder[index]!;
    nextOrder[index] = nextOrder[swapIndex]!;
    nextOrder[swapIndex] = current;

    const updates = nextOrder
      .map((item, idx) => ({ id: item.id, sortOrder: idx, prevOrder: item.sortOrder }))
      .filter((item) => item.sortOrder !== item.prevOrder)
      .map(({ id, sortOrder }) => ({ id, sortOrder }));

    if (updates.length > 0) {
      await onReorder(updates);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    setDeleteTarget(null);
    await onDelete(id);
  };

  const handleSaveSortOrder = async (event: FormEvent) => {
    event.preventDefault();
    if (!editOrderTarget) return;
    const parsed = Number(editOrderValue);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return;
    }
    const id = editOrderTarget.id;
    setEditOrderTarget(null);
    await onUpdate(id, { sortOrder: parsed });
  };

  return (
    <Stack spacing={3}>
      <Card>
        <CardContent>
          <Typography variant="subtitle1" gutterBottom>
            新增預設關注地區
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            選擇縣市即可建立 36 小時預報地區；進一步選擇「鄉鎮市區」則自動啟用 CWA 逐 3 小時精細預報。
          </Typography>

          <Box component="form" onSubmit={(e) => void handleSubmit(e)}>
            <Stack
              direction={{ xs: 'column', lg: 'row' }}
              spacing={2}
              sx={{ alignItems: { xs: 'stretch', lg: 'center' } }}
            >
              <Box sx={{ flex: 1 }}>
                <LocationSelector
                  counties={counties}
                  townshipsByCounty={townshipsByCounty}
                  ensureCountyTownships={ensureCountyTownships}
                  countyId={countyId}
                  townshipId={townshipId}
                  countyLabel="台灣縣市"
                  townshipLabel="鄉鎮市區（選填）"
                  townshipPlaceholder="全縣市（36h）"
                  fullWidth
                  disabled={busy}
                  onChange={({ countyId: nextCounty, townshipId: nextTownship }) => {
                    setCountyId(nextCounty);
                    setTownshipId(nextTownship);
                  }}
                />
              </Box>

              <TextField
                label="排序值"
                type="number"
                size="small"
                placeholder="自動"
                value={sortOrderInput}
                onChange={(e) => setSortOrderInput(e.target.value)}
                slotProps={{ htmlInput: { min: 0, step: 1 } }}
                sx={{ width: { xs: '100%', lg: 110 } }}
                disabled={busy}
              />

              <FormControlLabel
                control={
                  <Switch
                    checked={isPrimary}
                    onChange={(e) => setIsPrimary(e.target.checked)}
                    disabled={busy}
                  />
                }
                label="設為主要預設"
                sx={{ whiteSpace: 'nowrap' }}
              />

              <Button
                type="submit"
                variant="contained"
                startIcon={<AddLocationAltIcon />}
                disabled={busy || !countyId}
                sx={{ whiteSpace: 'nowrap' }}
              >
                新增地區
              </Button>
            </Stack>
          </Box>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack
            direction="row"
            sx={{ justifyContent: 'space-between', alignItems: 'center', mb: 2 }}
          >
            <Box>
              <Typography variant="subtitle1">已設定預設地區</Typography>
              <Typography variant="body2" color="text.secondary">
                無行程覆蓋時，系統會以標記為「主預設」的地區作為預報回退目標。
              </Typography>
            </Box>
            <Chip label={`共 ${defaultLocations.length} 筆`} size="small" color="primary" variant="outlined" />
          </Stack>

          {defaultLocations.length === 0 ? (
            <Alert severity="info">尚未設定任何預設地區，請由上方表單新增一個常用縣市或鄉鎮市區。</Alert>
          ) : (
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell width={115}>排序</TableCell>
                    <TableCell>地區名稱</TableCell>
                    <TableCell>精細度</TableCell>
                    <TableCell>Location ID</TableCell>
                    <TableCell>更新時間</TableCell>
                    <TableCell align="right">操作</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {defaultLocations.map((item, index) => (
                    <TableRow key={item.id} hover>
                      <TableCell>
                        <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center' }}>
                          <Tooltip title="上移">
                            <span>
                              <IconButton
                                size="small"
                                aria-label={`上移 ${item.location.name}`}
                                disabled={busy || index === 0}
                                onClick={() => void handleMove(index, -1)}
                              >
                                <ArrowUpwardIcon fontSize="inherit" />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title="下移">
                            <span>
                              <IconButton
                                size="small"
                                aria-label={`下移 ${item.location.name}`}
                                disabled={busy || index === defaultLocations.length - 1}
                                onClick={() => void handleMove(index, 1)}
                              >
                                <ArrowDownwardIcon fontSize="inherit" />
                              </IconButton>
                            </span>
                          </Tooltip>
                          <Tooltip title="手動編輯排序值">
                            <Chip
                              label={item.sortOrder}
                              size="small"
                              variant="outlined"
                              icon={<EditIcon sx={{ fontSize: '0.85rem !important' }} />}
                              onClick={() => {
                                setEditOrderTarget(item);
                                setEditOrderValue(String(item.sortOrder));
                              }}
                              disabled={busy}
                            />
                          </Tooltip>
                        </Stack>
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                          <Typography variant="body2" sx={{ fontWeight: 700 }}>
                            {item.location.name}
                          </Typography>
                          {item.isPrimary && (
                            <Chip
                              icon={<StarIcon />}
                              label="主預設"
                              size="small"
                              color="success"
                            />
                          )}
                        </Stack>
                      </TableCell>
                      <TableCell>
                        {item.location.township ? (
                          <Chip label="鄉鎮逐 3 小時" size="small" color="secondary" variant="outlined" />
                        ) : (
                          <Chip label="縣市 36 小時" size="small" variant="outlined" />
                        )}
                      </TableCell>
                      <TableCell>
                        <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>
                          {item.location.id}
                        </Typography>
                      </TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>
                        <Typography variant="caption" color="text.secondary">
                          {formatTaipeiDateTime(item.updatedAt)}
                        </Typography>
                      </TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Stack direction="row" spacing={0.5} sx={{ justifyContent: 'flex-end' }}>
                          <Tooltip title="於綜合預報檢視此地區">
                            <IconButton
                              size="small"
                              color="primary"
                              aria-label={`檢視 ${item.location.name} 預報`}
                              onClick={() => onInspectForecast(item.location.id)}
                            >
                              <VisibilityIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          {!item.isPrimary && (
                            <Tooltip title="設為主預設">
                              <span>
                                <IconButton
                                  size="small"
                                  aria-label={`將 ${item.location.name} 設為主預設`}
                                  disabled={busy}
                                  onClick={() => void onUpdate(item.id, { isPrimary: true })}
                                >
                                  <StarBorderIcon fontSize="small" />
                                </IconButton>
                              </span>
                            </Tooltip>
                          )}
                          <Tooltip title="刪除">
                            <span>
                              <IconButton
                                size="small"
                                color="error"
                                aria-label={`刪除 ${item.location.name}`}
                                disabled={busy}
                                onClick={() => setDeleteTarget(item)}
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

      {/* 編輯排序值 Dialog */}
      <Dialog
        open={editOrderTarget !== null}
        onClose={() => setEditOrderTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <Box component="form" onSubmit={(e) => void handleSaveSortOrder(e)}>
          <DialogTitle>調整排序值</DialogTitle>
          <DialogContent>
            <DialogContentText sx={{ mb: 2 }}>
              設定「{editOrderTarget?.location.name}」的排序權重（數字越小排越前面）。
            </DialogContentText>
            <TextField
              autoFocus
              fullWidth
              type="number"
              label="排序值 (sortOrder)"
              value={editOrderValue}
              onChange={(e) => setEditOrderValue(e.target.value)}
              slotProps={{ htmlInput: { min: 0, step: 1 } }}
              required
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setEditOrderTarget(null)}>取消</Button>
            <Button type="submit" variant="contained" disabled={busy}>
              儲存
            </Button>
          </DialogActions>
        </Box>
      </Dialog>

      {/* 刪除確認 Dialog */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>確認刪除預設地區</DialogTitle>
        <DialogContent>
          <DialogContentText>
            確定要移除預設地區「<strong>{deleteTarget?.location.name}</strong>」嗎？
            {deleteTarget?.isPrimary ? '此地區目前為主要預設地區，刪除後若無其他預設地區將無法自動解析預報。' : ''}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>取消</Button>
          <Button color="error" variant="contained" disabled={busy} onClick={() => void handleConfirmDelete()}>
            確認刪除
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
