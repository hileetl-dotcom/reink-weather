import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CLI_DIR = resolve(SCRIPT_DIR, '..');
const REPO_ROOT = resolve(CLI_DIR, '..', '..');

const args = new Set(process.argv.slice(2));
const requireStandaloneBinary =
  args.has('--require-standalone-binary') || process.env.REQUIRE_STANDALONE_BINARY === '1';

const REPO_BLOB_BASE = 'https://github.com/thomson1973/reink-weather/blob/main';
const REPO_RAW_BASE = 'https://raw.githubusercontent.com/thomson1973/reink-weather/main';

function assertArmv7Elf(filePath) {
  const buf = readFileSync(filePath);
  if (buf.length < 20) {
    throw new Error(`Standalone binary too small (${buf.length} bytes): ${filePath}`);
  }
  const isElf = buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  const is32Bit = buf[4] === 1;
  const isLittleEndian = buf[5] === 1;
  const machine = buf.readUInt16LE(18);
  if (!isElf || !is32Bit || !isLittleEndian || machine !== 40) {
    throw new Error(
      `Invalid ARMv7 ELF binary at ${filePath} (elf=${isElf}, class=${buf[4]}, endian=${buf[5]}, machine=${machine})`,
    );
  }
  return buf.length;
}

function rewriteReadmeForNpm(content) {
  return content
    .replaceAll('src="./docs/', `src="${REPO_RAW_BASE}/docs/`)
    .replaceAll('](./docs/', `](${REPO_BLOB_BASE}/docs/`)
    .replaceAll('](./devices/', `](${REPO_BLOB_BASE}/devices/`)
    .replaceAll('](./LICENSE)', `](${REPO_BLOB_BASE}/LICENSE)`);
}

async function main() {
  const distDir = join(CLI_DIR, 'dist');
  const assetsDir = join(CLI_DIR, 'assets');

  rmSync(distDir, { recursive: true, force: true });
  rmSync(assetsDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(assetsDir, { recursive: true });

  console.log('[cli:build] Bundling CLI with esbuild...');
  await build({
    entryPoints: [join(CLI_DIR, 'src', 'cli.ts')],
    outfile: join(distDir, 'cli.js'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    sourcemap: args.has('--sourcemap'),
    minify: false,
    conditions: ['@weather/source'],
    external: ['@resvg/resvg-js', 'node:*'],
    logLevel: 'info',
  });

  const bundleSizeKb = (statSync(join(distDir, 'cli.js')).size / 1024).toFixed(1);
  console.log(`[cli:build] dist/cli.js ready (${bundleSizeKb} KiB)`);

  // 1. Web UI static files
  const webDistSrc = join(REPO_ROOT, 'apps', 'web', 'dist');
  if (!existsSync(join(webDistSrc, 'index.html'))) {
    throw new Error(
      `Missing apps/web/dist/index.html. Run "pnpm --filter @weather/web build" first.`,
    );
  }
  cpSync(webDistSrc, join(assetsDir, 'web'), { recursive: true });
  console.log('[cli:build] Staged assets/web');

  // 2. Standalone fonts & udev templates
  const standaloneAssetsDir = join(assetsDir, 'standalone');
  mkdirSync(standaloneAssetsDir, { recursive: true });

  const fontsSrc = join(REPO_ROOT, 'devices', 'eink-standalone', 'assets', 'fonts');
  if (!existsSync(join(fontsSrc, 'NotoSansCJKtc-Subset-Medium.otf'))) {
    throw new Error(`Missing Standalone TC font subsets at ${fontsSrc}`);
  }
  cpSync(fontsSrc, join(standaloneAssetsDir, 'fonts'), { recursive: true });
  console.log('[cli:build] Staged assets/standalone/fonts');

  const udevSrc = join(REPO_ROOT, 'devices', 'eink-standalone', 'udev');
  if (!existsSync(join(udevSrc, '99-reink-standalone.rules'))) {
    throw new Error(`Missing Standalone udev templates at ${udevSrc}`);
  }
  cpSync(udevSrc, join(standaloneAssetsDir, 'udev'), { recursive: true });
  chmodSync(join(standaloneAssetsDir, 'udev', 'reink-standalone-boot.sh'), 0o755);
  console.log('[cli:build] Staged assets/standalone/udev');

  // 3. Prebuilt ARMv7 Standalone binary
  const binarySrc =
    process.env.STANDALONE_BINARY_PATH?.trim() ||
    join(
      REPO_ROOT,
      'devices',
      'eink-standalone',
      'target',
      'armv7-unknown-linux-musleabihf',
      'release',
      'reink-standalone',
    );
  const binaryDest = join(standaloneAssetsDir, 'reink-standalone');
  if (existsSync(binarySrc)) {
    const sizeBytes = assertArmv7Elf(binarySrc);
    cpSync(binarySrc, binaryDest);
    chmodSync(binaryDest, 0o755);
    console.log(
      `[cli:build] Staged assets/standalone/reink-standalone (${(sizeBytes / (1024 * 1024)).toFixed(2)} MiB, ARMv7 ELF verified)`,
    );
  } else if (requireStandaloneBinary) {
    throw new Error(
      `Required ARMv7 Standalone binary not found at ${binarySrc}. Run "pnpm standalone:build" first.`,
    );
  } else {
    console.warn(
      `[cli:build] WARNING: ARMv7 Standalone binary not found at ${binarySrc}; skipping (run "pnpm standalone:build" or pass --require-standalone-binary for release builds).`,
    );
  }

  // 4. README & LICENSE for npm package page
  const rootReadme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
  writeFileSync(join(CLI_DIR, 'README.md'), rewriteReadmeForNpm(rootReadme), 'utf8');
  cpSync(join(REPO_ROOT, 'LICENSE'), join(CLI_DIR, 'LICENSE'));

  // Ensure bin shim is executable
  chmodSync(join(CLI_DIR, 'bin', 'reink-weather.js'), 0o755);
  console.log('[cli:build] Done.');
}

main().catch((error) => {
  console.error('[cli:build] Failed:', error instanceof Error ? error.message : error);
  process.exit(1);
});
