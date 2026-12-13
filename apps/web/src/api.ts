import {
  ApiErrorResponseSchema,
  DefaultLocationSchema,
  DefaultLocationsListResponseSchema,
  HealthResponseSchema,
  KindleDeviceStatusSchema,
  KindleFrontlightResponseSchema,
  KindleKioskResponseSchema,
  KindlePullStartResponseSchema,
  KindlePullStopResponseSchema,
  KindlePushResponseSchema,
  KindleRestoreResponseSchema,
  KindleSettingsResponseSchema,
  LocationsListResponseSchema,
  ProviderConfigSchema,
  ProviderConfigsListResponseSchema,
  ScheduleEventSchema,
  ScheduleEventsListResponseSchema,
  SynthesizedForecastResponseSchema,
  type CreateDefaultLocationRequest,
  type CreateScheduleEventRequest,
  type DefaultLocation,
  type EventSource,
  type HealthResponse,
  type KindleDeviceStatus,
  type KindleFrontlightRequest,
  type KindleFrontlightResponse,
  type KindleKioskRequest,
  type KindleKioskResponse,
  type KindleOrientation,
  type KindlePullStartRequest,
  type KindlePullStartResponse,
  type KindlePullStopRequest,
  type KindlePullStopResponse,
  type KindlePushRequest,
  type KindlePushResponse,
  type KindleRestoreRequest,
  type KindleRestoreResponse,
  type KindleSettingsResponse,
  type LocationRef,
  type ProviderConfig,
  type ScheduleEvent,
  type SynthesizedForecastResponse,
  type UpdateDefaultLocationRequest,
  type UpdateKindleSettingsRequest,
  type UpdateProviderConfigRequest,
  type UpdateScheduleEventRequest,
} from '@weather/shared';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ScheduleEventsQueryParams {
  startTime?: string;
  endTime?: string;
  source?: EventSource;
}

export interface ForecastQueryParams {
  startTime?: string;
  endTime?: string;
  locationId?: string;
  refresh?: boolean;
}

function buildQueryString(params: Record<string, string | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') {
      continue;
    }
    search.set(key, typeof value === 'boolean' ? String(value) : value);
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  const fallbackMessage = `HTTP ${response.status} ${response.statusText}`.trim();

  try {
    const raw: unknown = await response.json();
    const parsed = ApiErrorResponseSchema.safeParse(raw);
    if (parsed.success) {
      return new ApiClientError(
        response.status,
        parsed.data.error.code,
        parsed.data.error.message,
        parsed.data.error.details,
      );
    }
  } catch {
    // Non-JSON error body; fall back to HTTP status message
  }

  return new ApiClientError(response.status, 'HTTP_ERROR', fallbackMessage);
}

interface ParseSchema<T> {
  parse(input: unknown): T;
}

async function requestJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  schema: ParseSchema<T>,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetchImpl(url, {
    ...init,
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const data: unknown = await response.json();
  return schema.parse(data);
}

async function requestVoid(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<void> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');

  const response = await fetchImpl(url, {
    ...init,
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
}

export async function fetchApiHealth(
  fetchImpl: typeof fetch = fetch,
  endpoint = '/api/health',
): Promise<HealthResponse> {
  return requestJson(fetchImpl, endpoint, HealthResponseSchema);
}

export async function fetchLocations(fetchImpl: typeof fetch = fetch): Promise<LocationRef[]> {
  const result = await requestJson(fetchImpl, '/api/locations', LocationsListResponseSchema);
  return result.items;
}

export async function fetchTownshipsByCounty(
  countyId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LocationRef[]> {
  const result = await requestJson(
    fetchImpl,
    `/api/locations/${encodeURIComponent(countyId)}/townships`,
    LocationsListResponseSchema,
  );
  return result.items;
}

export async function fetchDefaultLocations(
  fetchImpl: typeof fetch = fetch,
): Promise<DefaultLocation[]> {
  const result = await requestJson(
    fetchImpl,
    '/api/default-locations',
    DefaultLocationsListResponseSchema,
  );
  return result.items;
}

export async function createDefaultLocation(
  input: CreateDefaultLocationRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<DefaultLocation> {
  return requestJson(fetchImpl, '/api/default-locations', DefaultLocationSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateDefaultLocation(
  id: string,
  input: UpdateDefaultLocationRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<DefaultLocation> {
  return requestJson(
    fetchImpl,
    `/api/default-locations/${encodeURIComponent(id)}`,
    DefaultLocationSchema,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export async function deleteDefaultLocation(
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await requestVoid(fetchImpl, `/api/default-locations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchScheduleEvents(
  filter: ScheduleEventsQueryParams = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ScheduleEvent[]> {
  const query = buildQueryString({
    startTime: filter.startTime,
    endTime: filter.endTime,
    source: filter.source,
  });
  const result = await requestJson(
    fetchImpl,
    `/api/schedule-events${query}`,
    ScheduleEventsListResponseSchema,
  );
  return result.items;
}

export async function createScheduleEvent(
  input: CreateScheduleEventRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<ScheduleEvent> {
  return requestJson(fetchImpl, '/api/schedule-events', ScheduleEventSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateScheduleEvent(
  id: string,
  input: UpdateScheduleEventRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<ScheduleEvent> {
  return requestJson(
    fetchImpl,
    `/api/schedule-events/${encodeURIComponent(id)}`,
    ScheduleEventSchema,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export async function deleteScheduleEvent(
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await requestVoid(fetchImpl, `/api/schedule-events/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function fetchProviders(fetchImpl: typeof fetch = fetch): Promise<ProviderConfig[]> {
  const result = await requestJson(fetchImpl, '/api/providers', ProviderConfigsListResponseSchema);
  return result.items;
}

export async function updateProviderConfig(
  providerId: string,
  input: UpdateProviderConfigRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderConfig> {
  return requestJson(
    fetchImpl,
    `/api/providers/${encodeURIComponent(providerId)}`,
    ProviderConfigSchema,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
}

export async function fetchForecast(
  params: ForecastQueryParams = {},
  fetchImpl: typeof fetch = fetch,
): Promise<SynthesizedForecastResponse> {
  const query = buildQueryString({
    startTime: params.startTime,
    endTime: params.endTime,
    locationId: params.locationId,
    refresh: params.refresh ? true : undefined,
  });
  return requestJson(fetchImpl, `/api/forecast${query}`, SynthesizedForecastResponseSchema);
}

export async function fetchKindleSettings(
  fetchImpl: typeof fetch = fetch,
): Promise<KindleSettingsResponse> {
  return requestJson(fetchImpl, '/api/kindle/settings', KindleSettingsResponseSchema);
}

export async function updateKindleSettings(
  input: UpdateKindleSettingsRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<KindleSettingsResponse> {
  return requestJson(fetchImpl, '/api/kindle/settings', KindleSettingsResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function fetchKindleStatus(
  host?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KindleDeviceStatus> {
  const query = buildQueryString({ host });
  return requestJson(fetchImpl, `/api/kindle/status${query}`, KindleDeviceStatusSchema);
}

export async function pushKindleDisplay(
  input: KindlePushRequest = {},
  fetchImpl: typeof fetch = fetch,
): Promise<KindlePushResponse> {
  return requestJson(fetchImpl, '/api/kindle/push', KindlePushResponseSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function enterKindleKiosk(
  input: KindleKioskRequest = {},
  fetchImpl: typeof fetch = fetch,
): Promise<KindleKioskResponse> {
  return requestJson(fetchImpl, '/api/kindle/kiosk', KindleKioskResponseSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function restoreKindleNormal(
  input: KindleRestoreRequest = {},
  fetchImpl: typeof fetch = fetch,
): Promise<KindleRestoreResponse> {
  return requestJson(fetchImpl, '/api/kindle/restore', KindleRestoreResponseSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function setKindleFrontlight(
  input: KindleFrontlightRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<KindleFrontlightResponse> {
  return requestJson(fetchImpl, '/api/kindle/light', KindleFrontlightResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function startKindlePullMode(
  input: KindlePullStartRequest = {},
  fetchImpl: typeof fetch = fetch,
): Promise<KindlePullStartResponse> {
  return requestJson(fetchImpl, '/api/kindle/pull/start', KindlePullStartResponseSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function stopKindlePullMode(
  input: KindlePullStopRequest = {},
  fetchImpl: typeof fetch = fetch,
): Promise<KindlePullStopResponse> {
  return requestJson(fetchImpl, '/api/kindle/pull/stop', KindlePullStopResponseSchema, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export interface KindlePreviewUrlOptions {
  orientation?: KindleOrientation;
  hours?: number;
  locationId?: string;
  refresh?: boolean;
  cacheBuster?: number | string;
}

export function buildKindlePreviewUrl(options: KindlePreviewUrlOptions = {}): string {
  const query = buildQueryString({
    preview: true,
    orientation: options.orientation,
    hours: options.hours !== undefined ? String(options.hours) : undefined,
    locationId: options.locationId,
    refresh: options.refresh ? true : undefined,
    t: options.cacheBuster !== undefined ? String(options.cacheBuster) : undefined,
  });
  return `/api/render/kindle.png${query}`;
}
