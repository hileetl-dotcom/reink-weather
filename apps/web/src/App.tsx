import Alert from '@mui/material/Alert';
import CssBaseline from '@mui/material/CssBaseline';
import Snackbar from '@mui/material/Snackbar';
import { ThemeProvider } from '@mui/material/styles';
import {
  findTaiwanLocationById,
  type CreateDefaultLocationRequest,
  type CreateScheduleEventRequest,
  type DefaultLocation,
  type LocationRef,
  type ProviderConfig,
  type ScheduleEvent,
  type UpdateDefaultLocationRequest,
  type UpdateProviderConfigRequest,
  type UpdateScheduleEventRequest,
} from '@weather/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiClientError,
  createDefaultLocation,
  createScheduleEvent,
  deleteDefaultLocation,
  deleteScheduleEvent,
  fetchApiHealth,
  fetchDefaultLocations,
  fetchForecast,
  fetchLocations,
  fetchProviders,
  fetchScheduleEvents,
  fetchTownshipsByCounty,
  updateDefaultLocation,
  updateProviderConfig,
  updateScheduleEvent,
} from './api.js';
import {
  AdminLayout,
  type HealthState,
  type NavSection,
} from './components/AdminLayout.js';
import { appTheme } from './theme.js';
import {
  dateTimeLocalToTaipeiIso,
  formatErrorMessage,
  splitLocationId,
} from './utils/format.js';
import { DefaultLocationsView } from './views/DefaultLocationsView.js';
import {
  ForecastDashboardView,
  type ForecastQueryFilter,
  type ForecastState,
} from './views/ForecastDashboardView.js';
import { EinkDevicesView } from './views/EinkDevicesView.js';
import { ProvidersView } from './views/ProvidersView.js';
import {
  ScheduleEventsView,
  type EventSourceFilter,
} from './views/ScheduleEventsView.js';

interface ToastState {
  open: boolean;
  severity: 'success' | 'error' | 'info';
  message: string;
}

const EMPTY_FORECAST_MESSAGE =
  '尚未設定預設地區，請先前往「預設地區」新增常用縣市／鄉鎮，或在上方選擇覆寫區域。';

export function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });
  const [counties, setCounties] = useState<LocationRef[]>([]);
  const [townshipsByCounty, setTownshipsByCounty] = useState<Record<string, LocationRef[]>>({});
  const loadedCountiesRef = useRef(new Set<string>());

  const [defaultLocations, setDefaultLocations] = useState<DefaultLocation[]>([]);
  const [scheduleEvents, setScheduleEvents] = useState<ScheduleEvent[]>([]);
  const [eventSourceFilter, setEventSourceFilter] = useState<EventSourceFilter>('all');
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [einkDevicesCount, setEinkDevicesCount] = useState<number | undefined>(undefined);
  const [forecast, setForecast] = useState<ForecastState>({ kind: 'idle' });
  const [forecastFilter, setForecastFilter] = useState<ForecastQueryFilter>({
    countyId: '',
    townshipId: '',
    startLocal: '',
    endLocal: '',
  });
  const forecastFilterRef = useRef(forecastFilter);
  forecastFilterRef.current = forecastFilter;

  const eventSourceFilterRef = useRef(eventSourceFilter);
  eventSourceFilterRef.current = eventSourceFilter;

  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastState>({
    open: false,
    severity: 'info',
    message: '',
  });

  const showToast = useCallback((severity: ToastState['severity'], message: string) => {
    setToast({ open: true, severity, message });
  }, []);

  const ensureCountyTownships = useCallback(async (countyId: string) => {
    if (!countyId || loadedCountiesRef.current.has(countyId)) {
      return;
    }
    loadedCountiesRef.current.add(countyId);
    try {
      const items = await fetchTownshipsByCounty(countyId);
      setTownshipsByCounty((prev) => ({ ...prev, [countyId]: items }));
    } catch {
      loadedCountiesRef.current.delete(countyId);
    }
  }, []);

  const locationNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const loc of counties) {
      map.set(loc.id, loc.name);
    }
    for (const list of Object.values(townshipsByCounty)) {
      for (const township of list) {
        map.set(township.id, township.name);
      }
    }
    return map;
  }, [counties, townshipsByCounty]);

  const resolveDisplayLocationName = useCallback(
    (locationId: string) =>
      locationNameById.get(locationId) ?? findTaiwanLocationById(locationId)?.name ?? locationId,
    [locationNameById],
  );

  const loadForecast = useCallback(
    async (options?: { refresh?: boolean; filter?: ForecastQueryFilter }) => {
      const effectiveFilter = options?.filter ?? forecastFilterRef.current;
      const effectiveLocationId = effectiveFilter.townshipId || effectiveFilter.countyId;
      const startTime = effectiveFilter.startLocal
        ? dateTimeLocalToTaipeiIso(effectiveFilter.startLocal)
        : undefined;
      const endTime = effectiveFilter.endLocal
        ? dateTimeLocalToTaipeiIso(effectiveFilter.endLocal)
        : undefined;

      setForecast({ kind: 'loading' });
      try {
        const data = await fetchForecast({
          locationId: effectiveLocationId || undefined,
          startTime: startTime || undefined,
          endTime: endTime || undefined,
          refresh: options?.refresh,
        });
        setForecast({ kind: 'loaded', data });
        const latestProviders = await fetchProviders();
        setProviders(latestProviders);
      } catch (error) {
        if (error instanceof ApiClientError && error.code === 'NO_DEFAULT_LOCATION') {
          setForecast({ kind: 'empty', message: EMPTY_FORECAST_MESSAGE });
        } else {
          setForecast({ kind: 'error', message: formatErrorMessage(error) });
        }
        try {
          const latestProviders = await fetchProviders();
          setProviders(latestProviders);
        } catch {
          // Ignore secondary refresh error
        }
      }
    },
    [],
  );

  const refreshEvents = useCallback(async (source: EventSourceFilter) => {
    const updated = await fetchScheduleEvents(source === 'all' ? {} : { source });
    setScheduleEvents(updated);
  }, []);

  const loadAll = useCallback(async () => {
    setHealth({ kind: 'loading' });
    setBusy(true);
    try {
      const currentSource = eventSourceFilterRef.current;
      const [healthData, countiesData, defaultsData, eventsData, providersData] =
        await Promise.all([
          fetchApiHealth(),
          fetchLocations(),
          fetchDefaultLocations(),
          fetchScheduleEvents(currentSource === 'all' ? {} : { source: currentSource }),
          fetchProviders(),
        ]);

      setHealth({ kind: 'connected', data: healthData });
      setCounties(countiesData);
      setDefaultLocations(defaultsData);
      setScheduleEvents(eventsData);
      setProviders(providersData);

      const currentFilter = forecastFilterRef.current;
      const hasOverride = Boolean(currentFilter.townshipId || currentFilter.countyId);
      if (defaultsData.length > 0 || hasOverride) {
        await loadForecast({ filter: currentFilter });
      } else {
        setForecast({ kind: 'empty', message: EMPTY_FORECAST_MESSAGE });
      }
    } catch (error) {
      setHealth({ kind: 'error', message: formatErrorMessage(error) });
      showToast('error', `無法連線至後端 API：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }, [loadForecast, showToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateDefaultLocation = async (input: CreateDefaultLocationRequest) => {
    setBusy(true);
    try {
      const created = await createDefaultLocation(input);
      const updated = await fetchDefaultLocations();
      setDefaultLocations(updated);
      await loadForecast();
      showToast('success', `已新增預設地區「${created.location.name}」`);
    } catch (error) {
      showToast('error', `新增預設地區失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateDefaultLocation = async (id: string, input: UpdateDefaultLocationRequest) => {
    setBusy(true);
    try {
      const patched = await updateDefaultLocation(id, input);
      const updated = await fetchDefaultLocations();
      setDefaultLocations(updated);
      await loadForecast();
      showToast('success', `已更新預設地區「${patched.location.name}」`);
    } catch (error) {
      showToast('error', `更新預設地區失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleReorderDefaultLocations = async (
    updates: Array<{ id: string; sortOrder: number }>,
  ) => {
    setBusy(true);
    try {
      await Promise.all(
        updates.map(({ id, sortOrder }) => updateDefaultLocation(id, { sortOrder })),
      );
      const updated = await fetchDefaultLocations();
      setDefaultLocations(updated);
      showToast('success', '已更新預設地區排序');
    } catch (error) {
      showToast('error', `調整排序失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDefaultLocation = async (id: string) => {
    setBusy(true);
    try {
      await deleteDefaultLocation(id);
      const updated = await fetchDefaultLocations();
      setDefaultLocations(updated);
      await loadForecast();
      showToast('success', '已刪除預設地區');
    } catch (error) {
      showToast('error', `刪除預設地區失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleInspectLocationForecast = (locationId: string) => {
    const split = splitLocationId(locationId);
    if (split.countyId) {
      void ensureCountyTownships(split.countyId);
    }
    const nextFilter: ForecastQueryFilter = {
      ...forecastFilterRef.current,
      countyId: split.countyId,
      townshipId: split.townshipId,
    };
    setForecastFilter(nextFilter);
    setActiveSection('dashboard');
    void loadForecast({ filter: nextFilter });
  };

  const handleEventSourceFilterChange = async (next: EventSourceFilter) => {
    setEventSourceFilter(next);
    setBusy(true);
    try {
      await refreshEvents(next);
    } catch (error) {
      showToast('error', `篩選行程失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateScheduleEvent = async (input: CreateScheduleEventRequest) => {
    setBusy(true);
    try {
      const created = await createScheduleEvent(input);
      await refreshEvents(eventSourceFilterRef.current);
      await loadForecast();
      showToast('success', `已新增行程「${created.title}」`);
    } catch (error) {
      showToast('error', `新增行程失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateScheduleEvent = async (id: string, input: UpdateScheduleEventRequest) => {
    setBusy(true);
    try {
      const updated = await updateScheduleEvent(id, input);
      await refreshEvents(eventSourceFilterRef.current);
      await loadForecast();
      showToast('success', `已更新行程「${updated.title}」`);
    } catch (error) {
      showToast('error', `更新行程失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteScheduleEvent = async (id: string) => {
    setBusy(true);
    try {
      await deleteScheduleEvent(id);
      await refreshEvents(eventSourceFilterRef.current);
      await loadForecast();
      showToast('success', '已刪除行程');
    } catch (error) {
      showToast('error', `刪除行程失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateProvider = async (providerId: string, input: UpdateProviderConfigRequest) => {
    setBusy(true);
    try {
      const updatedOne = await updateProviderConfig(providerId, input);
      const updatedList = await fetchProviders();
      setProviders(updatedList);

      const isApiKeyChange = input.apiKey !== undefined;
      const currentFilter = forecastFilterRef.current;
      const hasQueryTarget =
        defaultLocations.length > 0 || Boolean(currentFilter.townshipId || currentFilter.countyId);

      if (hasQueryTarget) {
        await loadForecast({ refresh: isApiKeyChange });
      }

      if (input.apiKey !== undefined) {
        const isCleared = input.apiKey === null || input.apiKey.trim() === '';
        if (isCleared) {
          showToast(
            'success',
            updatedOne.apiKeySource === 'env'
              ? '已清除網頁後台金鑰，改用 .env 環境變數設定'
              : '已清除網頁後台儲存的 CWA 授權碼',
          );
        } else {
          const latestProviders = hasQueryTarget ? await fetchProviders() : updatedList;
          if (hasQueryTarget) {
            setProviders(latestProviders);
          }
          const latestTarget = latestProviders.find((item) => item.providerId === providerId);
          if (latestTarget?.lastError) {
            showToast('error', `已儲存授權碼，但重新抓取失敗：${latestTarget.lastError}`);
          } else {
            showToast(
              'success',
              hasQueryTarget
                ? '已儲存 CWA 授權碼並完成雙來源重新抓取'
                : '已儲存 CWA 授權碼，立即生效',
            );
          }
        }
      } else {
        showToast('success', `已更新氣象來源「${providerId}」設定`);
      }
    } catch (error) {
      showToast('error', `更新氣象來源失敗：${formatErrorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const cwaNeedsApiKey = useMemo(
    () =>
      providers.some(
        (provider) =>
          provider.providerId === 'cwa' &&
          provider.requiresApiKey === true &&
          provider.apiKeyConfigured === false,
      ),
    [providers],
  );

  const counts = useMemo(
    () => ({
      defaultLocations: defaultLocations.length,
      scheduleEvents: scheduleEvents.length,
      enabledProviders: providers.filter((p) => p.enabled).length,
      totalProviders: providers.length,
      einkDevices: einkDevicesCount,
    }),
    [defaultLocations.length, einkDevicesCount, providers, scheduleEvents.length],
  );

  return (
    <ThemeProvider theme={appTheme}>
      <CssBaseline />
      <AdminLayout
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        health={health}
        counts={counts}
        busy={busy}
        onReloadAll={() => void loadAll()}
      >
        {activeSection === 'dashboard' && (
          <ForecastDashboardView
            counties={counties}
            townshipsByCounty={townshipsByCounty}
            ensureCountyTownships={ensureCountyTownships}
            defaultLocations={defaultLocations}
            forecast={forecast}
            filter={forecastFilter}
            onFilterChange={(next, triggerLoad) => {
              setForecastFilter(next);
              if (triggerLoad) {
                void loadForecast({ filter: next });
              }
            }}
            onLoadForecast={loadForecast}
            onNavigateLocations={() => setActiveSection('locations')}
            cwaNeedsApiKey={cwaNeedsApiKey}
            onNavigateProviders={() => setActiveSection('providers')}
          />
        )}

        {activeSection === 'locations' && (
          <DefaultLocationsView
            counties={counties}
            townshipsByCounty={townshipsByCounty}
            ensureCountyTownships={ensureCountyTownships}
            defaultLocations={defaultLocations}
            busy={busy}
            onCreate={handleCreateDefaultLocation}
            onUpdate={handleUpdateDefaultLocation}
            onReorder={handleReorderDefaultLocations}
            onDelete={handleDeleteDefaultLocation}
            onInspectForecast={handleInspectLocationForecast}
          />
        )}

        {activeSection === 'schedule' && (
          <ScheduleEventsView
            counties={counties}
            townshipsByCounty={townshipsByCounty}
            ensureCountyTownships={ensureCountyTownships}
            scheduleEvents={scheduleEvents}
            sourceFilter={eventSourceFilter}
            onSourceFilterChange={handleEventSourceFilterChange}
            resolveDisplayLocationName={resolveDisplayLocationName}
            busy={busy}
            onCreate={handleCreateScheduleEvent}
            onUpdate={handleUpdateScheduleEvent}
            onDelete={handleDeleteScheduleEvent}
          />
        )}

        {activeSection === 'providers' && (
          <ProvidersView
            providers={providers}
            busy={busy}
            onUpdateProvider={handleUpdateProvider}
          />
        )}

        {activeSection === 'eink' && (
          <EinkDevicesView
            onNotify={showToast}
            onDevicesCountChange={setEinkDevicesCount}
          />
        )}
      </AdminLayout>

      <Snackbar
        open={toast.open}
        autoHideDuration={4000}
        onClose={() => setToast((prev) => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert
          severity={toast.severity}
          variant="filled"
          onClose={() => setToast((prev) => ({ ...prev, open: false }))}
          sx={{ width: '100%' }}
        >
          {toast.message}
        </Alert>
      </Snackbar>
    </ThemeProvider>
  );
}
