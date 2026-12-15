import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StandaloneAssetPaths } from '../../../apps/api/src/services/eink/index.js';

export interface CliResolvedAssets {
  readonly packageRoot: string;
  readonly webDistDir: string;
  readonly standaloneAssets: StandaloneAssetPaths;
  readonly bundledFontFiles: readonly string[];
}

export interface CliRuntimePaths {
  readonly dataDir: string;
  readonly databasePath: string;
  readonly envFiles: readonly string[];
  readonly assets: CliResolvedAssets;
}

export function resolvePackageRoot(metaUrl: string = import.meta.url): string {
  return resolve(dirname(fileURLToPath(metaUrl)), '..');
}

export function readPackageVersion(packageRoot: string = resolvePackageRoot()): string {
  try {
    const raw = readFileSync(join(packageRoot, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim() !== '') {
      return parsed.version.trim();
    }
  } catch {
    // ignore
  }
  return '0.0.0';
}

export function resolveUserDataDir(options: {
  explicitDataDir?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  cwd?: string;
} = {}): string {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const home = options.homeDir ?? homedir();

  const raw = options.explicitDataDir?.trim() || env.REINK_DATA_DIR?.trim();
  if (raw) {
    if (raw === '~') return home;
    if (raw.startsWith('~/') || raw.startsWith('~\\')) {
      return resolve(home, raw.slice(2));
    }
    return resolve(cwd, raw);
  }
  return join(home, '.reink-weather');
}

export function resolveCliDatabasePath(options: {
  explicitDbPath?: string;
  dataDir: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
}): string {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const explicit = options.explicitDbPath?.trim() || env.DATABASE_PATH?.trim();
  if (explicit) {
    if (explicit === ':memory:' || explicit.startsWith('file::memory:')) {
      return explicit;
    }
    return resolve(cwd, explicit);
  }
  return join(options.dataDir, 'weather.sqlite');
}

export function resolveCliEnvFiles(options: {
  explicitEnvFile?: string;
  dataDir: string;
  cwd?: string;
}): string[] {
  const cwd = options.cwd ?? process.cwd();
  const candidates: string[] = [];
  if (options.explicitEnvFile?.trim()) {
    candidates.push(resolve(cwd, options.explicitEnvFile.trim()));
  }
  candidates.push(resolve(cwd, '.env'));
  candidates.push(join(options.dataDir, '.env'));

  const seen = new Set<string>();
  return candidates.filter((filePath) => {
    if (seen.has(filePath)) return false;
    seen.add(filePath);
    return true;
  });
}

export function resolveBundledAssets(
  packageRoot: string = resolvePackageRoot(),
  env: Record<string, string | undefined> = process.env,
): CliResolvedAssets {
  const bundledWebDir = join(packageRoot, 'assets', 'web');
  const bundledStandaloneDir = join(packageRoot, 'assets', 'standalone');
  const monorepoRoot = resolve(packageRoot, '..', '..');

  const webDistDir = existsSync(join(bundledWebDir, 'index.html'))
    ? bundledWebDir
    : join(monorepoRoot, 'apps', 'web', 'dist');

  const bundledBinary = join(bundledStandaloneDir, 'reink-standalone');
  const monorepoBinary = join(
    monorepoRoot,
    'devices',
    'eink-standalone',
    'target',
    'armv7-unknown-linux-musleabihf',
    'release',
    'reink-standalone',
  );
  const binaryPath =
    env.STANDALONE_BINARY_PATH?.trim() ||
    (existsSync(bundledBinary) ? bundledBinary : monorepoBinary);

  const bundledFontsDir = join(bundledStandaloneDir, 'fonts');
  const monorepoFontsDir = join(monorepoRoot, 'devices', 'eink-standalone', 'assets', 'fonts');
  const fontsDir =
    env.STANDALONE_FONTS_DIR?.trim() ||
    (existsSync(bundledFontsDir) ? bundledFontsDir : monorepoFontsDir);

  const bundledUdevDir = join(bundledStandaloneDir, 'udev');
  const monorepoUdevDir = join(monorepoRoot, 'devices', 'eink-standalone', 'udev');
  const udevDir =
    env.STANDALONE_UDEV_DIR?.trim() ||
    (existsSync(bundledUdevDir) ? bundledUdevDir : monorepoUdevDir);

  const bundledFontFiles = [
    join(fontsDir, 'NotoSansCJKtc-Subset-Medium.otf'),
    join(fontsDir, 'NotoSansCJKtc-Subset-Bold.otf'),
  ].filter((filePath) => existsSync(filePath));

  return {
    packageRoot,
    webDistDir,
    standaloneAssets: {
      repoRoot: packageRoot,
      binaryPath,
      fontsDir,
      udevDir,
    },
    bundledFontFiles,
  };
}

export function resolveCliRuntimePaths(options: {
  explicitDataDir?: string;
  explicitDbPath?: string;
  explicitEnvFile?: string;
  packageRoot?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  cwd?: string;
} = {}): CliRuntimePaths {
  const dataDir = resolveUserDataDir(options);
  const databasePath = resolveCliDatabasePath({
    explicitDbPath: options.explicitDbPath,
    dataDir,
    env: options.env,
    cwd: options.cwd,
  });
  const envFiles = resolveCliEnvFiles({
    explicitEnvFile: options.explicitEnvFile,
    dataDir,
    cwd: options.cwd,
  });
  const assets = resolveBundledAssets(options.packageRoot, options.env);

  return {
    dataDir,
    databasePath,
    envFiles,
    assets,
  };
}

export function applyFallbackFontEnv(
  bundledFontFiles: readonly string[],
  env: Record<string, string | undefined> = process.env,
): void {
  if (bundledFontFiles.length === 0) return;
  if (env.REINK_FALLBACK_FONT_FILES?.trim()) return;
  env.REINK_FALLBACK_FONT_FILES = bundledFontFiles.join(',');
}
