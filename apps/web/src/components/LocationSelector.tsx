import Autocomplete from '@mui/material/Autocomplete';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import type { LocationRef } from '@weather/shared';
import { useEffect, useMemo } from 'react';

export interface LocationSelectorProps {
  counties: readonly LocationRef[];
  townshipsByCounty: Record<string, LocationRef[]>;
  ensureCountyTownships: (countyId: string) => Promise<void>;
  countyId: string;
  townshipId: string;
  onChange: (next: { countyId: string; townshipId: string }) => void;
  countyLabel?: string;
  townshipLabel?: string;
  countyPlaceholder?: string;
  townshipPlaceholder?: string;
  allowEmptyCounty?: boolean;
  disabled?: boolean;
  size?: 'small' | 'medium';
  direction?: 'row' | 'column';
  fullWidth?: boolean;
}

export function LocationSelector({
  counties,
  townshipsByCounty,
  ensureCountyTownships,
  countyId,
  townshipId,
  onChange,
  countyLabel = '縣市',
  townshipLabel = '鄉鎮市區（選填）',
  countyPlaceholder = '搜尋或選擇縣市',
  townshipPlaceholder = '全縣市（36h）',
  allowEmptyCounty = false,
  disabled = false,
  size = 'small',
  direction = 'row',
  fullWidth = false,
}: LocationSelectorProps) {
  useEffect(() => {
    if (countyId) {
      void ensureCountyTownships(countyId);
    }
  }, [countyId, ensureCountyTownships]);

  const selectedCounty = useMemo(
    () => counties.find((item) => item.id === countyId) ?? null,
    [counties, countyId],
  );

  const townships = useMemo(
    () => (countyId ? (townshipsByCounty[countyId] ?? []) : []),
    [countyId, townshipsByCounty],
  );

  const selectedTownship = useMemo(
    () => townships.find((item) => item.id === townshipId) ?? null,
    [townships, townshipId],
  );

  const isLoadingTownships = Boolean(countyId) && !(countyId in townshipsByCounty);

  return (
    <Stack
      direction={{ xs: 'column', sm: direction }}
      spacing={1.5}
      sx={{ width: fullWidth ? '100%' : 'auto' }}
    >
      <Autocomplete<LocationRef, false, boolean, false>
        options={counties}
        value={selectedCounty}
        disableClearable={!allowEmptyCounty}
        disabled={disabled || counties.length === 0}
        size={size}
        getOptionLabel={(option) => option.name}
        isOptionEqualToValue={(option, value) => option.id === value.id}
        onChange={(_, nextCounty) => {
          const nextCountyId = nextCounty?.id ?? '';
          onChange({ countyId: nextCountyId, townshipId: '' });
        }}
        noOptionsText="找不到符合的縣市"
        sx={{ minWidth: fullWidth ? undefined : 185, flex: fullWidth ? 1 : undefined }}
        renderInput={(params) => (
          <TextField
            {...params}
            label={countyLabel}
            placeholder={countyPlaceholder}
          />
        )}
      />

      <Autocomplete<LocationRef, false, false, false>
        options={townships}
        value={selectedTownship}
        loading={isLoadingTownships}
        loadingText="載入鄉鎮市區中…"
        disabled={disabled || !countyId || (townships.length === 0 && !isLoadingTownships)}
        size={size}
        getOptionLabel={(option) => option.township ?? option.name}
        isOptionEqualToValue={(option, value) => option.id === value.id}
        onChange={(_, nextTownship) => {
          onChange({ countyId, townshipId: nextTownship?.id ?? '' });
        }}
        noOptionsText="找不到符合的鄉鎮市區"
        sx={{ minWidth: fullWidth ? undefined : 195, flex: fullWidth ? 1 : undefined }}
        renderInput={(params) => (
          <TextField
            {...params}
            label={townshipLabel}
            placeholder={countyId ? townshipPlaceholder : '請先選擇縣市'}
          />
        )}
      />
    </Stack>
  );
}
