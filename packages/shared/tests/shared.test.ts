import { describe, expect, it } from 'vitest';
import {
  ApiErrorResponseSchema,
  CWA_COUNTY_DATASET_IDS,
  CreateDefaultLocationRequestSchema,
  CreateEinkDeviceRequestSchema,
  CreateScheduleEventRequestSchema,
  DEFAULT_EINK_DEVICE_PROFILE_ID,
  DEFAULT_EINK_KINDLE_DEVICE_ID,
  DefaultLocationSchema,
  EINK_DEVICE_DRIVERS,
  EINK_DEVICE_PROFILES,
  EinkDeviceCapabilitiesSchema,
  EinkDeviceLightRequestSchema,
  EinkDeviceProfileSchema,
  EinkDeviceProfilesListResponseSchema,
  EinkDeviceStatusSchema,
  UpdateEinkDeviceRequestSchema,
  KindleDeviceStatusSchema,
  KindleFrontlightRequestSchema,
  KindleKioskRequestSchema,
  KindlePullReportRequestSchema,
  KindlePullStartRequestSchema,
  KindlePullStopRequestSchema,
  KindlePushRequestSchema,
  KindleServerUrlSchema,
  KindleSettingsResponseSchema,
  LocationRefSchema,
  NormalizedForecastSlotSchema,
  ProviderConfigSchema,
  ScheduleEventSchema,
  StandaloneDeployRequestSchema,
  StandaloneDeviceStateResponseSchema,
  StandalonePreflightRequestSchema,
  StandaloneRestoreResponseSchema,
  StandaloneSyncScheduleRequestSchema,
  StandaloneSyncScheduleResponseSchema,
  SynthesizedForecastResponseSchema,
  TAIWAN_COUNTIES,
  TAIWAN_LOCATIONS,
  TAIWAN_TOWNSHIPS,
  UpdateDefaultLocationRequestSchema,
  UpdateKindleSettingsRequestSchema,
  UpdateProviderConfigRequestSchema,
  UpdateScheduleEventRequestSchema,
  findCwaCountyDatasets,
  findEinkDeviceProfileById,
  findTaiwanCountyById,
  findTaiwanCountyByName,
  findTaiwanLocationById,
  findTaiwanLocationByName,
  findTaiwanTownshipById,
  findTaiwanTownshipByName,
  findTaiwanTownshipsByCounty,
  getDefaultEinkDeviceProfile,
  getDefaultProfileForDriver,
  getEinkDriverCapabilities,
  normalizeTaiwanCountyName,
  resolveEinkDeviceDimensions,
} from '../src/index.js';

describe('@weather/shared - TAIWAN_COUNTIES', () => {
  it('contains all 22 Taiwan counties and cities with unique IDs and county names', () => {
    expect(TAIWAN_COUNTIES).toHaveLength(22);

    const ids = new Set(TAIWAN_COUNTIES.map((c) => c.id));
    const counties = new Set(TAIWAN_COUNTIES.map((c) => c.county));
    expect(ids.size).toBe(22);
    expect(counties.size).toBe(22);
  });

  it('finds counties by ID and normalized name (台 -> 臺)', () => {
    expect(normalizeTaiwanCountyName(' 台北市 ')).toBe('臺北市');
    expect(findTaiwanCountyById('tw-taipei')?.county).toBe('臺北市');
    expect(findTaiwanCountyByName('台北市')?.id).toBe('tw-taipei');
    expect(findTaiwanCountyByName('臺中市')?.id).toBe('tw-taichung');
    expect(findTaiwanCountyByName('台南市')?.id).toBe('tw-tainan');
    expect(findTaiwanCountyByName('不存在縣市')).toBeUndefined();
  });
});

describe('@weather/shared - TAIWAN_TOWNSHIPS & CWA F-D0047 datasets', () => {
  it('contains all 368 Taiwan townships with unique valid LocationRef entries', () => {
    expect(TAIWAN_TOWNSHIPS).toHaveLength(368);
    expect(TAIWAN_LOCATIONS).toHaveLength(390);

    const allIds = new Set(TAIWAN_LOCATIONS.map((loc) => loc.id));
    expect(allIds.size).toBe(390);

    const countySet = new Set(TAIWAN_COUNTIES.map((c) => c.county));
    for (const township of TAIWAN_TOWNSHIPS) {
      expect(LocationRefSchema.safeParse(township).success).toBe(true);
      expect(township.id).toMatch(/^tw-[a-z0-9-]+$/);
      expect(township.township).toBeTruthy();
      expect(countySet.has(township.county)).toBe(true);
      expect(township.name).toBe(`${township.county}${township.township}`);
    }
  });

  it('maps all 22 counties to unique CWA F-D0047 threeDay and oneWeek dataset IDs', () => {
    expect(CWA_COUNTY_DATASET_IDS).toHaveLength(22);

    const threeDayIds = new Set(CWA_COUNTY_DATASET_IDS.map((d) => d.threeDay));
    const oneWeekIds = new Set(CWA_COUNTY_DATASET_IDS.map((d) => d.oneWeek));
    expect(threeDayIds.size).toBe(22);
    expect(oneWeekIds.size).toBe(22);

    for (const county of TAIWAN_COUNTIES) {
      const ds = findCwaCountyDatasets(county.id);
      expect(ds).toBeDefined();
      expect(ds?.county).toBe(county.county);
      expect(ds?.threeDay).toMatch(/^F-D0047-0\d{2}$/);
      expect(ds?.oneWeek).toMatch(/^F-D0047-0\d{2}$/);
      const threeDayNum = Number(ds!.threeDay.slice(-3));
      const oneWeekNum = Number(ds!.oneWeek.slice(-3));
      expect(threeDayNum % 4).toBe(1);
      expect(oneWeekNum).toBe(threeDayNum + 2);
    }

    expect(findCwaCountyDatasets('台北市')).toEqual({
      countyId: 'tw-taipei',
      county: '臺北市',
      threeDay: 'F-D0047-061',
      oneWeek: 'F-D0047-063',
    });
    expect(findCwaCountyDatasets('新北市')).toEqual({
      countyId: 'tw-new-taipei',
      county: '新北市',
      threeDay: 'F-D0047-069',
      oneWeek: 'F-D0047-071',
    });
    expect(findCwaCountyDatasets('不存在')).toBeUndefined();
  });

  it('finds townships by county, ID, and normalized name with ambiguity handling', () => {
    const taipeiTownships = findTaiwanTownshipsByCounty('tw-taipei');
    expect(taipeiTownships).toHaveLength(12);
    expect(findTaiwanTownshipsByCounty('台北市')).toHaveLength(12);
    expect(findTaiwanTownshipsByCounty('不存在')).toEqual([]);

    expect(findTaiwanTownshipById('tw-taipei-daan')?.name).toBe('臺北市大安區');
    expect(findTaiwanTownshipById('tw-taipei-beitou')?.township).toBe('北投區');
    expect(findTaiwanTownshipById('tw-taipei')).toBeUndefined();

    expect(findTaiwanLocationById('tw-taipei')?.name).toBe('臺北市');
    expect(findTaiwanLocationById('tw-taipei-daan')?.name).toBe('臺北市大安區');
    expect(findTaiwanLocationById('unknown')).toBeUndefined();

    // Two-arg lookup (county + township)
    expect(findTaiwanTownshipByName('台北市', '大安區')?.id).toBe('tw-taipei-daan');
    expect(findTaiwanTownshipByName('台中市', '大安區')?.id).toBe('tw-taichung-daan');
    expect(findTaiwanTownshipByName('tw-pingtung', '霧台鄉')?.id).toBe('tw-pingtung-wutai');

    // One-arg full name & unambiguous short township name
    expect(findTaiwanTownshipByName('台北市大安區')?.id).toBe('tw-taipei-daan');
    expect(findTaiwanTownshipByName('臺北市 北投區')?.id).toBe('tw-taipei-beitou');
    expect(findTaiwanTownshipByName('板橋區')?.id).toBe('tw-new-taipei-banqiao');

    // Ambiguous township names (exist in multiple counties) require county context
    expect(findTaiwanTownshipByName('大安區')).toBeUndefined();
    expect(findTaiwanTownshipByName('東區')).toBeUndefined();

    // Unified location name lookup
    expect(findTaiwanLocationByName('台北市')?.id).toBe('tw-taipei');
    expect(findTaiwanLocationByName('台北市大安區')?.id).toBe('tw-taipei-daan');
    expect(findTaiwanLocationByName('台北市', '北投區')?.id).toBe('tw-taipei-beitou');
  });
});

describe('@weather/shared - Zod schemas', () => {
  it('validates NormalizedForecastSlot', () => {
    const parsed = NormalizedForecastSlotSchema.parse({
      provider: 'cwa',
      locationId: 'tw-taipei',
      startTime: '2026-12-11T12:00:00+08:00',
      endTime: '2026-12-11T18:00:00+08:00',
      temperature: { minC: 18, maxC: 24 },
      precipitation: { probability: 70 },
      weatherCode: 'rain',
      weatherText: '多雲短暫陣雨',
      fetchedAt: '2026-12-11T10:00:00+08:00',
    });

    expect(parsed.weatherCode).toBe('rain');
    expect(parsed.precipitation.probability).toBe(70);
  });

  it('rejects out-of-range precipitation probability', () => {
    const result = NormalizedForecastSlotSchema.safeParse({
      provider: 'cwa',
      locationId: 'tw-taipei',
      startTime: '2026-12-11T12:00:00+08:00',
      endTime: '2026-12-11T18:00:00+08:00',
      temperature: { minC: 18, maxC: 24 },
      precipitation: { probability: 120 },
      weatherCode: 'rain',
      weatherText: '大雨',
      fetchedAt: '2026-12-11T10:00:00+08:00',
    });

    expect(result.success).toBe(false);
  });

  it('validates ScheduleEvent and ProviderConfig', () => {
    const event = ScheduleEventSchema.parse({
      id: 'evt-1',
      title: '台中出差',
      startTime: '2026-12-12T09:00:00+08:00',
      endTime: '2026-12-12T18:00:00+08:00',
      locationId: 'tw-taichung',
      source: 'manual',
      updatedAt: '2026-12-11T10:00:00+08:00',
    });
    expect(event.source).toBe('manual');

    const config = ProviderConfigSchema.parse({
      providerId: 'cwa',
      enabled: true,
      fetchIntervalMinutes: 30,
      weight: 1.0,
    });
    expect(config.enabled).toBe(true);

    const defaultLocation = DefaultLocationSchema.parse({
      id: 'dl-1',
      location: findTaiwanCountyById('tw-taipei'),
      sortOrder: 0,
      isPrimary: true,
      createdAt: '2026-12-11T10:00:00+08:00',
      updatedAt: '2026-12-11T10:00:00+08:00',
    });
    expect(defaultLocation.isPrimary).toBe(true);
    expect(defaultLocation.location.id).toBe('tw-taipei');
  });

  it('validates SynthesizedForecastResponse', () => {
    const taipei = findTaiwanCountyById('tw-taipei');
    expect(taipei).toBeDefined();

    const response = SynthesizedForecastResponseSchema.parse({
      generatedAt: '2026-12-11T10:00:00+08:00',
      dateRange: {
        start: '2026-12-11T12:00:00+08:00',
        end: '2026-12-12T12:00:00+08:00',
      },
      resolvedBy: 'default',
      summary: {
        headline: '臺北市｜18–24°C｜降雨機率 70%，建議攜帶雨具',
        locationLabel: '臺北市',
        tempMinC: 18,
        tempMaxC: 24,
        apparentTempMinC: 17,
        apparentTempMaxC: 23,
        maxRainProbability: 70,
        primaryCondition: 'rain',
        umbrellaRecommended: true,
        advisories: ['建議攜帶雨具'],
      },
      segments: [
        {
          location: taipei,
          sourceType: 'default',
          startTime: '2026-12-11T12:00:00+08:00',
          endTime: '2026-12-11T18:00:00+08:00',
          sources: ['cwa'],
          temperature: { minC: 18, maxC: 24, apparentC: 20.5 },
          precipitation: { probability: 70 },
          condition: 'rain',
          weatherText: '多雲短暫陣雨',
          confidence: 'high',
        },
      ],
    });

    expect(response.summary.umbrellaRecommended).toBe(true);
    expect(response.summary.apparentTempMinC).toBe(17);
    expect(response.summary.apparentTempMaxC).toBe(23);
    expect(response.segments[0]?.temperature.apparentC).toBe(20.5);
  });

  it('validates SynthesizedForecastResponse with multi-source sourceDetails and summary uncertainty fields', () => {
    const taipei = findTaiwanCountyById('tw-taipei')!;

    const response = SynthesizedForecastResponseSchema.parse({
      generatedAt: '2026-12-13T12:00:00+08:00',
      dateRange: {
        start: '2026-12-13T12:00:00+08:00',
        end: '2026-12-13T15:00:00+08:00',
      },
      resolvedBy: 'default',
      summary: {
        headline: '臺北市｜18–22°C｜降雨機率 20%（來源分歧），建議備用雨具',
        locationLabel: '臺北市',
        tempMinC: 18,
        tempMaxC: 22,
        maxRainProbability: 20,
        primaryCondition: 'cloudy',
        umbrellaRecommended: true,
        advisories: ['氣象來源對降雨看法分歧（CWA 20% / Open-Meteo 65%），天氣變數較大，建議備用雨具'],
        confidence: 'low',
        hasDivergence: true,
      },
      segments: [
        {
          location: taipei,
          sourceType: 'default',
          startTime: '2026-12-13T12:00:00+08:00',
          endTime: '2026-12-13T15:00:00+08:00',
          sources: ['cwa', 'open-meteo'],
          sourceDetails: [
            {
              provider: 'cwa',
              temperature: { minC: 18, maxC: 22, apparentC: 19 },
              precipitation: { probability: 20 },
              condition: 'cloudy',
              weatherText: '多雲',
            },
            {
              provider: 'open-meteo',
              temperature: { minC: 17.5, maxC: 21, apparentC: 18.2 },
              precipitation: { probability: 65, amountMm: 1.4 },
              condition: 'rain',
              weatherText: '短暫陣雨',
            },
          ],
          temperature: { minC: 18, maxC: 22, apparentC: 19, spreadMinMaxC: [17.5, 22] },
          precipitation: { probability: 20, probabilitySpread: [20, 65] },
          condition: 'cloudy',
          weatherText: '多雲',
          confidence: 'low',
        },
      ],
    });

    expect(response.summary.confidence).toBe('low');
    expect(response.summary.hasDivergence).toBe(true);
    expect(response.segments[0]?.sourceDetails).toHaveLength(2);
    expect(response.segments[0]?.sourceDetails?.[1]?.precipitation.amountMm).toBe(1.4);

    // Also validate NormalizedForecastSlot with probabilityAvailable: false (e.g., jma_seamless)
    const noPopSlot = NormalizedForecastSlotSchema.parse({
      provider: 'open-meteo',
      locationId: 'tw-taipei',
      startTime: '2026-12-13T12:00:00+08:00',
      endTime: '2026-12-13T15:00:00+08:00',
      temperature: { minC: 18, maxC: 20 },
      precipitation: { probability: 0, amountMm: 0, probabilityAvailable: false },
      weatherCode: 'cloudy',
      weatherText: '陰天',
      fetchedAt: '2026-12-13T11:50:00+08:00',
    });
    expect(noPopSlot.precipitation.probabilityAvailable).toBe(false);
  });

  it('validates REST API request and error schemas', () => {
    expect(
      CreateDefaultLocationRequestSchema.parse({ locationId: 'tw-taipei', isPrimary: true })
        .locationId,
    ).toBe('tw-taipei');
    expect(CreateDefaultLocationRequestSchema.safeParse({}).success).toBe(false);

    expect(UpdateDefaultLocationRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateDefaultLocationRequestSchema.parse({ isPrimary: true }).isPrimary).toBe(true);

    expect(
      CreateScheduleEventRequestSchema.parse({
        title: '台中會議',
        startTime: '2026-12-12T09:00:00+08:00',
        endTime: '2026-12-12T12:00:00+08:00',
        rawLocationText: '台中高鐵站',
      }).title,
    ).toBe('台中會議');

    expect(UpdateScheduleEventRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateScheduleEventRequestSchema.parse({ locationId: null }).locationId).toBeNull();

    expect(UpdateProviderConfigRequestSchema.safeParse({}).success).toBe(false);
    expect(
      UpdateProviderConfigRequestSchema.parse({ enabled: false, fetchIntervalMinutes: 60 }).enabled,
    ).toBe(false);

    const err = ApiErrorResponseSchema.parse({
      error: { code: 'NOT_FOUND', message: 'Resource not found' },
    });
    expect(err.error.code).toBe('NOT_FOUND');
  });

  it('validates Kindle settings, device status, and control request schemas', () => {
    const settings = KindleSettingsResponseSchema.parse({
      host: 'kindle-usb',
      orientation: 'landscape-left',
      frontlight: 6,
      hours: 24,
      autoPushEnabled: true,
      autoPushIntervalMinutes: 15,
      preventSleepOnPush: true,
      updatedAt: '2026-12-12T20:00:00+08:00',
      allowedHosts: ['kindle-usb', 'kindle'],
      controlEnabled: true,
    });
    expect(settings.orientation).toBe('landscape-left');

    expect(UpdateKindleSettingsRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateKindleSettingsRequestSchema.safeParse({ orientation: 'portrait' }).success).toBe(
      true,
    );
    expect(UpdateKindleSettingsRequestSchema.safeParse({ frontlight: 25 }).success).toBe(false);
    expect(UpdateKindleSettingsRequestSchema.safeParse({ hours: 0 }).success).toBe(false);

    const status = KindleDeviceStatusSchema.parse({
      host: 'kindle-usb',
      connected: true,
      checkedAt: '2026-12-12T20:00:00+08:00',
      firmwareVersion: 'Kindle 5.19.2',
      powerdState: 'active',
      batteryLevel: 88,
      isCharging: true,
      preventScreenSaver: true,
      disableScreenOff: true,
      frontlight: 0,
      lab126GuiRunning: false,
      mode: 'kiosk',
    });
    expect(status.mode).toBe('kiosk');

    expect(KindlePushRequestSchema.parse({}).host).toBeUndefined();
    expect(KindleKioskRequestSchema.parse({ light: 0, pushAfter: true }).pushAfter).toBe(true);
    expect(KindleFrontlightRequestSchema.safeParse({ light: 12 }).success).toBe(true);
    expect(KindleFrontlightRequestSchema.safeParse({ light: -1 }).success).toBe(false);

    // Wireless Pull schemas & URL safety
    expect(KindleServerUrlSchema.safeParse('http://192.168.50.10:3000').success).toBe(true);
    expect(KindleServerUrlSchema.safeParse('https://weather.local:8443').success).toBe(true);
    expect(KindleServerUrlSchema.safeParse('http://192.168.50.10:3000;whoami').success).toBe(false);
    expect(KindleServerUrlSchema.safeParse('ftp://192.168.50.10').success).toBe(false);
    expect(KindleServerUrlSchema.safeParse('not-a-url').success).toBe(false);

    const pullStart = KindlePullStartRequestSchema.parse({
      serverUrls: ['http://192.168.50.10:3000'],
      intervalSeconds: 30,
      maxCycles: 3,
    });
    expect(pullStart.maxCycles).toBe(3);
    expect(KindlePullStartRequestSchema.safeParse({ intervalSeconds: 5 }).success).toBe(false);

    expect(KindlePullStopRequestSchema.parse({ immediateSsh: false }).immediateSsh).toBe(false);
    expect(
      KindlePullReportRequestSchema.parse({
        event: 'stopped',
        batteryLevel: 95,
        reason: 'server_stop',
      }).event,
    ).toBe('stopped');
  });

  it('defines valid e-ink device profiles including Kindle PW5 and Kobo Clara 2E', () => {
    expect(DEFAULT_EINK_DEVICE_PROFILE_ID).toBe('kindle-pw5');
    expect(getDefaultEinkDeviceProfile().id).toBe('kindle-pw5');

    const ids = new Set<string>();
    for (const profile of EINK_DEVICE_PROFILES) {
      const parsed = EinkDeviceProfileSchema.parse(profile);
      expect(parsed.portraitWidth).toBeLessThanOrEqual(parsed.portraitHeight);
      ids.add(parsed.id);
    }
    expect(ids.size).toBe(EINK_DEVICE_PROFILES.length);

    const clara = findEinkDeviceProfileById(' KOBO-CLARA-2E ');
    expect(clara).toMatchObject({
      id: 'kobo-clara-2e',
      brand: 'kobo',
      portraitWidth: 1072,
      portraitHeight: 1448,
      ppi: 300,
    });
    expect(findEinkDeviceProfileById('nonexistent-device')).toBeUndefined();

    const listResponse = EinkDeviceProfilesListResponseSchema.parse({
      defaultProfileId: DEFAULT_EINK_DEVICE_PROFILE_ID,
      items: [...EINK_DEVICE_PROFILES],
    });
    expect(listResponse.items.length).toBeGreaterThanOrEqual(5);
  });

  it('validates multi-brand e-ink device schemas, capabilities, and dimension resolvers (ADR-011)', () => {
    expect(DEFAULT_EINK_KINDLE_DEVICE_ID).toBe('kindle-default');
    expect(EINK_DEVICE_DRIVERS).toEqual(['kindle', 'kobo', 'generic-pull']);

    const kindleCaps = EinkDeviceCapabilitiesSchema.parse(getEinkDriverCapabilities('kindle'));
    expect(kindleCaps).toMatchObject({
      canSshControl: true,
      canPush: true,
      canPullDeploy: true,
      canHotRestore: false,
      frontlightMax: 24,
      canWarmth: false,
      canStandaloneDeploy: true,
      canStandaloneAutostart: false,
    });

    const koboCaps = EinkDeviceCapabilitiesSchema.parse(getEinkDriverCapabilities('kobo'));
    expect(koboCaps).toMatchObject({
      canSshControl: true,
      canPush: true,
      canPullDeploy: true,
      canHotRestore: true,
      frontlightMax: 100,
      canWarmth: true,
      warmthMin: 0,
      warmthMax: 10,
      canStandaloneDeploy: true,
      canStandaloneAutostart: true,
    });

    const genericCaps = EinkDeviceCapabilitiesSchema.parse(
      getEinkDriverCapabilities('generic-pull'),
    );
    expect(genericCaps).toMatchObject({
      canSshControl: false,
      canPush: false,
      canPullDeploy: false,
      canKiosk: false,
      canFrontlight: false,
      canStandaloneDeploy: false,
      canStandaloneAutostart: false,
    });

    expect(getDefaultProfileForDriver('kindle')).toBe('kindle-pw5');
    expect(getDefaultProfileForDriver('kobo')).toBe('kobo-clara-2e');
    expect(getDefaultProfileForDriver('generic-pull')).toBe('eink-6in-300');

    expect(resolveEinkDeviceDimensions({ deviceProfileId: 'kobo-clara-2e' })).toMatchObject({
      portraitWidth: 1072,
      portraitHeight: 1448,
      label: 'Kobo Clara 2E',
    });
    expect(
      resolveEinkDeviceDimensions({
        deviceProfileId: 'custom',
        customWidth: 800,
        customHeight: 1200,
      }),
    ).toEqual({
      portraitWidth: 800,
      portraitHeight: 1200,
      label: '自訂 (800×1200)',
    });

    expect(
      CreateEinkDeviceRequestSchema.safeParse({
        name: 'Custom Bad',
        driver: 'generic-pull',
        deviceProfileId: 'custom',
      }).success,
    ).toBe(false);

    expect(
      CreateEinkDeviceRequestSchema.parse({
        name: 'Kobo Clara 2E',
        driver: 'kobo',
        sshHost: 'kobo',
        frontlight: 35,
        warmth: 7,
      }).warmth,
    ).toBe(7);

    expect(UpdateEinkDeviceRequestSchema.safeParse({}).success).toBe(false);
    expect(EinkDeviceLightRequestSchema.safeParse({}).success).toBe(false);
    expect(EinkDeviceLightRequestSchema.safeParse({ light: 50, warmth: 8 }).success).toBe(true);

    const koboStatus = EinkDeviceStatusSchema.parse({
      deviceId: 'kobo-clara',
      driver: 'kobo',
      host: 'kobo',
      connected: true,
      checkedAt: '2026-12-14T19:00:00+08:00',
      firmwareVersion: 'Kobo 4.38.23852',
      batteryLevel: 88,
      isCharging: false,
      frontlight: 20,
      frontlightMax: 100,
      warmth: 9,
      warmthMax: 10,
      nativeUiRunning: true,
      nativeUiLabel: 'nickel / sickel',
      fbinkAvailable: true,
      ntxIoAvailable: true,
      wifiModule: 'moal',
      mode: 'normal',
    });
    expect(koboStatus.warmth).toBe(9);

    const defaultPreflight = StandalonePreflightRequestSchema.parse({});
    expect(defaultPreflight.mode).toBe('production');

    const defaultDeploy = StandaloneDeployRequestSchema.parse({});
    expect(defaultDeploy.mode).toBe('production');
    expect(defaultDeploy.installAutostart).toBe(false);
    expect(defaultDeploy.syncScheduleOnDeploy).toBe(true);
    expect(defaultDeploy.scheduleHorizonDays).toBe(14);

    // ADR-013 Schedule Sync schemas
    const defaultSyncReq = StandaloneSyncScheduleRequestSchema.parse({});
    expect(defaultSyncReq).toMatchObject({
      horizonDays: 14,
      maxEvents: 60,
      triggerReload: true,
    });
    expect(StandaloneSyncScheduleRequestSchema.safeParse({ horizonDays: 31 }).success).toBe(false);
    expect(StandaloneSyncScheduleRequestSchema.safeParse({ maxEvents: 61 }).success).toBe(false);

    const syncRes = StandaloneSyncScheduleResponseSchema.parse({
      ok: true,
      deviceId: 'kobo-clara',
      driver: 'kobo',
      platform: 'kobo',
      host: 'kobo',
      remoteScheduleFile: '/mnt/onboard/.adds/reink-weather/schedule.json',
      syncedAt: '2026-12-15T09:55:00+08:00',
      horizonDays: 14,
      overrideLocation: {
        id: 'tw-taipei-daan',
        name: '臺北市大安區',
        county: '臺北市',
        township: '大安區',
        countryCode: 'TW',
        lat: 25.0264,
        lon: 121.5435,
        cwaDataset3Day: 'F-D0047-061',
      },
      syncedEventCount: 1,
      syncedEvents: [
        {
          id: 'evt-1',
          title: '新竹會議',
          startTime: '2026-12-15T13:00:00+08:00',
          endTime: '2026-12-15T18:00:00+08:00',
          locationName: '新竹市東區',
        },
      ],
      skippedEvents: [],
      daemonRunning: true,
      sighupSent: true,
      message: '已同步',
    });
    expect(syncRes.sighupSent).toBe(true);

    const stateWithSched = StandaloneDeviceStateResponseSchema.parse({
      ok: true,
      deviceId: 'kobo-clara',
      driver: 'kobo',
      host: 'kobo',
      installed: true,
      binaryPath: '/usr/local/reink-weather/bin/reink-standalone',
      running: true,
      autostartInstalled: false,
      hasConfig: true,
      hasCwaApiKey: false,
      cwaKeyConfiguredOnServer: false,
      scheduleSynced: true,
      scheduleSyncedAt: '2026-12-15T09:55:00+08:00',
      scheduleOverrideLocationName: '臺北市大安區',
      scheduleEventCount: 2,
      scheduleUpcomingEventCount: 1,
      checkedAt: '2026-12-15T10:00:00+08:00',
    });
    expect(stateWithSched.scheduleSynced).toBe(true);
    expect(stateWithSched.scheduleUpcomingEventCount).toBe(1);

    const restoreRes = StandaloneRestoreResponseSchema.parse({
      ok: true,
      deviceId: 'kobo-clara',
      driver: 'kobo',
      host: 'kobo',
      autostartRemoved: true,
      apiKeyWiped: true,
      scheduleRemoved: true,
      configDeleted: false,
      hotRestored: true,
      message: 'ok',
      restoredAt: '2026-12-15T10:05:00+08:00',
    });
    expect(restoreRes.scheduleRemoved).toBe(true);
  });
});
