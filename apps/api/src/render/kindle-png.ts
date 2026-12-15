import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import type { EinkDeviceProfileId, SynthesizedForecastResponse } from '@weather/shared';
import {
  renderKindleWeatherSvg,
  type KindleOrientation,
  type KindleRenderOptions,
} from './kindle-svg.js';

export interface KindlePngRenderOptions extends KindleRenderOptions {
  /** 額外載入的自訂字型檔路徑（Docker / Linux 可指定 Noto Sans TC 等字型檔） */
  fontFiles?: readonly string[];
  /** 是否載入作業系統全部字型；未指定時會在找不到精準字型檔才回退為 true */
  loadSystemFonts?: boolean;
}

export interface RenderedKindlePng {
  png: Buffer;
  width: number;
  height: number;
  orientation: KindleOrientation;
  rotatedForDevice: boolean;
  deviceProfileId: EinkDeviceProfileId | 'custom';
  deviceLabel: string;
}

const KNOWN_CJK_FONT_CANDIDATES = [
  // macOS 傳統路徑
  '/System/Library/Fonts/PingFang.ttc',
  '/System/Library/Fonts/STHeiti Medium.ttc',
  '/System/Library/Fonts/STHeiti Light.ttc',
  '/System/Library/Fonts/Hiragino Sans GB.ttc',
  // Linux / Docker / Raspberry Pi 常見 Noto Sans CJK 路徑
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansTC-Regular.ttf',
  '/usr/share/fonts/truetype/noto/NotoSansTC-Bold.ttf',
] as const;

let cachedDefaultFontFiles: string[] | null = null;

function findMacOsAssetPingFang(): string | null {
  const assetsRoot = '/System/Library/AssetsV2';
  if (!existsSync(assetsRoot)) {
    return null;
  }
  try {
    const dirs = readdirSync(assetsRoot).filter((name) =>
      name.startsWith('com_apple_MobileAsset_Font'),
    );
    for (const dir of dirs) {
      const groupPath = join(assetsRoot, dir);
      const entries = readdirSync(groupPath);
      for (const entry of entries) {
        const candidate = join(groupPath, entry, 'AssetData', 'PingFang.ttc');
        if (existsSync(candidate)) {
          return candidate;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

function discoverDefaultFontFiles(): string[] {
  if (cachedDefaultFontFiles !== null) {
    return cachedDefaultFontFiles;
  }

  const found: string[] = [];

  // 優先使用 macOS 原生 PingFang.ttc（支援繁體中文與多字重）
  const assetPingFang = findMacOsAssetPingFang();
  if (assetPingFang) {
    found.push(assetPingFang);
    cachedDefaultFontFiles = found;
    return found;
  }

  for (const candidate of KNOWN_CJK_FONT_CANDIDATES) {
    if (existsSync(candidate)) {
      found.push(candidate);
      // 拿到一套完整 .ttc 就足夠，避免載入過多大型字型拖慢渲染
      if (candidate.endsWith('.ttc')) {
        break;
      }
    }
  }

  cachedDefaultFontFiles = found;
  return found;
}

function resolveEnvFontFiles(envVarName = 'KINDLE_FONT_PATH'): string[] {
  const raw = process.env[envVarName];
  if (!raw || raw.trim() === '') {
    return [];
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && existsSync(item));
}

export function renderKindleWeatherPng(
  forecast: SynthesizedForecastResponse,
  options: KindlePngRenderOptions = {},
): RenderedKindlePng {
  const renderedSvg = renderKindleWeatherSvg(forecast, options);

  const fontFiles =
    options.fontFiles !== undefined
      ? options.fontFiles.filter((filePath) => existsSync(filePath))
      : (() => {
          const envFonts = resolveEnvFontFiles('KINDLE_FONT_PATH');
          if (envFonts.length > 0) {
            return envFonts;
          }
          const systemFonts = discoverDefaultFontFiles();
          if (systemFonts.length > 0) {
            return systemFonts;
          }
          return resolveEnvFontFiles('REINK_FALLBACK_FONT_FILES');
        })();
  const loadSystemFonts = options.loadSystemFonts ?? fontFiles.length === 0;

  const resvg = new Resvg(renderedSvg.svg, {
    background: '#FFFFFF',
    font: {
      loadSystemFonts,
      defaultFontFamily: 'PingFang TC',
      ...(fontFiles.length > 0 ? { fontFiles } : {}),
    },
  });

  const rendered = resvg.render();
  const png = Buffer.from(rendered.asPng());

  return {
    png,
    width: rendered.width,
    height: rendered.height,
    orientation: renderedSvg.orientation,
    rotatedForDevice: renderedSvg.rotatedForDevice,
    deviceProfileId: renderedSvg.deviceProfileId,
    deviceLabel: renderedSvg.deviceLabel,
  };
}
