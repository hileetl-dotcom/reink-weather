import type {
  EinkDeviceCapabilities,
  EinkDeviceDriverType,
  EinkDeviceEffectiveDimensions,
  EinkDeviceProfile,
  EinkDeviceProfileId,
  EinkDeviceProfileRef,
} from './schemas.js';

export const DEFAULT_EINK_DEVICE_PROFILE_ID: EinkDeviceProfileId = 'kindle-pw5';
export const DEFAULT_EINK_KINDLE_DEVICE_ID = 'kindle-default';

/**
 * 內建電子紙裝置解析度規格清單。
 * - 所有裝置均以「直式原生 framebuffer 寬 × 高」定義（portraitWidth × portraitHeight）。
 * - 渲染器於橫式預覽時會自動交換為 portraitHeight × portraitWidth，於裝置推圖時旋轉回直式原生尺寸。
 */
export const EINK_DEVICE_PROFILES: readonly EinkDeviceProfile[] = [
  {
    id: 'kindle-pw5',
    label: 'Kindle Paperwhite 5',
    brand: 'kindle',
    portraitWidth: 1236,
    portraitHeight: 1648,
    ppi: 300,
    screenInches: 6.8,
    description: 'Kindle Paperwhite 11th Gen (6.8", 1236×1648, 300 PPI)',
  },
  {
    id: 'kobo-clara-2e',
    label: 'Kobo Clara 2E',
    brand: 'kobo',
    portraitWidth: 1072,
    portraitHeight: 1448,
    ppi: 300,
    screenInches: 6.0,
    description: 'Kobo Clara 2E / Clara BW / Clara HD (6", 1072×1448, 300 PPI)',
  },
  {
    id: 'kobo-libra-2',
    label: 'Kobo Libra 2',
    brand: 'kobo',
    portraitWidth: 1264,
    portraitHeight: 1680,
    ppi: 300,
    screenInches: 7.0,
    description: 'Kobo Libra 2 / Libra Colour / Kindle Oasis (7", 1264×1680, 300 PPI)',
  },
  {
    id: 'eink-6in-300',
    label: '6" E-Ink (300 PPI)',
    brand: 'generic',
    portraitWidth: 1072,
    portraitHeight: 1448,
    ppi: 300,
    screenInches: 6.0,
    description: '通用 6 吋 300 PPI 電子紙（Kindle PW3/4/Basic、Kobo Clara 系列）',
  },
  {
    id: 'eink-8in-300',
    label: '8" E-Ink (300 PPI)',
    brand: 'generic',
    portraitWidth: 1440,
    portraitHeight: 1920,
    ppi: 300,
    screenInches: 8.0,
    description: '通用 8 吋 300 PPI 電子紙（Kobo Sage / Forma 等）',
  },
] as const;

const PROFILE_BY_ID = new Map<string, EinkDeviceProfile>(
  EINK_DEVICE_PROFILES.map((profile) => [profile.id, profile]),
);

/** 依裝置 Profile ID 查詢內建規格（忽略大小寫與前後空白） */
export function findEinkDeviceProfileById(id: string): EinkDeviceProfile | undefined {
  return PROFILE_BY_ID.get(id.trim().toLowerCase());
}

/** 取得系統預設電子紙裝置規格（Kindle Paperwhite 5） */
export function getDefaultEinkDeviceProfile(): EinkDeviceProfile {
  return EINK_DEVICE_PROFILES[0]!;
}

/** 依裝置驅動類型回傳預設解析度規格 ID */
export function getDefaultProfileForDriver(driver: EinkDeviceDriverType): EinkDeviceProfileId {
  switch (driver) {
    case 'kindle':
      return 'kindle-pw5';
    case 'kobo':
      return 'kobo-clara-2e';
    case 'generic-pull':
      return 'eink-6in-300';
  }
}

/** 依裝置驅動類型回傳預設能力旗標（ADR-011） */
export function getEinkDriverCapabilities(driver: EinkDeviceDriverType): EinkDeviceCapabilities {
  switch (driver) {
    case 'kindle':
      return {
        canSshControl: true,
        canPush: true,
        canPullDeploy: true,
        canKiosk: true,
        canHotRestore: false,
        canFrontlight: true,
        frontlightMin: 0,
        frontlightMax: 24,
        canWarmth: false,
        canQueryStatus: true,
        canStandaloneDeploy: true,
        canStandaloneAutostart: false,
      };
    case 'kobo':
      return {
        canSshControl: true,
        canPush: true,
        canPullDeploy: true,
        canKiosk: true,
        canHotRestore: true,
        canFrontlight: true,
        frontlightMin: 0,
        frontlightMax: 100,
        canWarmth: true,
        warmthMin: 0,
        warmthMax: 10,
        canQueryStatus: true,
        canStandaloneDeploy: true,
        canStandaloneAutostart: true,
      };
    case 'generic-pull':
      return {
        canSshControl: false,
        canPush: false,
        canPullDeploy: false,
        canKiosk: false,
        canHotRestore: false,
        canFrontlight: false,
        frontlightMin: 0,
        frontlightMax: 0,
        canWarmth: false,
        canQueryStatus: false,
        canStandaloneDeploy: false,
        canStandaloneAutostart: false,
      };
  }
}

/** 計算裝置的有效渲染尺寸（原生直式寬×高）與顯示標籤 */
export function resolveEinkDeviceDimensions(device: {
  deviceProfileId: EinkDeviceProfileRef;
  customWidth?: number;
  customHeight?: number;
}): EinkDeviceEffectiveDimensions {
  if (
    device.deviceProfileId === 'custom' &&
    device.customWidth !== undefined &&
    device.customHeight !== undefined
  ) {
    return {
      portraitWidth: device.customWidth,
      portraitHeight: device.customHeight,
      label: `自訂 (${device.customWidth}×${device.customHeight})`,
    };
  }
  const profile =
    (device.deviceProfileId !== 'custom'
      ? findEinkDeviceProfileById(device.deviceProfileId)
      : undefined) ?? getDefaultEinkDeviceProfile();
  return {
    portraitWidth: profile.portraitWidth,
    portraitHeight: profile.portraitHeight,
    label: profile.label,
  };
}
